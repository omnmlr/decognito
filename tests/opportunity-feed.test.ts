import { afterEach, beforeEach, expect, it } from "vitest";
import { createApp } from "../server/app.ts";
import { openDatabase } from "../server/db.ts";
import { sessions } from "../server/auth.ts";
import type { AttributedPost } from "../src/model.ts";

const now = Date.UTC(2026, 0, 20),
  hour = 3_600_000,
  origin = "https://localhost";
const preview = "/preview/interests/opportunity",
  ordinary = "/posts?view=interests";
type App = ReturnType<typeof createApp>;
type Page = { posts: AttributedPost[]; next: boolean };
let db: ReturnType<typeof openDatabase>, app: App;
const users = [
  "reader",
  "guest-two",
  "author",
  "blocked",
  "blocker",
  "retired",
] as const;
let cookies: Record<string, string>;
beforeEach(() => {
  db = openDatabase(":memory:");
  app = createApp(db, origin, () => now, undefined, {
    opportunityFeedPreview: true,
  });
  const session = sessions(db, true, () => now);
  cookies = {};
  for (const name of users) {
    db.prepare(
      "INSERT INTO identities(id,username,created_at) VALUES(?,?,?)",
    ).run(name, name, now - 3 * 24 * hour);
    cookies[name] = "__Host-decognito=" + session.create(name);
  }
});
afterEach(() => db.close());

function call(
  path: string,
  cookie: string | undefined = cookies.reader,
  server = app,
) {
  return server.request(origin + "/api/v1" + path, {
    headers: cookie ? { Cookie: cookie } : {},
  });
}
async function read(path: string, cookie = cookies.reader): Promise<Page> {
  const res = await call(path, cookie);
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  return res.json();
}
async function interests(who: string, slugs: string[]) {
  const response = await app.request(origin + "/api/v1/me/interests", {
    method: "PUT",
    headers: {
      Origin: origin,
      Cookie: cookies[who]!,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ interests: slugs }),
  });
  expect(response.status).toBe(200);
}
function add(
  id: string,
  kind = "Discussion",
  age = hour / 2,
  options: {
    author?: string;
    channel?: string;
    solved?: boolean;
    anonymous?: boolean;
  } = {},
) {
  db.prepare(
    "INSERT INTO posts(id,author,title,body,type,created_at,solved,anonymous) VALUES(?,?,?,?,?,?,?,?)",
  ).run(
    id,
    options.author ?? "author",
    id,
    "",
    kind,
    now - age,
    Number(options.solved ?? false),
    Number(options.anonymous ?? false),
  );
  db.prepare("INSERT INTO post_channels VALUES(?,?,0)").run(
    id,
    options.channel ?? "science",
  );
}
function head(n = 24) {
  for (let i = 0; i < n; i++)
    add("head-" + String(i).padStart(3, "0"), "Discussion", 1000 + i);
}
function reply(id: string, post: string, who: string, removed = false) {
  db.prepare(
    "INSERT INTO replies(id,post,author,body,created_at,deleted_at) VALUES(?,?,?,?,?,?)",
  ).run(id, post, who, removed ? "" : "fixture", now - 1, removed ? now : null);
}
const ids = (list: Page) => list.posts.map((p) => p.id);
const pages = (path: string, page: number) =>
  path + (path.includes("?") ? "&" : "?") + "page=" + page;

it("requires explicit local configuration and an active account; only the caller's feed setting and page are accepted", async () => {
  for (const server of [
    createApp(db, origin, () => now),
    createApp(db, "https://example.invalid", () => now, undefined, {
      opportunityFeedPreview: true,
    }),
  ])
    expect((await call(preview, cookies.reader, server)).status).toBe(404);
  expect((await call(preview, "")).status).toBe(401);
  for (const q of [
    "page=0",
    "page=51",
    "page=1.5",
    "author=author",
    "viewer=guest-two",
    "topic=science",
  ])
    expect((await call(preview + "?" + q)).status).toBe(400);
  db.prepare("UPDATE identities SET feed_enabled=0 WHERE id='reader'").run();
  expect((await call(preview)).status).toBe(403);
  expect((await call(preview, cookies["guest-two"])).status).toBe(200);
  expect((await call(ordinary)).status).toBe(200);
  db.prepare(
    "UPDATE sessions SET expires_at=? WHERE identity_id='guest-two'",
  ).run(now);
  expect((await call(preview, cookies["guest-two"])).status).toBe(401);
});

