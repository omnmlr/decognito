import { randomUUID } from "node:crypto";
import { constants } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  createSyntheticDiscussionTriage,
  reportsPerPage,
} from "../labs/discussion-report-triage/reader.ts";
import { createApp } from "../server/app.ts";
import { sessions } from "../server/auth.ts";

let fixture: ReturnType<typeof createSyntheticDiscussionTriage>;
beforeEach(() => {
  fixture = createSyntheticDiscussionTriage();
});
afterEach(() => fixture.owner.close());
const first = () => fixture.reader.first(fixture.owner.readGrant);
const next = () => fixture.reader.next(fixture.owner.readGrant);
const recheck = (ref: unknown) =>
  fixture.reader.recheck(fixture.owner.readGrant, ref);
function cases(page: ReturnType<typeof first>) {
  if (page.state !== "page")
    throw Error("Expected an available synthetic page");
  return page.cases;
}
function seed() {
  const db = fixture.owner.db;
  const actor = db.prepare(
    "INSERT INTO identities(id,username,created_at) VALUES(?,?,0)",
  );
  const post = db.prepare(
    "INSERT INTO posts(id,author,title,body,type,created_at,anonymous) VALUES(?,'lab-author','fixture','private fixture content','Question',0,1)",
  );
  const report = db.prepare(
    "INSERT INTO reports(reporter,post,reason,created_at) VALUES(?,?,'Synthetic sensitive note',?)",
  );
  actor.run("lab-author", "labauthor");
  return {
    post: (id: string) => post.run(id),
    report(id: string, n: number, date = 0) {
      actor.run("synthetic-reporter-" + n, "labreporter" + n);
      report.run("synthetic-reporter-" + n, id, date);
    },
  };
}

it("denies missing, copied and foreign scopes before accessing the DB; revocation invalidates even known references", () => {
  const { reader, owner } = fixture;
  const other = createSyntheticDiscussionTriage();
  try {
    const s = seed();
    s.post("one");
    s.report("one", 0);
    expect(next()).toEqual({ state: "refresh" });
    const [candidate] = cases(first());
    owner.db.setAuthorizer(() => constants.SQLITE_DENY);
    for (const bad of [
      undefined,
      null,
      true,
      "operator",
      { verified: true },
      Symbol("synthetic discussion intake"),
      other.owner.readGrant,
    ]) {
      expect(reader.first(bad)).toEqual({ state: "denied" });
      expect(reader.next(bad)).toEqual({ state: "denied" });
      expect(reader.recheck(bad, candidate!.reference)).toEqual({
        state: "denied",
      });
    }
    owner.revoke();
    expect(reader.first(owner.readGrant)).toEqual({ state: "denied" });
    expect(recheck(candidate!.reference)).toEqual({ state: "denied" });
    expect(Object.keys(reader).sort()).toEqual(["first", "next", "recheck"]);
  } finally {
    other.owner.close();
  }
});

it("bounds report rows, not grouped targets; ties, duplicates, lookahead and old-page handles have defined behavior", () => {
  const s = seed();
  for (const id of ["first", "second", "third"]) s.post(id);
  for (let i = 0; i < reportsPerPage; i++) {
    // One target fills the entire first page. Timestamps deliberately decrease:
    // this queue follows storage insertion order, not the clock or report count.
    s.report("first", i, 10000 - i);
  }
  s.report("third", 100, 0);
  s.report("second", 101, 0);
  s.report("second", 102, 0);
  const p1 = first(),
    a = cases(p1);
  expect(p1).toMatchObject({ more: true });
  expect(a.map((x) => x.reportsInPage)).toEqual(["multiple"]);
  expect(recheck(a[0]!.reference)).toEqual({ state: "on-current-page" });
  expect(recheck("first")).toEqual({ state: "unavailable" });
  const p2 = next(),
    b = cases(p2);
  expect(p2).toMatchObject({ more: false });
  expect(b.map((x) => x.reportsInPage)).toEqual(["one", "multiple"]);
  expect(recheck(a[0]!.reference)).toEqual({ state: "unavailable" });
  expect(recheck(b[0]!.reference)).toEqual({ state: "on-current-page" });
  expect(next()).toEqual({ state: "page", cases: [], more: false });
  expect(recheck(b[0]!.reference)).toEqual({ state: "unavailable" });
  expect(cases(first())[0]!.reference).not.toBe(a[0]!.reference);
});

