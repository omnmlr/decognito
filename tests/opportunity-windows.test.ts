import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getRequestListener } from "@hono/node-server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp } from "../server/app.ts";
import { sessions } from "../server/auth.ts";
import { openDatabase } from "../server/db.ts";
import type { AttributedPost } from "../src/model.ts";

const origin = "https://localhost",
  legacy = "/preview/interests/opportunity",
  route = legacy + "/continue";
const flags = { opportunityFeedPreview: true, stableOpportunityPreview: true };
type Page = { posts: AttributedPost[]; cursor: string | null };
let now: number,
  db: ReturnType<typeof openDatabase>,
  app: ReturnType<typeof createApp>,
  cookies: Record<string, string>;
let ids: string[];
const owner = (i: number) =>
  i === 19 ? "incoming" : i === 20 ? "retiring" : "writer";
beforeEach(() => {
  now = Date.UTC(2026, 1, 1);
  db = openDatabase(":memory:");
  app = createApp(db, origin, () => now, undefined, flags);
  cookies = {};
  for (const who of ["reader", "writer", "friend", "incoming", "retiring"]) {
    db.prepare(
      "INSERT INTO identities(id,username,created_at) VALUES(?,?,?)",
    ).run(who, who, now - 259_200_000);
    cookies[who] =
      "__Host-decognito=" + sessions(db, true, () => now).create(who);
  }
  ids = Array.from({ length: 43 }, (_, i) =>
    seed(db, owner(i), now - i * 100, "sample-" + i, i === 19),
  );
});
afterEach(() => {
  db.close();
  vi.useRealTimers();
});

function seed(
  store: typeof db,
  who: string,
  clock: number,
  title: string,
  anonymous = false,
) {
  const id = randomUUID();
  store
    .prepare(
      "INSERT INTO posts(id,author,title,body,type,created_at,anonymous) VALUES(?,?,?,'','Discussion',?,?)",
    )
    .run(id, who, title, clock, Number(anonymous));
  store.prepare("INSERT INTO post_channels VALUES(?,'science',0)").run(id);
  return id;
}
function request(
  path = route,
  method = "POST",
  data: unknown = {},
  cookie = cookies.reader,
  target = app,
  source = origin,
) {
  return target.request(origin + "/api/v1" + path, {
    method,
    headers: {
      Origin: source,
      Cookie: cookie ?? "",
      "Content-Type": "application/json",
    },
    ...(method === "GET" ? {} : { body: JSON.stringify(data) }),
  });
}
async function page(
  data: unknown = {},
  cookie = cookies.reader,
): Promise<Page> {
  const r = await request(route, "POST", data, cookie);
  expect(r.status).toBe(200);
  expect(r.headers.get("cache-control")).toBe("no-store");
  const b = await r.json();
  expect(Object.keys(b).sort()).toEqual(["cursor", "posts"]);
  return b;
}
const idsOf = (p: Page) => p.posts.map((item) => item.id);

it("requires both local flags, exact private storage and a same-origin signed-in POST without fallback", async () => {
  const dir = mkdtempSync(join(tmpdir(), "decognito-cursor-test-"));
  const disk = openDatabase(join(dir, "fixture.db"));
  try {
    for (const instance of [
      createApp(db, origin, () => now),
      createApp(db, origin, () => now, undefined, {
        opportunityFeedPreview: true,
      }),
      createApp(db, origin, () => now, undefined, {
        stableOpportunityPreview: true,
      }),
      createApp(disk, origin, () => now, undefined, flags),
    ])
      expect(
        (await request(route, "POST", {}, cookies.reader, instance)).status,
      ).toBe(404);
    const remoteOrigin = "https://preview.invalid";
    const remote = createApp(db, remoteOrigin, () => now, undefined, flags);
    expect(
      (
        await remote.request(remoteOrigin + "/api/v1" + route, {
          method: "POST",
          headers: { Origin: remoteOrigin },
        })
      ).status,
    ).toBe(404);
    expect((await request(route, "GET")).status).toBe(404);
    expect((await request(route, "POST", {}, "")).status).toBe(401);
    expect(
      (
        await request(
          route,
          "POST",
          {},
          cookies.reader,
          app,
          "https://other.invalid",
        )
      ).status,
    ).toBe(403);
    expect((await request(route, "POST", { page: 1 })).status).toBe(400);
    expect((await request(route + "?page=1", "POST", {})).status).toBe(400);
    const pre = await request(legacy + "?page=1", "GET");
    expect(Object.keys(await pre.json()).sort()).toEqual(["next", "posts"]);
  } finally {
    disk.close();
    rmSync(dir, { recursive: true });
  }
});