it("integrates declared interests with one stable promotion across pages, unmodified post DTOs, and no stored state", async () => {
  await interests("reader", ["science"]);
  head(29);
  add("newer", "Question", 2 * hour);
  add("eligible-z", "Help", 12 * hour);
  add("eligible-a", "Question", 12 * hour, { anonymous: true });
  add("unrelated", "Question", 12 * hour, { channel: "music" });
  // No writes during reads: even opt-in is local process configuration, not a saved viewer preference.
  const changes = () =>
    db.prepare("SELECT total_changes() AS count").get()!.count;
  const before = changes();
  const regular: AttributedPost[] = [],
    alternative: AttributedPost[] = [];
  for (let p = 1; p <= 3; p++) {
    const base = await read(pages(ordinary, p)),
      alt = await read(pages(preview, p));
    expect(alt.next).toBe(base.next);
    regular.push(...base.posts);
    alternative.push(...alt.posts);
  }
  const at = regular.findIndex((p) => p.id === "eligible-a");
  expect(at).toBeGreaterThan(15);
  const expected = regular.slice();
  expected.splice(7, 0, expected.splice(at, 1)[0]!);
  expect(alternative).toEqual(expected);
  expect(alternative[7]).toMatchObject({
    author: "nobody",
    authorKind: "anonymous",
    canManage: false,
  });
  expect(new Set(alternative.map((p) => p.id)).size).toBe(regular.length);
  expect((await read(preview)).posts).toEqual(alternative.slice(0, 15));
  expect(await read(preview, cookies["guest-two"])).toEqual(
    await read(ordinary, cookies["guest-two"]),
  );
  expect(changes()).toBe(before);
  await interests("reader", []);
  expect(await read(preview)).toEqual(await read(ordinary));
});

it("reuses real block, retirement and mute boundaries; a deleted or blocked reply is not an answer for this viewer", async () => {
  await interests("reader", ["science", "technology"]);
  head(21);
  add("qualified", "Help", 8 * hour);
  reply("deleted-r", "qualified", "author", true);
  reply("hidden-r", "qualified", "blocked");
  add("has-reply", "Question", 11 * hour);
  reply("shown-r", "has-reply", "author");
  add("resolved", "Question", 12 * hour, { solved: true });
  for (const who of ["blocked", "blocker", "retired"])
    add(who + "-post", "Question", 12 * hour, { author: who, anonymous: true });
  db.exec(
    "INSERT INTO blocks VALUES('reader','blocked'),('blocker','reader'); UPDATE identities SET deleted_at=1 WHERE id='retired'",
  );
  add("muted-item", "Help", 12 * hour);
  db.prepare(
    "INSERT INTO post_settings(identity_id,post,muted) VALUES('reader','muted-item',1)",
  ).run();
  add("multi-channel-muted", "Help", 12 * hour);
  db.exec(
    "INSERT INTO post_channels VALUES('multi-channel-muted','technology',1); UPDATE channel_settings SET muted=1 WHERE identity_id='reader' AND channel='technology'",
  );
  add("not-subscribed", "Help", 12 * hour, { channel: "music" });
  add("expired", "Question", 12 * hour + 1);
  add("too-early", "Question", 2 * hour - 1);
  const a = await read(preview),
    b = await read(pages(preview, 2));
  expect(a.posts[7]).toMatchObject({ id: "qualified", replies: 0 });
  for (const excluded of [
    "blocked-post",
    "blocker-post",
    "retired-post",
    "muted-item",
    "multi-channel-muted",
  ])
    expect([...ids(a), ...ids(b)]).not.toContain(excluded);
  // A freshly visible reply removes eligibility. Every other case is outside the slot rules.
  reply("new-answer", "qualified", "author");
  expect(await read(preview)).toEqual(await read(ordinary));
});

it("honors the inclusive younger boundary, changes in blocks, repeated reads and the first seven protected positions", async () => {
  await interests("reader", ["science"]);
  head(7);
  add("already-top", "Help", 2 * hour);
  expect(await read(preview)).toEqual(await read(ordinary));
  add("just-newer", "Discussion", hour);
  expect((await read(preview)).posts[7]?.id).toBe("already-top");
  db.exec("INSERT INTO blocks VALUES ('author','reader')");
  expect(await read(preview)).toEqual({ posts: [], next: false });
});