it("uses real anonymous discussion and private-report entry points, but reads no identities, report text or public content and changes no visibility", async () => {
  const { db, readGrant } = fixture.owner;
  expect(db.location()).toBeNull();
  const origin = "https://localhost";
  const app = createApp(db, origin, Date.now, undefined, {
    anonymousPublishing: true,
  });
  const password = "AnV98$mpd!7Ki#2cwSRqL9";
  const request = (path: string, verb = "GET", payload?: object, cookie = "") =>
    app.request(origin + "/api/v1" + path, {
      method: verb,
      headers: {
        Origin: origin,
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    });
  async function register(name: string) {
    const res = await request("/auth/register", "POST", {
      username: name,
      password,
      policy: true,
      permanentUsername: true,
      savedPassword: true,
    });
    expect(res.status).toBe(201);
    return {
      id: (await res.json()).account.id as string,
      cookie: res.headers.get("set-cookie")!.split(";")[0]!,
    };
  }
  const author = await register("silverfern"),
    reporter = await register("goldfinch");
  const auditorId = randomUUID();
  db.prepare(
    "INSERT INTO identities(id,username,created_at) VALUES(?,'quietorbit',0)",
  ).run(auditorId);
  const peerCookie =
    "__Host-decognito=" + sessions(db, true, Date.now).create(auditorId);
  const body = {
    title: "Private fixture heading",
    body: "Body canary",
    type: "Question",
    channels: ["technology"],
    requestId: randomUUID(),
  };
  const pub = await request("/anonymous/posts", "POST", body, author.cookie);
  expect(pub.status).toBe(201);
  const post = (await pub.json()).id as string;
  const url = "/posts/" + post;
  const before = await (await request(url)).json();
  expect(before.post).toMatchObject({
    author: "nobody",
    authorKind: "anonymous",
  });
  const reason = "Private reporter note canary.";
  for (const cookie of [reporter.cookie, peerCookie])
    expect(
      (await request(url + "/reports", "POST", { reason }, cookie)).status,
    ).toBe(201);
  for (const path of ["/moderation/reports", url + "/reports"])
    expect((await request(path, "GET", undefined, author.cookie)).status).toBe(
      404,
    );
  expect(await (await request(url)).json()).toEqual(before);
  const reads = new Set<string>(),
    writes = () => db.prepare("SELECT total_changes() AS n").get()!.n;
  const beforeWrites = writes();
  db.exec("PRAGMA query_only=ON");
  db.setAuthorizer((op, table, column) => {
    if (op === constants.SQLITE_READ) {
      reads.add(String(table) + "." + String(column));
      return table === "reports" &&
        ["post", "ROWID", "rowid", ""].includes(String(column))
        ? constants.SQLITE_OK
        : constants.SQLITE_DENY;
    }
    return constants.SQLITE_OK;
  });
  const page = first();
  expect(cases(page)).toHaveLength(1);
  const entry = cases(page)[0]!;
  expect(Object.keys(entry).sort()).toEqual(["reference", "reportsInPage"]);
  expect(entry.reportsInPage).toBe("multiple");
  expect(entry.reference).toMatch(/^[0-9a-f-]{36}$/);
  const preflight = fixture.reader.recheck(readGrant, entry.reference);
  expect(preflight).toEqual({ state: "on-current-page" });
  for (const secret of [
    post,
    author.id,
    reporter.id,
    auditorId,
    "silverfern",
    "goldfinch",
    body.title,
    body.body,
    reason,
    author.cookie,
  ])
    expect(JSON.stringify({ page, preflight })).not.toContain(secret);
  expect(reads).toContain("reports.post");
  db.setAuthorizer(null);
  expect(writes()).toBe(beforeWrites);
  db.exec("PRAGMA query_only=OFF");
  expect(
    (await request("/me", "DELETE", { password }, reporter.cookie)).status,
  ).toBe(200);
  expect(recheck(entry.reference)).toEqual({ state: "refresh" });
  const survivor = cases(first())[0]!;
  expect(survivor.reportsInPage).toBe("one");
  expect(survivor.reference).not.toBe(entry.reference);
  expect(await (await request(url)).json()).toEqual(before);
  expect((await request(url, "DELETE", undefined, author.cookie)).status).toBe(
    200,
  );
  expect(recheck(survivor.reference)).toEqual({ state: "refresh" });
  expect(first()).toEqual({ state: "page", cases: [], more: false });
});

it("never presents an uncommitted batch or treats a reused row slot after deletion as the historical case", () => {
  const { db } = fixture.owner;
  const s = seed();
  s.post("target");
  s.report("target", 0);
  const old = cases(first())[0]!.reference;
  db.exec("BEGIN");
  db.prepare("DELETE FROM reports").run();
  expect(recheck(old)).toEqual({ state: "refresh" });
  expect(first()).toEqual({ state: "refresh" });
  db.exec("ROLLBACK");
  const restored = cases(first())[0]!.reference;
  expect(restored).not.toBe(old);
  db.prepare("DELETE FROM reports").run();
  s.report("target", 1);
  expect(recheck(restored)).toEqual({ state: "refresh" });
  expect(next()).toEqual({ state: "refresh" });
  const replacement = cases(first())[0]!.reference;
  expect(recheck(old)).toEqual({ state: "unavailable" });
  expect(recheck(replacement)).toEqual({ state: "on-current-page" });
  db.exec("VACUUM");
  expect(recheck(replacement)).toEqual({ state: "refresh" });
});