it("freezes actual Interests order across new posts and votes, rehydrates current fields, and replays the same live cursor", async () => {
  const first = await page();
  const baseline = await (await request(legacy, "GET")).json();
  expect(first.posts).toEqual(baseline.posts);
  expect(first.cursor).toMatch(/^[0-9a-f]{32}$/);
  const fresh = seed(db, "writer", now + 1, "New");
  expect(
    (await request("/posts/" + ids[23] + "/vote", "PUT", { value: 1 })).status,
  ).toBe(200);
  expect(
    (
      await request(
        "/posts/" + ids[23],
        "PUT",
        { title: "Revised title", body: "current", context: "" },
        cookies.writer,
      )
    ).status,
  ).toBe(200);
  const dynamic = await (await request(legacy + "?page=1", "GET")).json();
  expect(dynamic.posts.some((p: AttributedPost) => p.id === fresh)).toBe(true);
  expect(dynamic.posts.some((p: AttributedPost) => p.id === ids[23])).toBe(
    true,
  );
  const next = await page({ cursor: first.cursor }),
    replay = await page({ cursor: first.cursor });
  expect(replay).toEqual(next);
  const last = await page({ cursor: next.cursor });
  expect(last.cursor).toBeNull();
  expect([...idsOf(first), ...idsOf(next), ...idsOf(last)]).toEqual(ids);
  expect(next.posts.find((x) => x.id === ids[23])).toMatchObject({
    title: "Revised title",
    body: "current",
    vote: 1,
    score: 1,
  });
  expect(next.posts.some((x) => "offset" in x || "segment" in x)).toBe(false);
  // No private snapshot data enters the serializable main schema or primary data rows.
  expect(
    db
      .prepare(
        "SELECT name FROM main.sqlite_schema WHERE name LIKE '%opportunity%'",
      )
      .all(),
  ).toEqual([]);
});

it("silently omits newly hidden anonymous posts, retired authors and deleted posts; it scans forward without repeating survivors", async () => {
  const first = await page();
  expect(
    (
      await request(
        "/people/reader/block",
        "PUT",
        { active: true },
        cookies.incoming,
      )
    ).status,
  ).toBe(200);
  // Fixture retirement; the signed-in HTTP lifecycle and permanent retirement are independently covered in the app suite.
  db.prepare("UPDATE identities SET deleted_at=? WHERE id='retiring'").run(now);
  expect(
    (await request("/posts/" + ids[24], "DELETE", {}, cookies.writer)).status,
  ).toBe(200);
  const next = await page({ cursor: first.cursor }),
    last = await page({ cursor: next.cursor });
  expect(next.posts).toHaveLength(15);
  expect([...idsOf(first), ...idsOf(next), ...idsOf(last)]).toEqual(
    ids.filter((_, i) => ![19, 20, 24].includes(i)),
  );
});

