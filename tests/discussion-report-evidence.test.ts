import { randomUUID } from "node:crypto";
import { constants } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createSyntheticCaseEvidence,
  createSyntheticDiscussionTriage,
} from "../labs/discussion-report-triage/reader.ts";
import { createApp } from "../server/app.ts";
import { sessions } from "../server/auth.ts";

const quoteA = "I'll send the item after I receive a voucher.";
const quoteB = "Please repost the same link each hour.";
const bodyA = "Synthetic exercise A. " + quoteA + " End of exercise.";
const bodyB = "Synthetic exercise B. " + quoteB + " End of exercise.";
const none = { state: "unavailable" };
const opened = (excerpt: string) => ({
  state: "opened",
  exhibit: { source: "synthetic discussion excerpt", excerpt },
});
let f: ReturnType<typeof createSyntheticCaseEvidence>;
beforeEach(() => {
  f = createSyntheticCaseEvidence();
});
afterEach(() => {
  f.owner.close();
  vi.useRealTimers();
});

function identity(name: string) {
  const id = randomUUID();
  f.owner.db
    .prepare("INSERT INTO identities(id,username,created_at) VALUES(?,?,0)")
    .run(id, name);
  return id;
}
function seed(...bodies: string[]) {
  const author = identity("authorfixture"),
    reporter = identity("reportfixture");
  return bodies.map((body, i) => {
    const id = randomUUID();
    f.owner.db
      .prepare(
        "INSERT INTO posts(id,author,title,body,type,created_at,anonymous) VALUES(?,?,'Undisclosed synthetic title',?,'Discussion',1,1)",
      )
      .run(id, author, body);
    f.owner.db
      .prepare(
        "INSERT INTO reports(reporter,post,reason,created_at) VALUES(?,?,'Unrelated private report',?)",
      )
      .run(reporter, id, i + 1);
    return id;
  });
}
function cases() {
  const p = f.reader.first(f.owner.readGrant);
  if (p.state !== "page") throw new Error("Missing synthetic page");
  return p.cases.map((c) => c.reference);
}
function grant(ref: string) {
  const r = f.issuer.issue(ref);
  if (r.state !== "issued") throw new Error("Missing synthetic grant");
  return r.grant;
}
function action(ref: string, g: symbol) {
  const r = f.reviewer.request(ref, g);
  if (r.state !== "confirmation-required")
    throw new Error("Missing explicit confirmation");
  return r.action;
}