it("restricts the global pool before visibility; no fallback scans past 600 even when every newer post is hidden", async () => {
  await interests("reader", ["science"]);
  add("outside-pool", "Question", 7 * hour);
  db.exec("INSERT INTO blocks VALUES('reader','blocked')");
  for (let i = 0; i < 599; i++)
    add("hidden-" + i, "Discussion", i + 1, { author: "blocked" });
  expect(ids(await read(preview))).toEqual(["outside-pool"]);
  add("six-hundredth", "Discussion", 1, { author: "blocked" });
  expect(await read(preview)).toEqual({ posts: [], next: false });
  expect(await read(ordinary)).toEqual({ posts: [], next: false });
});

it("never displaces a protected question; among the remaining eligible posts exactly one wins", async () => {
  await interests("reader", ["science"]);
  for (let i = 0; i < 7; i++)
    add("protected-" + i, "Question", (2 + i / 10) * hour);
  // Older posts below first 7 have less time score. A protected item cannot become
  // the slot candidate; a second eligible item in the tail cannot cause an extra shift.
  for (let i = 0; i < 10; i++) add("middle-" + i, "Discussion", 4 * hour);
  add("due-mid", "Help", 6 * hour);
  add("due-late", "Question", 9 * hour);
  const regular = await read(ordinary),
    alt = await read(preview);
  expect(ids(alt).slice(0, 7)).toEqual(ids(regular).slice(0, 7));
  expect(ids(alt)[7]).toBe("due-late");
  expect(ids(alt).slice(8)).toEqual(ids(regular).slice(7, 14));
});

it("checks every older answered candidate before promoting the last eligible one, and stops at an empty tail", async () => {
  await interests("reader", ["science"]);
  head(18);
  for (let i = 0; i < 80; i++) {
    const id = "question-" + String(i).padStart(2, "0");
    add(id, "Question", 4 * hour);
    if (i < 79) reply("answer-" + i, id, "guest-two");
  }
  // All timestamps tie. The opportunity scan is ID ascending; normal ranking is ID descending.
  expect((await read(preview)).posts[7]?.id).toBe("question-79");
  reply("final-answer", "question-79", "guest-two");
  for (const page of [1, 2, 6, 7])
    expect(await read(pages(preview, page))).toEqual(
      await read(pages(ordinary, page)),
    );
});

it.each([1, 5])(
  "hydrates visible reply counts only for Interests page %i and lookahead",
  async (page) => {
    const highest = 89 - (page - 1) * 15;
    // Exact ties test deterministic ID ordering. Each post has one visible reply,
    // one blocked reply and the same creation time, including the anonymous post.
    db.exec("INSERT INTO blocks VALUES ('reader', 'blocked')");
    for (let i = 0; i < 90; i++) {
      const id = "rankpage" + String(i).padStart(3, "0");
      add(id, "Discussion", hour, { anonymous: i === highest - 11 });
      reply("visible" + i, id, "author");
      reply("blocked" + i, id, "blocked");
    }
    const prepare = db.prepare.bind(db);
    let seen = 0;
    db.function("countVisibleForFixture", () => ++seen);
    db.prepare = (sql) =>
      prepare(
        sql.includes("LIMIT 16 OFFSET")
          ? sql.replace(
              "(SELECT COUNT(*)",
              "(SELECT COUNT(countVisibleForFixture())",
            )
          : sql,
      );
    try {
      const result = await read(pages(ordinary, page));
      expect(ids(result)).toEqual(
        Array.from(
          { length: 15 },
          (_, i) => "rankpage" + String(highest - i).padStart(3, "0"),
        ),
      );
      expect(result.next).toBe(true);
      expect(result.posts.every((item) => item.replies === 1)).toBe(true);
      expect(
        result.posts.find(
          (item) =>
            item.id === "rankpage" + String(highest - 11).padStart(3, "0"),
        )?.author,
      ).toBe("nobody");
      expect(seen).toBe(16);
      seen = 0;
      const last = await read(pages(ordinary, 6));
      expect(last.next).toBe(false);
      expect(seen).toBe(15);
      seen = 0;
      expect(await read(pages(ordinary, 7))).toEqual({
        posts: [],
        next: false,
      });
      expect(seen).toBe(0);
    } finally {
      db.prepare = prepare;
    }
  },
);