it("cannot carry a cursor through Feed Off/On, preference changes/reversions, identity changes, logout or session expiry", async () => {
  const c = (await page()).cursor;
  expect(
    (await request(route, "POST", { cursor: c }, cookies.friend)).status,
  ).toBe(409);
  const otherSession =
    "__Host-decognito=" + sessions(db, true, () => now).create("reader");
  expect(
    (await request(route, "POST", { cursor: c }, otherSession)).status,
  ).toBe(409);
  expect((await page({ cursor: c })).posts).toHaveLength(15);
  for (const [path, one, two] of [
    ["/me", { feedEnabled: false }, { feedEnabled: true }],
    ["/me/interests", { interests: ["science"] }, { interests: [] }],
    ["/channels/science", { muted: true }, { muted: false }],
    ["/posts/" + ids[30] + "/preferences", { muted: true }, { muted: false }],
    ["/people/incoming/block", { active: true }, { active: false }],
    ["/me/profile-privacy", { hideScore: true }, { hideScore: false }],
  ] as const) {
    const start = (await page()).cursor;
    expect((await request(path, "PUT", one, otherSession)).status).toBe(200);
    if (path === "/me")
      expect((await request(route, "POST", { cursor: start })).status).toBe(
        403,
      );
    expect((await request(path, "PUT", two, otherSession)).status).toBe(200);
    expect((await request(route, "POST", { cursor: start })).status).toBe(409);
  }
  const last = (await page()).cursor;
  expect((await request("/auth/logout", "POST", {})).status).toBe(200);
  expect((await request(route, "POST", { cursor: last })).status).toBe(401);
  expect(
    (await request(route, "POST", { cursor: last }, otherSession)).status,
  ).toBe(409);
  const next = (await page({}, otherSession)).cursor;
  now += 366 * 86_400_000;
  expect(
    (await request(route, "POST", { cursor: next }, otherSession)).status,
  ).toBe(401);
});

it("bounds concurrent windows and expires them without requiring subsequent traffic, and resets discard older cursors", async () => {
  vi.useFakeTimers({
    toFake: ["Date", "performance", "setTimeout", "clearTimeout"],
  });
  const old = (await page()).cursor,
    fresh = (await page()).cursor;
  expect((await request(route, "POST", { cursor: old })).status).toBe(409);
  expect(await page({ cursor: fresh })).toHaveProperty("posts");
  for (let i = 0; i < 7; i++) {
    const who = "extra-" + i;
    db.prepare(
      "INSERT INTO identities(id,username,created_at) VALUES(?,?,?)",
    ).run(who, who, now - 259_200_000);
    const cookie =
      "__Host-decognito=" + sessions(db, true, () => now).create(who);
    expect((await page({}, cookie)).cursor).not.toBeNull();
  }
  expect((await request(route, "POST", {}, cookies.friend)).status).toBe(429);
  expect(vi.getTimerCount()).toBe(8);
  await vi.advanceTimersByTimeAsync(60_001);
  expect(vi.getTimerCount()).toBe(0);
  expect((await request(route, "POST", { cursor: fresh })).status).toBe(409);
  expect((await page({}, cookies.friend)).cursor).not.toBeNull();
});

