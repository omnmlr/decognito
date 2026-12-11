import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createApp } from "../server/app.ts";
import { sessions } from "../server/auth.ts";
import { openDatabase } from "../server/db.ts";

const origin = "https://preferences.test";
const now = Date.UTC(2026, 11, 11);
const postId = randomUUID();
const detail = "/posts/" + postId;
let db: ReturnType<typeof openDatabase>;
let app: ReturnType<typeof createApp>;
let first: string;
let second: string;
beforeEach(() => {
  db = openDatabase(":memory:");
  app = createApp(db, origin, () => now);
  const identities = db.prepare(
    "INSERT INTO identities (id, username, created_at) VALUES (?, ?, ?)",
  );
  for (const id of ["cloud", "maple", "birch"]) identities.run(id, id, now);
  db.prepare(
    "INSERT INTO posts (id,author,title,body,type,created_at) VALUES (?, 'cloud','A public discussion','An example.','Discussion',?)",
  ).run(postId, now);
  const session = sessions(db, true, () => now);
  first = "__Host-decognito=" + session.create("maple");
  second = "__Host-decognito=" + session.create("birch");
});
afterEach(() => db.close());

async function call(
  path: string,
  cookie?: string,
  prefs?: { saved?: boolean; muted?: boolean },
) {
  const headers = new Headers({ Origin: origin });
  if (cookie) headers.set("Cookie", cookie);
  if (prefs) headers.set("Content-Type", "application/json");
  return app.request(origin + "/api/v1" + path, {
    method: prefs ? "PUT" : "GET",
    headers,
    body: prefs ? JSON.stringify(prefs) : null,
  });
}
function stored(id: string) {
  return db
    .prepare(
      "SELECT saved,muted FROM post_settings WHERE identity_id = ? AND post = ?",
    )
    .get(id, postId);
}
async function set(
  cookie: string,
  prefs: { saved?: boolean; muted?: boolean },
) {
  const response = await call(detail + "/preferences", cookie, prefs);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
}

it("turning an unused choice off leaves no viewer-discussion association", async () => {
  for (const prefs of [
    {},
    { saved: false },
    { muted: false },
    { saved: false, muted: false },
  ]) {
    await set(first, prefs);
    expect(stored("maple")).toBeUndefined();
  }
  expect((await (await call(detail, first)).json()).post).toMatchObject({
    saved: false,
    muted: false,
  });
});

it("preserves the other flag and other viewers, then forgets the row when the final choice is cleared", async () => {
  await set(second, { saved: true });
  await Promise.all([set(first, { saved: true }), set(first, { muted: true })]);
  expect(stored("maple")).toEqual({ saved: 1, muted: 1 });
  expect(
    (await (await call("/posts?view=latest", first)).json()).posts,
  ).toHaveLength(0);
  await set(first, { saved: false });
  expect(stored("maple")).toEqual({ saved: 0, muted: 1 });
  expect(
    (await (await call("/posts?view=saved", first)).json()).posts,
  ).toHaveLength(0);
  expect((await (await call(detail, first)).json()).post).toMatchObject({
    saved: false,
    muted: true,
  });
  expect((await (await call(detail)).json()).post).toMatchObject({
    saved: false,
    muted: false,
  });
  await set(first, { muted: false });
  expect(stored("maple")).toBeUndefined();
  expect(stored("birch")).toEqual({ saved: 1, muted: 0 });
  expect(
    (await (await call("/posts?view=latest", first)).json()).posts,
  ).toHaveLength(1);
  expect(
    (await (await call("/posts?view=saved", second)).json()).posts,
  ).toHaveLength(1);
  await set(first, { saved: true, muted: true });
  await set(first, { muted: false });
  expect(stored("maple")).toEqual({ saved: 1, muted: 0 });
});

it("cleans an old inert row on the owner's next write, without sweeping other identities or accepting signed-out changes", async () => {
  const legacy = db.prepare("INSERT INTO post_settings VALUES (?, ?, 0, 0)");
  for (const id of ["maple", "birch"]) legacy.run(id, postId);
  expect(
    (await call(detail + "/preferences", undefined, { saved: false })).status,
  ).toBe(401);
  expect(stored("maple")).toEqual({ saved: 0, muted: 0 });
  await set(first, { saved: false });
  expect(stored("maple")).toBeUndefined();
  expect(stored("birch")).toEqual({ saved: 0, muted: 0 });
});
