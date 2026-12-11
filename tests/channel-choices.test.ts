import { afterEach, beforeEach, expect, it } from "vitest";
import { createApp } from "../server/app.ts";
import { sessions } from "../server/auth.ts";
import { openDatabase } from "../server/db.ts";
import type { Channel } from "../src/model.ts";

const origin = "https://channels.test";
const now = Date.UTC(2026, 11, 11, 13);
let db: ReturnType<typeof openDatabase>,
  app: ReturnType<typeof createApp>,
  first: string,
  second: string;

beforeEach(() => {
  db = openDatabase(":memory:");
  app = createApp(db, origin, () => now);
  const insert = db.prepare(
    "INSERT INTO identities(id,username,created_at) VALUES(?,?,?)",
  );
  const session = sessions(db, true, () => now);
  for (const id of ["spruce", "cypress"])
    insert.run(id, id, now - 3 * 86400000);
  first = "__Host-decognito=" + session.create("spruce");
  second = "__Host-decognito=" + session.create("cypress");
});
afterEach(() => db.close());
function call(path: string, cookie?: string, payload?: unknown) {
  const headers = new Headers({ Origin: origin });
  if (cookie) headers.set("Cookie", cookie);
  if (payload !== undefined) headers.set("Content-Type", "application/json");
  return app.request(origin + "/api/v1" + path, {
    headers,
    method: payload === undefined ? "GET" : "PUT",
    body: payload === undefined ? null : JSON.stringify(payload),
  });
}
function stored(id: string, slug: string) {
  return db
    .prepare(
      "SELECT subscribed,pinned,muted FROM channel_settings WHERE identity_id=? AND channel=?",
    )
    .get(id, slug);
}
async function set(
  cookie: string,
  slug: string,
  values: Partial<Pick<Channel, "subscribed" | "muted" | "pinned">>,
) {
  const response = await call("/channels/" + slug, cookie, values);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
}
async function list(cookie: string) {
  return (await (await call("/channels", cookie)).json()).channels as Channel[];
}

it("stores exactly the active combination, not a viewer's history of choosing none", async () => {
  const baseline = await list(first);
  await set(first, "art", {});
  expect(stored("spruce", "art")).toBeUndefined();
  for (let mask = 7; mask >= 0; mask--) {
    const subscribed = Boolean(mask & 1),
      pinned = Boolean(mask & 2),
      muted = Boolean(mask & 4);
    await set(first, "art", { subscribed, pinned, muted });
    expect((await list(first)).find((c) => c.slug === "art")).toMatchObject({
      subscribed,
      pinned,
      muted,
    });
    expect(stored("spruce", "art")).toEqual(
      mask
        ? { subscribed: +subscribed, pinned: +pinned, muted: +muted }
        : undefined,
    );
  }
  // All-off returns to the same picker position as a never-touched channel.
  expect(await list(first)).toEqual(baseline);
  expect(stored("cypress", "art")).toBeUndefined();
});

it("changes only explicit choices and keeps existing bulk-interest behavior independent of pins/mutes", async () => {
  await set(second, "art", { subscribed: true, muted: true });
  await Promise.all([
    set(first, "art", { pinned: true }),
    set(first, "art", { muted: true }),
  ]);
  expect(stored("spruce", "art")).toEqual({
    subscribed: 0,
    pinned: 1,
    muted: 1,
  });
  for (const interests of [["art"], []]) {
    expect((await call("/me/interests", first, { interests })).status).toBe(
      200,
    );
    expect(stored("spruce", "art")).toEqual({
      subscribed: interests.length,
      pinned: 1,
      muted: 1,
    });
  }
  await set(first, "art", { pinned: false });
  expect(stored("spruce", "art")).toEqual({
    subscribed: 0,
    pinned: 0,
    muted: 1,
  });
  await set(first, "art", { muted: false });
  expect(stored("spruce", "art")).toBeUndefined();
  expect(stored("cypress", "art")).toEqual({
    subscribed: 1,
    pinned: 0,
    muted: 1,
  });
  expect(await (await call("/me/interests", second)).json()).toEqual({
    interests: ["art"],
  });
});

it("cleans only an authenticated actor's specified inactive row, not legacy rows elsewhere", async () => {
  const old = db.prepare(
    "INSERT INTO channel_settings(identity_id,channel) VALUES(?,?)",
  );
  for (const [id, slug] of [
    ["spruce", "art"],
    ["spruce", "life"],
    ["cypress", "art"],
  ] as const)
    old.run(id, slug);
  expect(
    (await call("/channels/art", undefined, { muted: false })).status,
  ).toBe(401);
  expect(
    (await call("/channels/missing", first, { pinned: false })).status,
  ).toBe(404);
  expect(stored("spruce", "art")).toBeDefined();
  await set(first, "art", { subscribed: false });
  expect(stored("spruce", "art")).toBeUndefined();
  expect(stored("spruce", "life")).toBeDefined();
  expect(stored("cypress", "art")).toBeDefined();
});