it("can traverse exactly 600 eligible posts through the same API on an established synthetic account, and does not replace newly ineligible members", async () => {
  const many = Array.from({ length: 610 }, (_, i) =>
    seed(db, "writer", now + 20_000 - i, "bulk " + i),
  );
  const first = await page(),
    collected = [...idsOf(first)];
  let cursor = first.cursor,
    pages = 1;
  while (cursor) {
    const more = await page({ cursor });
    collected.push(...idsOf(more));
    cursor = more.cursor;
    pages++;
  }
  expect(pages).toBe(40);
  expect(collected).toEqual(many.slice(0, 600));
  // Change a future member's age without changing the viewer; the original 601st member stays out.
  const newStart = await page();
  db.prepare("UPDATE posts SET created_at=? WHERE id=?").run(
    now - 31 * 86_400_000,
    many[17]!,
  );
  const next = await page({ cursor: newStart.cursor });
  expect(idsOf(next)).toEqual(
    many.slice(15, 31).filter((id) => id !== many[17]),
  );
});
it("checks the wall deadline even before a timer callback; a fresh instance cannot recover cursors from a SQLite image", async () => {
  vi.useFakeTimers({
    toFake: ["Date", "performance", "setTimeout", "clearTimeout"],
  });
  const c = (await page()).cursor;
  const freshDb = openDatabase(":memory:");
  try {
    freshDb.deserialize(db.serialize());
    const freshApp = createApp(freshDb, origin, () => now, undefined, flags);
    expect(
      (
        await (
          await request("/me", "GET", undefined, cookies.reader, freshApp)
        ).json()
      ).account.id,
    ).toBe("reader");
    expect(
      (await request(route, "POST", { cursor: c }, cookies.reader, freshApp))
        .status,
    ).toBe(409);
  } finally {
    freshDb.close();
  }
  vi.setSystemTime(Date.now() + 60_001);
  expect((await request(route, "POST", { cursor: c })).status).toBe(409);
});
it("handles a real loopback HTTP flow with two separately registered identities, including owner edits and privacy changes", async () => {
  const sock = createServer();
  const localDb = openDatabase(":memory:");
  try {
    await new Promise<void>((r) => sock.listen(0, "127.0.0.1", () => r()));
    const address = sock.address();
    if (!address || typeof address === "string")
      throw Error("TCP listener unavailable");
    const base = "http://127.0.0.1:" + address.port;
    const service = createApp(localDb, base, Date.now, undefined, flags);
    sock.on(
      "request",
      getRequestListener(service.fetch, { hostname: "127.0.0.1" }),
    );
    const send = (path: string, method: string, body?: unknown, cookie = "") =>
      fetch(base + "/api/v1" + path, {
        method,
        headers: {
          Origin: base,
          Cookie: cookie,
          "Content-Type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    async function reg(username: string) {
      const res = await send("/auth/register", "POST", {
        username,
        password: randomUUID().toUpperCase() + "a!7",
        policy: true,
        permanentUsername: true,
        savedPassword: true,
      });
      expect(res.status).toBe(201);
      const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
      const id = (await res.json()).account.id as string;
      expect(
        (await (await send("/me", "GET", undefined, cookie)).json()).account.id,
      ).toBe(id);
      return { id, cookie };
    }
    const viewer = await reg("riverfox"),
      writer = await reg("riverbird");
    for (let i = 0; i < 20; i++)
      seed(localDb, writer.id, Date.now() - i * 100, "Loopback " + i);
    const first = await send(route, "POST", {}, viewer.cookie);
    expect(first.status).toBe(200);
    const window = (await first.json()) as Page;
    expect(window.posts).toHaveLength(15);
    expect(
      (await send(route, "POST", { cursor: window.cursor }, writer.cookie))
        .status,
    ).toBe(409);
    const second = await send(
      route,
      "POST",
      { cursor: window.cursor },
      viewer.cookie,
    );
    expect(second.status).toBe(200);
    const tail = (await second.json()) as Page;
    expect(tail.posts).toHaveLength(5);
    expect(tail.cursor).toBeNull();
    expect(
      (
        await send(
          "/people/riverfox/block",
          "PUT",
          { active: true },
          writer.cookie,
        )
      ).status,
    ).toBe(200);
    const after = await (
      await send(route, "POST", { cursor: window.cursor }, viewer.cookie)
    ).json();
    expect(after).toEqual({ posts: [], cursor: null });
    expect(
      (await send("/me", "PUT", { feedEnabled: false }, viewer.cookie)).status,
    ).toBe(200);
    expect(
      (await send(route, "POST", { cursor: window.cursor }, viewer.cookie))
        .status,
    ).toBe(403);
  } finally {
    sock.closeAllConnections();
    if (sock.listening) await new Promise<void>((r) => sock.close(() => r()));
    localDb.close();
  }
});
