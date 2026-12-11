import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../server/app.ts";
import { sessions } from "../server/auth.ts";
import { openDatabase } from "../server/db.ts";
import { postInput } from "../src/contracts.ts";
import { reservedNames } from "../src/usernames.ts";

const origin = "https://localhost";
const password = "AnV98$mpd!7Ki#2cwSRqL9";
const content = {
  title: "Field notes",
  body: "Some observations",
  type: "Question",
  channels: ["technology"],
};
let now: number;
let db: DatabaseSync;
let app: ReturnType<typeof createApp>;
beforeEach(() => {
  now = Date.now();
  db = openDatabase(":memory:");
  app = createApp(db, origin, () => now, undefined, {
    anonymousPublishing: true,
  });
});
afterEach(() => db.close());

function call(path: string, method = "GET", data?: unknown, cookie = "") {
  return app.request(origin + "/api/v1" + path, {
    method,
    headers: {
      Origin: origin,
      Cookie: cookie,
      "Content-Type": "application/json",
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
}
function user(name: string, created = 0) {
  const id = randomUUID();
  db.prepare(
    "INSERT INTO identities(id, username, created_at) VALUES(?,?,?)",
  ).run(id, name, now + created);
  const cookie = "__Host-decognito=" + sessions(db, true, () => now).create(id);
  return { id, cookie, name };
}
async function register(name: string) {
  const res = await call("/auth/register", "POST", {
    username: name,
    password,
    policy: true,
    permanentUsername: true,
    savedPassword: true,
  });
  expect(res.status).toBe(201);
  const { account } = await res.json();
  return {
    id: account.id as string,
    name,
    cookie: res.headers.get("set-cookie")!.split(";")[0]!,
  };
}
async function get(path: string, cookie = "") {
  const res = await call(path, "GET", undefined, cookie);
  expect(res.status, path).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  return res.json();
}
async function create(path: string, data: object, cookie: string) {
  const res = await call(
    path,
    "POST",
    { requestId: randomUUID(), ...data },
    cookie,
  );
  expect(res.status, path).toBe(201);
  return (await res.json()).id as string;
}
describe("private actor, public byline", () => {
  it("requires a supported local writer, a session and a request ID; old-style named calls reject unexpected mode fields", async () => {
    const a = user("silverfern");
    const args = { ...content, requestId: randomUUID() };
    expect((await get("/status")).anonymousPublishing).toBe(true);
    expect((await call("/anonymous/posts", "POST", args)).status).toBe(401);
    expect(
      (await call("/anonymous/posts", "POST", content, a.cookie)).status,
    ).toBe(400);
    expect(
      (await call("/posts", "POST", { ...args, anonymous: true }, a.cookie))
        .status,
    ).toBe(400);
    for (const [appOrigin, enabled] of [
      [origin, false],
      ["https://example.test", true],
    ] as const) {
      app = createApp(db, appOrigin, () => now, undefined, {
        anonymousPublishing: enabled,
      });
      const req = (path: string, payload?: object) =>
        app.request(appOrigin + "/api/v1" + path, {
          method: payload ? "POST" : "GET",
          headers: {
            Origin: appOrigin,
            Cookie: a.cookie,
            "Content-Type": "application/json",
          },
          ...(payload ? { body: JSON.stringify(payload) } : {}),
        });
      expect((await (await req("/status")).json()).anonymousPublishing).toBe(
        false,
      );
      expect((await req("/anonymous/posts", args)).status).toBe(404);
      expect(
        (
          await req("/anonymous/posts/" + randomUUID() + "/replies", {
            body: "Note",
            requestId: randomUUID(),
          })
        ).status,
      ).toBe(404);
    }
    expect(db.prepare("SELECT COUNT(*) AS n FROM posts").get()?.n).toBe(0);
  });

  it("retires only the deleting reporter's records without changing either public byline", async () => {
    const author = await register("silverfern");
    const retiring = await register("goldfinch");
    const remaining = await register("quietorbit");
    const named = await call("/posts", "POST", content, author.cookie);
    expect(named.status).toBe(201);
    const ids = [
      (await named.json()).id as string,
      await create("/anonymous/posts", content, author.cookie),
    ];
    const publicThreads = () =>
      Promise.all(ids.map((id) => get("/posts/" + id)));
    const before = await publicThreads();
    const reporters = db.prepare(
      "SELECT reporter FROM reports WHERE post = ? ORDER BY reporter",
    );
    for (const id of ids) {
      for (const account of [retiring, remaining]) {
        const response = await call(
          "/posts/" + id + "/reports",
          "POST",
          { reason: "Synthetic moderation fixture." },
          account.cookie,
        );
        expect(response.status).toBe(201);
      }
      expect(reporters.all(id).map((r) => r.reporter)).toEqual(
        [retiring.id, remaining.id].sort(),
      );
    }

    expect(
      (await call("/me", "DELETE", { password }, retiring.cookie)).status,
    ).toBe(200);
    for (const id of ids)
      expect(reporters.all(id)).toEqual([{ reporter: remaining.id }]);
    expect(await publicThreads()).toEqual(before);
  });

  it("separates two real registered actors sharing a byline from guests and from a deleted reply", async () => {
    const a = await register("silverfern");
    const b = await register("goldfinch");
    const id = await create("/anonymous/posts", content, a.cookie);
    const path = "/posts/" + id;
    const rp = path + "/replies";
    const parent = await create(
      "/anonymous" + rp,
      { body: "Root observation." },
      b.cookie,
    );
    now++;
    const child = await create(
      "/anonymous" + rp,
      { body: "Child observation.", parent },
      a.cookie,
    );
    for (const [cookie, ownPost] of [
      ["", false],
      [a.cookie, true],
      [b.cookie, false],
    ] as const) {
      const { post } = await get(path, cookie);
      expect(post).toMatchObject({
        author: "nobody",
        authorKind: "anonymous",
        canManage: ownPost,
        id,
      });
      const { replies } = await get(rp, cookie);
      expect(
        replies.map(
          (r: {
            id: string;
            author: string;
            authorKind: string;
            canManage: boolean;
          }) => [r.id, r.author, r.authorKind, r.canManage],
        ),
      ).toEqual([
        [parent, "nobody", "anonymous", cookie === b.cookie],
        [child, "nobody", "anonymous", cookie === a.cookie],
      ]);
      for (const privateValue of [a.id, b.id, a.name, b.name])
        expect(JSON.stringify({ post, replies })).not.toContain(privateValue);
    }
    expect((await call("/people/nobody")).status).toBe(404);
    expect(
      (await call("/people/nobody/block", "PUT", { active: true }, a.cookie))
        .status,
    ).toBe(404);
    expect(
      (await call(path + "/vote", "PUT", { value: 1 }, a.cookie)).status,
    ).toBe(422);
    expect(
      (await call(path + "/vote", "PUT", { value: 1 }, b.cookie)).status,
    ).toBe(200);
    expect((await call(path, "DELETE", undefined, b.cookie)).status).toBe(403);
    expect(
      (await call(rp + "/" + parent, "PUT", { body: "Another text" }, a.cookie))
        .status,
    ).toBe(404);
    expect(
      (await call(rp + "/" + parent, "PUT", { body: "More context" }, b.cookie))
        .status,
    ).toBe(200);
    expect(
      (
        await call(
          path + "/reports",
          "POST",
          { reason: "Needs review" },
          b.cookie,
        )
      ).status,
    ).toBe(201);
    expect(
      db
        .prepare(
          "SELECT p.author FROM reports t JOIN posts p ON p.id = t.post WHERE t.post = ?",
        )
        .get(id)?.author,
    ).toBe(a.id);
    expect((await call("/me", "DELETE", { password }, b.cookie)).status).toBe(
      200,
    );
    expect((await get(rp, a.cookie)).replies).toMatchObject([
      {
        id: parent,
        author: null,
        authorKind: "deleted",
        canManage: false,
        body: "",
      },
      {
        id: child,
        parent,
        author: "nobody",
        authorKind: "anonymous",
        canManage: true,
      },
    ]);
    expect(
      (
        await call(
          "/anonymous" + rp,
          "POST",
          { body: "Later", requestId: randomUUID() },
          b.cookie,
        )
      ).status,
    ).toBe(401);
    expect(
      db
        .prepare("SELECT COUNT(*) AS n FROM reply_requests WHERE author=?")
        .get(b.id)?.n,
    ).toBe(0);
    expect((await call(path, "DELETE", undefined, a.cookie)).status).toBe(200);
    expect((await call(path)).status).toBe(404);
    expect(
      db
        .prepare("SELECT reply, fingerprint FROM reply_requests WHERE author=?")
        .get(a.id),
    ).toEqual({ reply: null, fingerprint: null });
  });

  it("keeps per-actor request receipts across mode, parent, content changes, uncertain responses and deletion", async () => {
    const a = user("silverfern"),
      b = user("goldfinch");
    const args = { ...content, requestId: randomUUID() };
    const responses = await Promise.all(
      [1, 2].map(() => call("/anonymous/posts", "POST", args, a.cookie)),
    );
    expect(responses.map((r) => r.status).sort()).toEqual([200, 201]);
    const ids = await Promise.all(
      responses.map(async (r) => (await r.json()).id as string),
    );
    expect(ids[0]).toBe(ids[1]);
    expect((await call("/posts", "POST", args, a.cookie)).status).toBe(409);
    expect(
      (
        await call(
          "/anonymous/posts",
          "POST",
          { ...args, title: "Changed" },
          a.cookie,
        )
      ).status,
    ).toBe(409);
    const other = await create("/posts", args, b.cookie);
    expect(
      (await call("/anonymous/posts", "POST", args, b.cookie)).status,
    ).toBe(409);
    const rp = "/posts/" + ids[0] + "/replies";
    const message = { body: "Test reply", requestId: randomUUID() };
    const id = await create("/anonymous" + rp, message, a.cookie);
    expect(
      (await call("/anonymous" + rp, "POST", message, a.cookie)).status,
    ).toBe(200);
    expect((await call(rp, "POST", message, a.cookie)).status).toBe(409);
    expect(
      (
        await call(
          "/anonymous" + rp,
          "POST",
          { ...message, body: "Different" },
          a.cookie,
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await call(
          "/anonymous/posts/" + other + "/replies",
          "POST",
          message,
          a.cookie,
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await call(
          "/anonymous" + rp,
          "POST",
          { ...message, parent: id },
          a.cookie,
        )
      ).status,
    ).toBe(409);
    expect(
      (await call(rp, "POST", { ...message, anonymous: true }, b.cookie))
        .status,
    ).toBe(400);
    expect(
      (await call("/anonymous" + rp, "POST", { body: "Lost ID" }, b.cookie))
        .status,
    ).toBe(400);
    expect(
      (await call("/anonymous" + rp, "POST", message, b.cookie)).status,
    ).toBe(201);
    expect(
      (await call(rp + "/" + id, "DELETE", undefined, a.cookie)).status,
    ).toBe(200);
    const receipt = db.prepare(
      "SELECT reply, fingerprint FROM reply_requests WHERE author = ? AND request_id = ?",
    );
    expect(receipt.get(a.id, message.requestId)).toEqual({
      reply: null,
      fingerprint: null,
    });
    expect(
      (await call("/anonymous" + rp, "POST", message, a.cookie)).status,
    ).toBe(409);
    expect((await call(rp, "POST", message, a.cookie)).status).toBe(409);
    now += 86_400_001;
    await create(rp, { body: "Fresh request." }, b.cookie);
    expect(receipt.get(a.id, message.requestId)).toBeUndefined();
  });

  it("keeps anonymous activity and votes out of named profile filters, counts, top channels, friends and people ranking", async () => {
    const a = user("silverfern", -5),
      b = user("goldfinch");
    const viewer = user("sandpiper", 5);
    const profile = () => get("/people/silverfern", viewer.cookie);
    const people = () => get("/people", viewer.cookie);
    expect(
      (
        await call(
          "/people/silverfern/friend",
          "PUT",
          { active: true },
          viewer.cookie,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await call(
          "/channels/technology",
          "PUT",
          { subscribed: true },
          viewer.cookie,
        )
      ).status,
    ).toBe(200);
    const before = await profile(),
      order = await people();
    expect(order.people.map((p: { username: string }) => p.username)).toEqual([
      "goldfinch",
      "silverfern",
    ]);
    const id = await create("/anonymous/posts", content, a.cookie);
    const rp = "/posts/" + id + "/replies";
    await create("/anonymous" + rp, { body: "A neutral comment." }, a.cookie);
    expect(
      (await call("/posts/" + id + "/vote", "PUT", { value: 1 }, b.cookie))
        .status,
    ).toBe(200);
    expect(await profile()).toEqual(before);
    expect(await people()).toEqual(order);
    for (const query of [
      "author=silverfern",
      "view=friends",
      "author=silverfern&q=observations",
      "author=nobody",
    ]) {
      expect((await get("/posts?" + query, viewer.cookie)).posts).toEqual([]);
    }
    for (const query of [
      "view=world",
      "view=latest",
      "channel=technology",
      "q=neutral",
    ]) {
      expect((await get("/posts?" + query, viewer.cookie)).posts).toMatchObject(
        [{ id, authorKind: "anonymous", author: "nobody" }],
      );
    }
    expect(
      (
        await call(
          "/posts/" + id + "/preferences",
          "PUT",
          { saved: true },
          viewer.cookie,
        )
      ).status,
    ).toBe(200);
    expect((await get("/posts?view=saved", viewer.cookie)).posts).toMatchObject(
      [{ id }],
    );
    const named = await create("/posts", content, a.cookie);
    expect(
      (await get("/posts?author=silverfern", viewer.cookie)).posts,
    ).toMatchObject([{ id: named, authorKind: "named" }]);
    expect(
      (await get("/posts?view=friends", viewer.cookie)).posts,
    ).toMatchObject([{ id: named }]);
    expect((await profile()).person).toMatchObject({
      posts: 1,
      upvotes: 1,
      channels: ["technology"],
    });
    expect(
      (await people()).people.map((p: { username: string }) => p.username),
    ).toEqual(["silverfern", "goldfinch"]);
  });

  it.each([true, false])(
    "applies private actor blocks in both directions to posts, replies, counts, search and further actions (viewer started: %s)",
    async (viewerBlocks) => {
      const a = user("silverfern"),
        b = user("goldfinch"),
        c = user("sandpiper");
      const hidden = await create("/anonymous/posts", content, a.cookie);
      const visible = await create("/anonymous/posts", content, b.cookie);
      const rp = "/posts/" + visible + "/replies";
      const reply = await create(
        "/anonymous" + rp,
        { body: "lilacword" },
        a.cookie,
      );
      expect(
        (
          await call(
            "/people/" + (viewerBlocks ? a.name : c.name) + "/block",
            "PUT",
            { active: true },
            viewerBlocks ? c.cookie : a.cookie,
          )
        ).status,
      ).toBe(200);
      expect(
        (await call("/posts/" + hidden, "GET", undefined, c.cookie)).status,
      ).toBe(404);
      expect(
        (
          await call(
            "/posts/" + hidden + "/vote",
            "PUT",
            { value: 1 },
            c.cookie,
          )
        ).status,
      ).toBe(404);
      expect((await get("/posts/" + visible, c.cookie)).post.replies).toBe(0);
      expect((await get(rp, c.cookie)).replies).toEqual([]);
      expect((await get("/posts?q=lilacword", c.cookie)).posts).toEqual([]);
      expect(
        (await get("/posts?status=unanswered", c.cookie)).posts,
      ).toMatchObject([{ id: visible }]);
      expect(
        (await get("/channels", c.cookie)).channels.find(
          (k: { slug: string }) => k.slug === "technology",
        ).posts,
      ).toBe(2);
      expect(
        (
          await call(
            "/anonymous" + rp,
            "POST",
            { parent: reply, body: "Note", requestId: randomUUID() },
            c.cookie,
          )
        ).status,
      ).toBe(422);
      expect((await get(rp)).replies).toMatchObject([
        { id: reply, author: "nobody" },
      ]);
      expect((await get("/posts?q=lilacword")).posts).toMatchObject([
        { id: visible },
      ]);
    },
  );
});

it("upgrades a v4 file without renaming, re-attributing, or invalidating a legacy named receipt; reopens idempotently", async () => {
  const dir = mkdtempSync(join(tmpdir(), "decognito-anon-v4-"));
  const dbPath = join(dir, "sample.sqlite");
  const id = randomUUID(),
    reply = randomUUID(),
    actor = randomUUID(),
    rid = randomUUID();
  const payload = postInput.parse({ ...content, requestId: rid });
  try {
    const legacy = new DatabaseSync(dbPath);
    try {
      legacy.exec("PRAGMA foreign_keys = ON");
      for (const f of ["001", "002", "003"])
        legacy.exec(
          readFileSync(
            new URL("../server/migrations/" + f + ".sql", import.meta.url),
            "utf8",
          ),
        );
      const reserve = legacy.prepare(
        "INSERT INTO reserved_username_terms(term) VALUES (?)",
      );
      for (const term of reservedNames) reserve.run(term);
      legacy.exec("PRAGMA user_version = 4");
      legacy
        .prepare("INSERT INTO identities(id,username,created_at) VALUES(?,?,?)")
        .run(actor, "silverfern", now);
      legacy
        .prepare(
          "INSERT INTO posts(id,author,title,body,type,created_at) VALUES(?,?,?,?,?,?)",
        )
        .run(id, actor, payload.title, payload.body, payload.type, now);
      legacy
        .prepare(
          "INSERT INTO replies(id,post,author,body,created_at) VALUES(?,?,?,?,?)",
        )
        .run(reply, id, actor, "Original", now);
      legacy
        .prepare("INSERT INTO post_requests VALUES(?,?,?,?,?)")
        .run(
          actor,
          rid,
          id,
          createHash("sha256").update(JSON.stringify(payload)).digest("hex"),
          now + 86_400_000,
        );
    } finally {
      legacy.close();
    }
    for (let n = 0; n < 2; n++) {
      const upgraded = openDatabase(dbPath);
      try {
        expect(
          upgraded.prepare("PRAGMA user_version").get()?.user_version,
        ).toBe(7);
        for (const tbl of ["posts", "replies"]) {
          expect(
            upgraded.prepare("SELECT author,anonymous FROM " + tbl).get(),
          ).toEqual({ author: actor, anonymous: 0 });
          expect(() =>
            upgraded.prepare("UPDATE " + tbl + " SET anonymous=1").run(),
          ).toThrow("fixed");
        }
        expect(upgraded.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        expect(
          upgraded.prepare("PRAGMA integrity_check").get()?.integrity_check,
        ).toBe("ok");
        expect(
          upgraded
            .prepare("SELECT 1 FROM identities WHERE username='nobody'")
            .get(),
        ).toBeUndefined();
        const cookie =
          "__Host-decognito=" +
          sessions(upgraded, true, () => now).create(actor);
        app = createApp(upgraded, origin, () => now, undefined, {
          anonymousPublishing: true,
        });
        const res = await call("/posts", "POST", payload, cookie);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ id });
        expect(
          (await call("/anonymous/posts", "POST", payload, cookie)).status,
        ).toBe(409);
      } finally {
        upgraded.close();
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
