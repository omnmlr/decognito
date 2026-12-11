import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp } from "../server/app.ts";
import { sessions } from "../server/auth.ts";
import { openDatabase } from "../server/db.ts";

const origin = "https://interests.test";
const now = Date.UTC(2026, 11, 11, 12);
let db: ReturnType<typeof openDatabase>;
let app: ReturnType<typeof createApp>;
let owner: string;
let other: string;

beforeEach(() => {
  db = openDatabase(":memory:");
  app = createApp(db, origin, () => now);
  const insert = db.prepare(
    "INSERT INTO identities(id, username, created_at) VALUES (?, ?, ?)",
  );
  for (const id of ["fern", "pod"]) insert.run(id, id, now);
  const session = sessions(db, true, () => now);
  owner = "__Host-decognito=" + session.create("fern");
  other = "__Host-decognito=" + session.create("pod");
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

function send(path: string, cookie?: string, payload?: unknown) {
  const headers = new Headers({ Origin: origin });
  if (cookie) headers.set("Cookie", cookie);
  if (payload !== undefined) headers.set("Content-Type", "application/json");
  return app.request(origin + "/api/v1" + path, {
    method: payload === undefined ? "GET" : "PUT",
    headers,
    body: payload === undefined ? null : JSON.stringify(payload),
  });
}

const own = "/me/interests";
async function saved(cookie: string) {
  const response = await send(own, cookie);
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  return (await response.json()).interests;
}
function stored(id: string, slug: string) {
  return db
    .prepare(
      "SELECT subscribed, pinned, muted FROM channel_settings WHERE identity_id = ? AND channel = ?",
    )
    .get(id, slug);
}

it("replaces only subscriptions, preserves pins and mutes, and agrees with the individual channel API", async () => {
  expect(await saved(owner)).toEqual([]);
  expect(
    (await send("/channels/art", owner, { subscribed: true, pinned: true }))
      .status,
  ).toBe(200);
  expect((await send("/channels/music", owner, { muted: true })).status).toBe(
    200,
  );
  expect(
    (await send("/channels/science", owner, { subscribed: true })).status,
  ).toBe(200);
  expect((await send(own, other, { interests: ["art", "life"] })).status).toBe(
    200,
  );
  const beforeProfile = await (await send("/people/fern", other)).json();

  for (const interests of [
    ["music", "life"],
    ["life", "music"],
  ]) {
    const response = await send(own, owner, { interests });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ interests: ["life", "music"] });
    expect(await saved(owner)).toEqual(["life", "music"]);
  }
  expect(stored("fern", "art")).toEqual({ subscribed: 0, pinned: 1, muted: 0 });
  expect(stored("fern", "music")).toEqual({
    subscribed: 1,
    pinned: 0,
    muted: 1,
  });
  expect(stored("fern", "science")).toBeUndefined();
  expect(await (await send(own, owner, { interests: [] })).json()).toEqual({
    interests: [],
  });
  expect(stored("fern", "life")).toBeUndefined();
  expect(stored("fern", "music")).toEqual({
    subscribed: 0,
    pinned: 0,
    muted: 1,
  });
  expect(await saved(other)).toEqual(["art", "life"]);
  expect(await (await send("/people/fern", other)).json()).toEqual(
    beforeProfile,
  );
  expect(
    (await send("/channels/life", owner, { subscribed: true })).status,
  ).toBe(200);
  expect(await saved(owner)).toEqual(["life"]);
});

it("accepts every current curated channel together and rejects malformed or unknown sets without partial writes", async () => {
  const { channels } = await (await send("/channels", owner)).json();
  const all = channels.map((c: { slug: string }) => c.slug).sort();
  expect(all).toHaveLength(24);
  expect((await send(own, owner, { interests: all })).status).toBe(200);
  expect(await saved(owner)).toEqual(all);
  for (const [status, body] of [
    [400, {}],
    [400, { interests: ["life", "life"] }],
    [400, { interests: ["Life"] }],
    [400, { interests: [...all, "sample"] }],
    [400, { interests: ["life"], username: "pod" }],
    [422, { interests: ["life", "not-a-channel"] }],
  ] as const) {
    expect((await send(own, owner, body)).status).toBe(status);
    expect(await saved(owner)).toEqual(all);
  }
});

it("rolls back the whole replacement after a storage failure partway through", async () => {
  expect((await send(own, owner, { interests: ["art"] })).status).toBe(200);
  db.exec(`CREATE TEMP TRIGGER fail_sample BEFORE INSERT ON channel_settings
    WHEN NEW.channel = 'life' BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END`);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(
    (await send(own, owner, { interests: ["music", "life"] })).status,
  ).toBe(500);
  expect(log).toHaveBeenCalled();
  expect(await saved(owner)).toEqual(["art"]);
  expect(stored("fern", "music")).toBeUndefined();
});

it("refuses guests and expired sessions, and rechecks authorization when a pending selection commits", async () => {
  expect((await send(own)).status).toBe(401);
  expect((await send(own, undefined, { interests: ["art"] })).status).toBe(401);
  const payload = JSON.stringify({ interests: ["life"] });
  const request = new Request(origin + "/api/v1" + own, {
    method: "PUT",
    headers: {
      Origin: origin,
      Cookie: owner,
      "Content-Type": "application/json",
      "Content-Length": String(Buffer.byteLength(payload)),
    },
    body: payload,
  });
  const text = request.text.bind(request);
  vi.spyOn(request, "text").mockImplementationOnce(async () => {
    const value = await text();
    db.prepare("DELETE FROM sessions WHERE identity_id = ?").run("fern");
    return value;
  });
  expect((await app.fetch(request)).status).toBe(401);
  expect(stored("fern", "life")).toBeUndefined();
  expect((await send(own, owner)).status).toBe(401);
  db.prepare("UPDATE sessions SET expires_at = ? WHERE identity_id = ?").run(
    now,
    "pod",
  );
  expect((await send(own, other)).status).toBe(401);
  expect((await send(own, other, { interests: ["life"] })).status).toBe(401);
});

it("concurrent complete selections from two sessions never produce a mixed set", async () => {
  const second =
    "__Host-decognito=" + sessions(db, true, () => now).create("fern");
  const left = ["art", "life"];
  const right = ["music", "science"];
  const [a, b] = await Promise.all([
    send(own, owner, { interests: left }),
    send(own, second, { interests: right }),
  ]);
  expect([a.status, b.status]).toEqual([200, 200]);
  expect(await a.json()).toEqual({ interests: left });
  expect(await b.json()).toEqual({ interests: right });
  expect([left, right]).toContainEqual(await saved(owner));
  expect(await saved(other)).toEqual([]);
});
