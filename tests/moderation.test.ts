import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { createApp } from "../server/app.ts";
import { sessions } from "../server/auth.ts";
import { openDatabase } from "../server/db.ts";
import { isModerationRegistrationPaused } from "../server/moderation-policy.ts";

const origin = "https://preview.example";
const reason = "Internal decision, no personal information.";
const content = {
  title: "Test discussion",
  body: "Synthetic public text.",
  context: "",
  type: "Discussion",
  channels: ["life"],
};
type Report = {
  id: string;
  state: string;
  reason: string;
  post: {
    id: string;
    byline: string;
    removed: boolean;
    accountRestricted: boolean | null;
  };
};

function withModeration(
  test: (input: ReturnType<typeof setup>) => Promise<void>,
) {
  const data = setup();
  return test(data).finally(() => data.db.close());
}

function setup() {
  const db = openDatabase(":memory:");
  let time = 1_800_000_000_000;
  const now = () => time;
  const advance = (ms: number) => {
    time += ms;
  };
  const secret = randomBytes(32).toString("base64url");
  const sha = createHash("sha256").update(secret).digest("hex");
  const app = createApp(db, origin, now, undefined, {
    moderationSecretSha256: sha,
  });
  const cookieFor = (id: string) =>
    "__Host-decognito=" + sessions(db, true, now).create(id);
  const author = "dry-branch-hidden-id";
  const reporter = "paper-cross-hidden-id";
  const reader = "tree-line-hidden-id";
  for (const [id, username] of [
    [author, "drybranch"],
    [reporter, "papercross"],
    [reader, "treeline"],
  ])
    db.prepare(
      "INSERT INTO identities(id, username, created_at) VALUES (?, ?, ?)",
    ).run(id ?? "", username ?? "", now());
  const named = randomUUID(),
    anonymous = randomUUID(),
    reply = randomUUID();
  db.prepare(
    "INSERT INTO posts(id, author, title, body, type, created_at, anonymous) VALUES (?, ?, ?, ?, 'Discussion', ?, ?)",
  ).run(
    named,
    author,
    "UnicornCandidate",
    "Public synthetic discussion",
    now(),
    0,
  );
  db.prepare(
    "INSERT INTO posts(id, author, title, body, type, created_at, anonymous) VALUES (?, ?, ?, ?, 'Discussion', ?, ?)",
  ).run(
    anonymous,
    author,
    "Another topic",
    "Separate anonymous discussion",
    now(),
    1,
  );
  db.prepare(
    "INSERT INTO replies(id, post, author, body, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(reply, named, author, "SharpBracket", now());
  db.prepare(
    "INSERT INTO post_channels(post, channel, priority) VALUES (?, 'life', 0)",
  ).run(named);
  db.prepare(
    "INSERT INTO post_channels(post, channel, priority) VALUES (?, 'life', 0)",
  ).run(anonymous);
  const authorCookie = cookieFor(author),
    reporterCookie = cookieFor(reporter),
    readerCookie = cookieFor(reader);
  function call(
    path: string,
    method = "GET",
    body?: unknown,
    cookie = "",
    site = origin,
  ) {
    return app.request(origin + "/api/v1" + path, {
      method,
      headers: {
        Cookie: cookie,
        Origin: site,
        "Content-Type": "application/json",
      },
      body: body === undefined ? null : JSON.stringify(body),
    });
  }
  async function admin() {
    const result = await call("/admin/session", "POST", { secret });
    expect(result.status).toBe(200);
    const header = result.headers.get("set-cookie") ?? "";
    expect(header).toMatch(/^__Host-decognito-admin=[^;]+;/);
    expect(header).toMatch(/HttpOnly/);
    expect(header).toMatch(/SameSite=Strict/);
    expect(header).toMatch(/Secure/);
    expect(header).toMatch(/Max-Age=900/);
    expect(await result.json()).toEqual({ authenticated: true });
    return header.split(";")[0] ?? "";
  }
  async function report(post: string, cookie = reporterCookie) {
    expect(
      (
        await call(
          `/posts/${post}/reports`,
          "POST",
          { reason: "Private report reason" },
          cookie,
        )
      ).status,
    ).toBe(201);
  }
  async function cases(adminCookie: string): Promise<Report[]> {
    const res = await call("/admin/reports", "GET", undefined, adminCookie);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const result = (await res.json()) as {
      reports: Report[];
      next: string | null;
    };
    expect(JSON.stringify(result)).not.toContain(reporter);
    expect(JSON.stringify(result)).not.toContain(author);
    expect(JSON.stringify(result)).not.toContain("papercross");
    return result.reports;
  }
  return {
    app,
    db,
    now,
    advance,
    secret,
    sha,
    named,
    anonymous,
    reply,
    author,
    reporter,
    authorCookie,
    reporterCookie,
    readerCookie,
    call,
    admin,
    report,
    cases,
  };
}

it("keeps the administrative role separate, explicit, expiring and same-origin", () =>
  withModeration(async (f) => {
    const off = createApp(f.db, origin, f.now);
    expect((await off.request(origin + "/api/v1/admin/session")).status).toBe(
      404,
    );
    expect(
      (await f.call("/admin/reports", "GET", undefined, f.authorCookie)).status,
    ).toBe(401);
    expect((await f.call("/admin/controls")).status).toBe(401);
    expect((await f.call("/admin/history")).status).toBe(401);
    expect((await f.call("/admin/restricted-accounts")).status).toBe(401);
    expect(await (await f.call("/admin/session")).json()).toEqual({
      authenticated: false,
    });
    expect(
      (
        await f.call(
          "/admin/session",
          "POST",
          { secret: f.secret },
          "",
          "https://other.example",
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await f.call("/admin/session", "POST", {
          secret: randomBytes(32).toString("base64url"),
        })
      ).status,
    ).toBe(401);
    const first = await f.admin(),
      next = await f.admin();
    expect(
      (await f.call("/admin/reports", "GET", undefined, first)).status,
    ).toBe(401);
    expect(await f.cases(next)).toEqual([]);
    expect((await f.call("/me", "GET", undefined, next)).status).toBe(200);
    expect(await (await f.call("/me", "GET", undefined, next)).json()).toEqual({
      account: null,
    });
    expect(
      (
        await createApp(f.db, origin, f.now, undefined, {
          moderationSecretSha256: f.sha,
        }).request(origin + "/api/v1/admin/history", {
          headers: { Cookie: next },
        })
      ).status,
    ).toBe(401);
    f.advance(900_000);
    expect(
      (await f.call("/admin/reports", "GET", undefined, next)).status,
    ).toBe(401);
    const active = await f.admin();
    expect(
      (await f.call("/admin/session", "DELETE", undefined, active)).status,
    ).toBe(200);
    expect(
      (await f.call("/admin/reports", "GET", undefined, active)).status,
    ).toBe(401);
  }));

it("removes the whole discussion across public surfaces and restores it after the report was deleted", () =>
  withModeration(async (f) => {
    await f.report(f.named);
    const cookie = await f.admin();
    const [item] = await f.cases(cookie);
    expect(item).toMatchObject({
      state: "pending",
      reason: "Private report reason",
      post: { id: f.named, byline: "drybranch", removed: false },
    });
    const path = `/admin/reports/${item?.id}/decision`;
    const decision = { action: "remove", reason, secret: f.secret };
    const unauthorized = await f.call(path, "POST", decision, f.authorCookie);
    expect(unauthorized.status).toBe(401);
    const wrongSecret = await f.call(
      path,
      "POST",
      { ...decision, secret: randomBytes(32).toString("base64url") },
      cookie,
    );
    expect(wrongSecret.status).toBe(401);
    expect(
      (await f.call(path, "POST", decision, cookie, "https://other.example"))
        .status,
    ).toBe(403);
    expect((await f.call(path, "POST", decision, cookie)).status).toBe(200);
    expect((await f.call(`/posts/${f.named}`)).status).toBe(404);
    expect((await f.call(`/posts/${f.named}/replies`)).status).toBe(404);
    expect(
      (
        await f.call(
          `/posts/${f.named}/replies/${f.reply}/vote`,
          "PUT",
          { value: 1 },
          f.readerCookie,
        )
      ).status,
    ).toBe(404);
    for (const filters of [
      "?q=UnicornCandidate",
      "?q=SharpBracket",
      "?author=drybranch",
      "?channel=life",
      "?view=world",
    ]) {
      const r = await f.call("/posts" + filters);
      expect(r.status).toBe(200);
      expect(JSON.stringify(await r.json())).not.toContain(f.named);
    }
    expect(await (await f.call("/people/drybranch")).json()).toMatchObject({
      person: { posts: 0 },
    });
    expect(await f.cases(cookie)).toMatchObject([
      { state: "removed", post: { removed: true } },
    ]);
    f.db.prepare("DELETE FROM reports WHERE reporter = ?").run(f.reporter);
    expect(await f.cases(cookie)).toEqual([]);
    expect((await f.call(`/posts/${f.named}`)).status).toBe(404);
    expect(
      await (await f.call("/admin/history", "GET", undefined, cookie)).json(),
    ).toMatchObject({
      actions: [
        { action: "remove", reason, postId: f.named, postRemoved: true },
      ],
    });
    expect(
      (
        await f.call(
          `/admin/posts/${f.named}/restore`,
          "POST",
          { secret: f.secret, reason },
          cookie,
        )
      ).status,
    ).toBe(200);
    expect((await f.call(`/posts/${f.named}`)).status).toBe(200);
    expect((await f.call(`/posts/${f.named}/replies`)).status).toBe(200);
    expect((await f.call("/posts?q=SharpBracket")).status).toBe(200);
    expect(
      JSON.stringify(await (await f.call("/posts?q=SharpBracket")).json()),
    ).toContain(f.named);
    expect(
      await (await f.call("/admin/history", "GET", undefined, cookie)).json(),
    ).toMatchObject({
      actions: [
        { action: "restore-post", postRemoved: false },
        { action: "remove", postRemoved: false },
      ],
    });
  }));

it("does not resolve anonymous identities and restricts only named public participation", () =>
  withModeration(async (f) => {
    expect(
      (await f.call("/me", "PUT", { bio: "A synthetic bio" }, f.authorCookie))
        .status,
    ).toBe(200);
    await f.report(f.anonymous);
    await f.report(f.named);
    const cookie = await f.admin();
    const reports = await f.cases(cookie);
    const named = reports.find((record) => record.post.id === f.named);
    const anon = reports.find((record) => record.post.id === f.anonymous);
    expect(anon?.post).toMatchObject({
      byline: "nobody",
      accountRestricted: null,
    });
    const decision = { secret: f.secret, reason };
    expect(
      (
        await f.call(
          `/admin/reports/${anon?.id}/restrict-account`,
          "POST",
          decision,
          cookie,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await f.call(
          `/admin/reports/${named?.id}/restrict-account`,
          "POST",
          decision,
          cookie,
        )
      ).status,
    ).toBe(200);
    expect(
      await (
        await f.call("/admin/restricted-accounts", "GET", undefined, cookie)
      ).json(),
    ).toEqual({ accounts: [{ username: "drybranch", restrictedAt: f.now() }] });
    expect(
      (await f.call("/posts", "POST", content, f.authorCookie)).status,
    ).toBe(403);
    expect(
      (
        await f.call(
          `/posts/${f.named}/replies`,
          "POST",
          { body: "A blocked reply" },
          f.authorCookie,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await f.call(
          `/posts/${f.named}/replies/${f.reply}/reaction`,
          "PUT",
          { active: true, emoji: "👀" },
          f.authorCookie,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await f.call(
          "/me",
          "PUT",
          { bio: "An updated profile" },
          f.authorCookie,
        )
      ).status,
    ).toBe(403);
    const cleared = await f.call("/me", "PUT", { bio: "" }, f.authorCookie);
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toMatchObject({ account: { bio: "" } });
    expect((await f.call("/me", "GET", undefined, f.authorCookie)).status).toBe(
      200,
    );
    expect(
      (
        await f.call(
          "/people/treeline/block",
          "PUT",
          { active: true },
          f.authorCookie,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await f.call(
          `/posts/${f.named}/replies/${f.reply}`,
          "DELETE",
          undefined,
          f.authorCookie,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await f.call(
          "/admin/accounts/drybranch/reinstate",
          "POST",
          decision,
          cookie,
        )
      ).status,
    ).toBe(200);
    expect(
      (await f.call("/posts", "POST", content, f.authorCookie)).status,
    ).toBe(201);
  }));

it("records a manual registration switch and rolls back invalid transitions", () =>
  withModeration(async (f) => {
    const cookie = await f.admin();
    const path = "/admin/controls/registration";
    const change = { paused: true, reason, secret: f.secret };
    expect((await f.call(path, "PUT", change, f.authorCookie)).status).toBe(
      401,
    );
    expect((await f.call(path, "PUT", change, cookie)).status).toBe(200);
    expect(isModerationRegistrationPaused(f.db)).toBe(true);
    expect((await f.call(path, "PUT", change, cookie)).status).toBe(200);
    expect(
      await (await f.call("/admin/controls", "GET", undefined, cookie)).json(),
    ).toEqual({ registrationPaused: true });
    await f.report(f.named);
    const [item] = await f.cases(cookie);
    const decide = `/admin/reports/${item?.id}/decision`;
    expect(
      (
        await f.call(
          decide,
          "POST",
          { action: "reopen", reason, secret: f.secret },
          cookie,
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await f.call(
          decide,
          "POST",
          { action: "dismiss", reason, secret: f.secret },
          cookie,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await f.call(
          decide,
          "POST",
          { action: "reopen", reason, secret: f.secret },
          cookie,
        )
      ).status,
    ).toBe(200);
    expect(
      (await f.call(path, "PUT", { ...change, paused: false }, cookie)).status,
    ).toBe(200);
    expect(isModerationRegistrationPaused(f.db)).toBe(false);
    const h = (await (
      await f.call("/admin/history", "GET", undefined, cookie)
    ).json()) as { actions: { action: string }[] };
    expect(h.actions.map(({ action }) => action)).toEqual([
      "resume-registration",
      "reopen",
      "dismiss",
      "pause-registration",
    ]);
  }));

it("upgrades existing version-seven reports once and preserves the opaque case ID", () => {
  using dir = mkdtempDisposableSync(
    join(tmpdir(), "decognito-moderation-migrate-"),
  );
  const path = join(dir.path, "synthetic.sqlite");
  {
    using legacy = new DatabaseSync(path);
    for (const name of ["001", "002", "003", "005", "006", "007"]) {
      legacy.exec(
        readFileSync(
          new URL(`../server/migrations/${name}.sql`, import.meta.url),
          "utf8",
        ),
      );
    }
    legacy.exec(
      "PRAGMA user_version = 7; INSERT INTO identities(id, username, created_at) VALUES ('owner','cedarstone',1),('reader','sandpath',1); INSERT INTO posts(id,author,title,body,type,created_at) VALUES ('discussion','owner','A discussion','A note','Discussion',1); INSERT INTO reports VALUES ('reader','discussion','Synthetic prior report',2);",
    );
  }
  function openCase() {
    using current = openDatabase(path);
    expect(current.prepare("PRAGMA user_version").get()?.user_version).toBe(9);
    expect(current.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    const records = current
      .prepare("SELECT id, state FROM moderation_cases")
      .all();
    expect(records).toEqual([
      { id: expect.stringMatching(/^[a-f0-9]{32}$/), state: "pending" },
    ]);
    return records[0]?.id;
  }
  expect(openCase()).toBe(openCase());
});

it("limits only the separately metered privileged proofs", () =>
  withModeration(async (f) => {
    const wrong = randomBytes(32).toString("base64url");
    for (let index = 0; index < 10; index++)
      expect(
        (await f.call("/admin/session", "POST", { secret: wrong })).status,
      ).toBe(401);
    const limited = await f.call("/admin/session", "POST", {
      secret: f.secret,
    });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("60");
    expect((await f.call("/posts")).status).toBe(200);
    f.advance(60_000);
    const active = await f.admin();
    const summary = await f.call("/admin/summary", "GET", undefined, active);
    expect(summary.status).toBe(200);
    expect(await summary.json()).toMatchObject({
      activeAccounts: 3,
      restrictedAccounts: 0,
      postCount: 2,
      removedPosts: 0,
      pendingReports: 0,
      logicalDatabaseBytes: expect.any(Number),
    });
  }));

type SubjectCase = {
  id: string;
  kind: "reply" | "account";
  state: "pending" | "dismissed";
  reason: string;
  target: {
    byline: string;
    title: string;
    body: string;
    accountRestricted: boolean | null;
  };
};
async function subjectCases(f: ReturnType<typeof setup>, cookie: string) {
  const r = await f.call("/admin/subject-reports", "GET", undefined, cookie);
  expect(r.status).toBe(200);
  expect(r.headers.get("Cache-Control")).toBe("no-store");
  return ((await r.json()) as { reports: SubjectCase[] }).reports;
}

it("accepts individual public replies and profiles only from the authorized unblocked scope", () =>
  withModeration(async (f) => {
    const replyPath = `/posts/${f.named}/replies/${f.reply}/reports`;
    const accountPath = "/people/drybranch/reports";
    const data = { reason: "Privately submitted subject reason." };
    for (const path of [replyPath, accountPath])
      expect((await f.call(path, "POST", data)).status).toBe(401);
    expect(
      (
        await f.call(
          replyPath.replace(f.named, f.anonymous),
          "POST",
          data,
          f.reporterCookie,
        )
      ).status,
    ).toBe(404);
    expect((await f.call(replyPath, "POST", data, f.authorCookie)).status).toBe(
      404,
    );
    expect(
      (await f.call(accountPath, "POST", data, f.authorCookie)).status,
    ).toBe(422);
    expect(
      (
        await f.call(
          "/people/drybranch/block",
          "PUT",
          { active: true },
          f.reporterCookie,
        )
      ).status,
    ).toBe(200);
    for (const path of [replyPath, accountPath])
      expect((await f.call(path, "POST", data, f.reporterCookie)).status).toBe(
        404,
      );
    expect(
      (
        await f.call(
          "/people/drybranch/block",
          "PUT",
          { active: false },
          f.reporterCookie,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await f.call(
          "/people/papercross/block",
          "PUT",
          { active: true },
          f.authorCookie,
        )
      ).status,
    ).toBe(200);
    for (const path of [replyPath, accountPath])
      expect((await f.call(path, "POST", data, f.reporterCookie)).status).toBe(
        404,
      );
    expect(
      (
        await f.call(
          "/people/papercross/block",
          "PUT",
          { active: false },
          f.authorCookie,
        )
      ).status,
    ).toBe(200);
    for (const path of [replyPath, accountPath]) {
      expect((await f.call(path, "POST", data, f.reporterCookie)).status).toBe(
        201,
      );
      expect((await f.call(path, "POST", data, f.reporterCookie)).status).toBe(
        200,
      );
      expect(
        (
          await f.call(
            path,
            "POST",
            { reason: "Different report reason." },
            f.reporterCookie,
          )
        ).status,
      ).toBe(409);
    }
    expect(
      (
        await f.call(
          "/admin/subject-reports",
          "GET",
          undefined,
          f.reporterCookie,
        )
      ).status,
    ).toBe(401);
    const admin = await f.admin();
    const cases = await subjectCases(f, admin);
    expect(cases).toHaveLength(2);
    expect(cases).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "reply",
          target: {
            title: "UnicornCandidate",
            byline: "drybranch",
            body: "SharpBracket",
            accountRestricted: false,
          },
        }),
        expect.objectContaining({
          kind: "account",
          target: {
            title: "Public profile",
            byline: "drybranch",
            body: "",
            accountRestricted: false,
          },
        }),
      ]),
    );
    for (const secret of [f.reporter, f.author, "papercross"]) {
      expect(JSON.stringify(cases)).not.toContain(secret);
      for (const path of [`/posts/${f.named}/replies`, "/people/drybranch"])
        expect(JSON.stringify(await (await f.call(path)).json())).not.toContain(
          data.reason,
        );
    }
  }));

it("keeps anonymous reported replies masked, audits review, and clears erased evidence", () =>
  withModeration(async (f) => {
    const reply = randomUUID();
    f.db
      .prepare(
        "INSERT INTO replies(id, post, author, body, created_at, anonymous) VALUES (?, ?, ?, ?, ?, 1)",
      )
      .run(
        reply,
        f.named,
        f.author,
        "A public anonymous contribution",
        f.now(),
      );
    const path = `/posts/${f.named}/replies/${reply}/reports`;
    const submitted = { reason: "The individual reply needs review." };
    expect(
      (await f.call(path, "POST", submitted, f.reporterCookie)).status,
    ).toBe(201);
    expect(
      (
        await f.call(
          "/people/drybranch/reports",
          "POST",
          submitted,
          f.readerCookie,
        )
      ).status,
    ).toBe(201);
    const admin = await f.admin();
    const queue = await subjectCases(f, admin);
    const item = queue.find(({ kind }) => kind === "reply");
    const profile = queue.find(({ kind }) => kind === "account");
    expect(item?.target).toMatchObject({
      byline: "nobody",
      accountRestricted: null,
    });
    const evidence = `/admin/subject-reports/${item?.id}`;
    const input = { secret: f.secret, reason };
    expect(
      (await f.call(evidence + "/restrict-account", "POST", input, admin))
        .status,
    ).toBe(404);
    expect(
      (
        await f.call(
          evidence + "/decision",
          "POST",
          { ...input, action: "remove" },
          admin,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await f.call(
          evidence + "/decision",
          "POST",
          { ...input, action: "dismiss" },
          admin,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await f.call(
          evidence + "/decision",
          "POST",
          { ...input, action: "reopen" },
          admin,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await f.call(
          `/admin/subject-reports/${profile?.id}/restrict-account`,
          "POST",
          input,
          admin,
        )
      ).status,
    ).toBe(200);
    expect(
      (await f.call("/posts", "POST", content, f.authorCookie)).status,
    ).toBe(403);
    const history = await (
      await f.call("/admin/history", "GET", undefined, admin)
    ).json();
    expect(history).toMatchObject({
      actions: [
        { action: "restrict-account", subjectKind: "account" },
        { action: "reopen", subjectKind: "reply" },
        { action: "dismiss", subjectKind: "reply" },
      ],
    });
    expect(JSON.stringify(history)).not.toContain(submitted.reason);
    expect(JSON.stringify(history)).not.toContain(
      "A public anonymous contribution",
    );
    expect(
      (
        await f.call(
          `/posts/${f.named}/replies/${reply}`,
          "DELETE",
          undefined,
          f.authorCookie,
        )
      ).status,
    ).toBe(200);
    expect(await subjectCases(f, admin)).toMatchObject([{ kind: "account" }]);
    f.db
      .prepare("UPDATE identities SET deleted_at = ? WHERE id = ?")
      .run(f.now(), f.author);
    expect(await subjectCases(f, admin)).toEqual([]);
  }));