it("keeps ordinary triage separate and reads only a fixed excerpt after explicit case confirmation", async () => {
  const ordinary = createSyntheticDiscussionTriage();
  try {
    expect(Object.keys(ordinary).sort()).toEqual(["owner", "reader"]);
    expect(Object.keys(ordinary.reader).sort()).toEqual([
      "first",
      "next",
      "recheck",
    ]);
  } finally {
    ordinary.owner.close();
  }
  expect(Object.keys(f.reviewer).sort()).toEqual(["confirm", "request"]);
  expect(Object.keys(f.issuer).sort()).toEqual(["issue", "revoke"]);
  const db = f.owner.db;
  expect(db.location()).toBeNull();
  const origin = "https://localhost",
    app = createApp(db, origin, () => 100, undefined, {
      anonymousPublishing: true,
    });
  const auth = sessions(db, true, () => 100);
  const author = identity("authorfixture"),
    reporter = identity("reportfixture");
  const authorCookie = "__Host-decognito=" + auth.create(author),
    reporterCookie = "__Host-decognito=" + auth.create(reporter);
  async function api(
    path: string,
    method = "GET",
    cookie = "",
    input?: object,
  ) {
    return app.request(origin + "/api/v1" + path, {
      method,
      headers: {
        Origin: origin,
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      ...(input ? { body: JSON.stringify(input) } : {}),
    });
  }
  const post = await api("/anonymous/posts", "POST", authorCookie, {
    title: "Private title marker",
    body: bodyA,
    type: "Question",
    channels: ["technology"],
    requestId: randomUUID(),
  });
  expect(post.status).toBe(201);
  const id = (await post.json()).id as string,
    url = "/posts/" + id;
  const reason = "Fixture reporter wrote a private account and contact detail.";
  expect(
    (await api(url + "/reports", "POST", reporterCookie, { reason })).status,
  ).toBe(201);
  const before = await (await api(url)).json();
  expect(before.post.author).toBe("nobody");
  const writes = () => db.prepare("SELECT total_changes() n").get()!.n;
  const initial = writes();
  const planned = new Set<string>();
  let confirm = false;
  db.exec("PRAGMA query_only=ON");
  db.setAuthorizer((op, table, column) => {
    if (op !== constants.SQLITE_READ) return constants.SQLITE_OK;
    const name = String(table) + "." + String(column).toLowerCase();
    planned.add(name);
    if (["reports.post", "reports.rowid", "reports."].includes(name))
      return constants.SQLITE_OK;
    if (confirm && ["posts.id", "posts.body"].includes(name))
      return constants.SQLITE_OK;
    return constants.SQLITE_DENY;
  });
  try {
    const [ref] = cases();
    const g = grant(ref!),
      challenge = action(ref!, g);
    expect(f.reviewer.confirm(ref, g, undefined)).toEqual(none);
    expect(f.reviewer.confirm(ref, g, true)).toEqual(none);
    expect([...planned].some((v) => v.startsWith("posts."))).toBe(false);
    confirm = true;
    const exhibit = f.reviewer.confirm(ref, g, challenge);
    expect(exhibit).toEqual(opened(quoteA));
    expect([...planned]).toContain("posts.body");
    for (const secret of [
      id,
      author,
      reporter,
      ref!,
      bodyA,
      reason,
      "authorfixture",
      "reportfixture",
      "Private title marker",
      authorCookie,
      reporterCookie,
    ])
      expect(JSON.stringify(exhibit)).not.toContain(secret);
    expect(f.reviewer.confirm(ref, g, challenge)).toEqual(none);
    expect(f.reviewer.request(ref, g)).toEqual(none);
  } finally {
    db.setAuthorizer(null);
    db.exec("PRAGMA query_only=OFF");
  }
  expect(writes()).toBe(initial);
  expect(await (await api(url)).json()).toEqual(before);
  expect((await api("/moderation/evidence", "GET", authorCookie)).status).toBe(
    404,
  );
});

it("requires the exact case, grant and latest action; the reviewer cannot open another case", () => {
  seed(bodyA, bodyB);
  const [a, b] = cases() as [string, string];
  const ga = grant(a),
    aa = action(a, ga),
    again = action(a, ga);
  expect(f.reviewer.request(b, ga)).toEqual(none);
  expect(f.reviewer.confirm(b, ga, again)).toEqual(none);
  expect(f.reviewer.confirm(a, ga, aa)).toEqual(none);
  expect(f.reviewer.confirm(a, ga, again)).toEqual(opened(quoteA));
  const old = grant(a),
    prior = action(a, old),
    gb = grant(b),
    ab = action(b, gb);
  expect(f.reviewer.confirm(a, old, prior)).toEqual(none);
  expect(f.reviewer.confirm(a, gb, ab)).toEqual(none);
  expect(f.reviewer.confirm(b, gb, ab)).toEqual(opened(quoteB));
});

it("revocation, closed fixture, unreadable scope or another fixture grant reveal nothing", () => {
  const ids = seed(bodyA),
    [ref] = cases() as [string];
  const g = grant(ref),
    a = action(ref, g);
  const other = createSyntheticCaseEvidence();
  try {
    expect(other.reviewer.request(ref, g)).toEqual(none);
    for (const value of [
      true,
      undefined,
      {},
      Symbol(),
      f.owner.readGrant,
      other.owner.readGrant,
      ids[0],
    ])
      expect(f.reviewer.request(ref, value)).toEqual(none);
    f.issuer.revoke();
    expect(f.reviewer.confirm(ref, g, a)).toEqual(none);
    expect(f.issuer.issue(ids[0])).toEqual(none);
    const again = grant(ref),
      pending = action(ref, again);
    f.owner.close();
    expect(f.reviewer.confirm(ref, again, pending)).toEqual(none);
    expect(f.issuer.issue(ref)).toEqual(none);
  } finally {
    other.owner.close();
  }
});

it.each([
  "page",
  "new pass",
  "report gone",
  "edited",
  "open transaction",
] as const)(
  "requires current committed state at confirmation: %s",
  (change) => {
    const [target] = seed(bodyA),
      [ref] = cases() as [string],
      g = grant(ref),
      a = action(ref, g);
    if (change === "page") f.reader.next(f.owner.readGrant);
    if (change === "new pass") cases();
    if (change === "report gone")
      f.owner.db.prepare("DELETE FROM reports WHERE post=?").run(target!);
    if (change === "edited")
      f.owner.db
        .prepare("UPDATE posts SET body=? WHERE id=?")
        .run(bodyB, target!);
    if (change === "open transaction") f.owner.db.exec("BEGIN");
    try {
      expect(f.reviewer.confirm(ref, g, a)).toEqual(none);
    } finally {
      if (f.owner.db.isTransaction) f.owner.db.exec("ROLLBACK");
    }
  },
);

it("expires by monotonic time on the boundary and never extends the grant on request", () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  seed(bodyB);
  const [ref] = cases() as [string],
    g = grant(ref);
  vi.advanceTimersByTime(59_999);
  const challenge = action(ref, g);
  vi.advanceTimersByTime(1);
  expect(f.reviewer.confirm(ref, g, challenge)).toEqual(none);
  const current = grant(ref),
    now = action(ref, current);
  expect(f.reviewer.confirm(ref, current, now)).toEqual(opened(quoteB));
});

it("will not reveal or redact an arbitrary body, even if it contains an allowed quote", () => {
  const notAnExercise =
    bodyA + " A synthetic person's private email would be here.";
  seed(notAnExercise);
  const [ref] = cases() as [string],
    g = grant(ref),
    a = action(ref, g);
  expect(f.reviewer.confirm(ref, g, a)).toEqual(none);
  expect(f.reviewer.request(ref, g)).toEqual(none);
});

it("keeps the selected exhibit bound to its own group when reports for two discussions interleave", () => {
  const [first] = seed(bodyA, bodyB);
  const extraReporter = identity("thirdfixture");
  f.owner.db
    .prepare(
      "INSERT INTO reports(reporter,post,reason,created_at) VALUES(?,?,'Separate private note',10)",
    )
    .run(extraReporter, first!);
  const p = f.reader.first(f.owner.readGrant);
  if (p.state !== "page") throw new Error("Missing synthetic page");
  expect(p.cases.map((r) => r.reportsInPage)).toEqual(["multiple", "one"]);
  const [a, b] = p.cases.map((r) => r.reference) as [string, string];
  const ga = grant(a);
  expect(f.reviewer.confirm(a, ga, action(a, ga))).toEqual(opened(quoteA));
  const gb = grant(b);
  expect(f.reviewer.confirm(b, gb, action(b, gb))).toEqual(opened(quoteB));
});