it("counts a matching subscription once, rejects any muted tag and respects the recency floor and inclusive cutoff", async () => {
  const day = 24 * hour;
  await interests("reader", ["science", "art", "technology"]);
  add("third-match", "Discussion", 2 * hour, {
    channel: "music",
    author: "reader",
    anonymous: true,
  });
  add("two-matches", "Discussion", 3 * hour);
  add("muted", "Discussion", 0);
  add("unsubscribed", "Discussion", 0, { channel: "life" });
  add("boundary", "Discussion", 30 * day);
  add("expired", "Discussion", 30 * day + 1);
  add("floor", "Discussion", 3 * day);
  db.exec(`
    INSERT INTO post_channels VALUES ('third-match','life',1),('third-match','science',2),
      ('two-matches','art',1),('muted','art',1),('muted','technology',2);
    UPDATE channel_settings SET muted=1 WHERE identity_id='reader' AND channel='technology';
  `);
  const page = await read(ordinary);
  expect(ids(page)).toEqual([
    "third-match",
    "two-matches",
    "unsubscribed",
    "floor",
    "boundary",
  ]);
  expect(page.posts[0]).toMatchObject({
    author: "nobody",
    canManage: true,
    authorKind: "anonymous",
  });
  expect(page.next).toBe(false);
  // The same account can still explicitly request ordinary Interests with Feed Off.
  db.exec("UPDATE identities SET feed_enabled=0 WHERE id='reader'");
  expect(await read(ordinary)).toEqual(page);
  expect((await call(preview)).status).toBe(403);
});

it("keeps signed raw vote totals but clips both ranking extremes before time and ID ties", async () => {
  const vote = db.prepare("INSERT INTO votes VALUES(?,?,?)");
  for (let i = 0; i < 12; i++)
    db.prepare(
      "INSERT INTO identities(id,username,created_at) VALUES(?,?,1)",
    ).run("voter" + i, "voter" + i);
  for (const [id, net, age] of [
    ["older-positive", 12, hour],
    ["newer-positive", 6, 0],
    ["older-negative", -6, hour],
    ["newer-negative", -12, 0],
    ["same-score-older", 1, 6 * hour],
    ["same-score-newer", 0, 0],
  ] as const) {
    add(id, "Discussion", age);
    for (let i = 0; i < Math.abs(net); i++)
      vote.run("voter" + i, id, Math.sign(net));
  }
  const result = await read(ordinary);
  expect(ids(result)).toEqual([
    "newer-positive",
    "older-positive",
    "same-score-newer",
    "same-score-older",
    "newer-negative",
    "older-negative",
  ]);
  expect(result.posts.map((p) => p.score)).toEqual([6, 12, 0, 1, -12, -6]);
});

it("rechecks membership, mutes and visible replies between signed-in Interests pages", async () => {
  const id = (i: number) => "continuation-" + String(i).padStart(2, "0");
  const descending = (high: number, count: number) =>
    Array.from({ length: count }, (_, i) => id(high - i));
  await interests("reader", ["science", "art", "technology"]);
  const tag = db.prepare("INSERT INTO post_channels VALUES(?,?,1)");
  for (let i = 0; i < 40; i++) {
    add(id(i), "Question", hour, { channel: i >= 20 ? "science" : "life" });
    if (i >= 20 && i % 2 === 0) tag.run(id(i), "art"); // Two matches still count once.
  }
  add("zz-muted", "Question", hour);
  tag.run("zz-muted", "technology");
  add("zz-blocked", "Question", hour, { author: "blocker" });
  db.exec(`
    UPDATE channel_settings SET muted=1 WHERE identity_id='reader' AND channel='technology';
    INSERT INTO blocks VALUES ('reader','blocked'),('blocker','reader');
  `);
  reply("hidden", id(2), "blocked");
  reply("visible", id(34), "author");
  const open = ordinary + "&status=unanswered";
  expect(ids(await read(ordinary))).toEqual(descending(39, 15));
  expect(ids(await read(pages(ordinary, 2)))).toEqual(descending(24, 15));
  expect(ids(await read(pages(open, 2)))).toEqual(descending(23, 15));
  // No cached page membership: preference change is visible to this same session.
  // The unsubscription must not erase the separate technology mute.
  await interests("reader", ["life"]);
  const second = await read(pages(open, 2));
  expect(ids(second)).toEqual([
    ...descending(4, 5),
    ...descending(39, 5),
    ...descending(33, 5),
  ]);
  expect(second.posts[2]).toMatchObject({ id: id(2), replies: 0 });
  expect(second.next).toBe(true);
  const last = await read(pages(open, 3));
  expect(ids(last)).toEqual(descending(28, 9));
  expect(last.next).toBe(false);
});
