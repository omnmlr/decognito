import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createApp } from "../server/app.ts";
import { hashPassword, sessions } from "../server/auth.ts";
import { openDatabase } from "../server/db.ts";

const origin = "https://decognito.test";
const now = Date.UTC(2026, 11, 11, 12);
let db: ReturnType<typeof openDatabase>;
let app: ReturnType<typeof createApp>;
let owner: string;
let other: string;
let named: string;

beforeEach(() => {
  db = openDatabase(":memory:");
  app = createApp(db, origin, () => now);
  const add = db.prepare(
    "INSERT INTO identities(id, username, created_at) VALUES (?, ?, ?)",
  );
  for (const id of [
    "lighthouse",
    "guestone",
    "guesttwo",
    "guestthree",
    "guestfour",
  ])
    add.run(id, id, now);
  const session = sessions(db, true, () => now);
  owner = "__Host-decognito=" + session.create("lighthouse");
  other = "__Host-decognito=" + session.create("guestone");
  const insert = db.prepare(
    "INSERT INTO posts(id, author, title, body, type, created_at, anonymous) VALUES (?, 'lighthouse', 'Topic', '', 'Discussion', ?, ?)",
  );
  named = randomUUID();
  const neutral = randomUUID();
  insert.run(named, now, 0);
  insert.run(neutral, now, 1);
  const vote = db.prepare("INSERT INTO votes VALUES (?, ?, ?)");
  for (const voter of ["guestone", "guesttwo", "guestthree"]) {
    vote.run(voter, named, 1);
    vote.run(voter, neutral, 1);
  }
  vote.run("guestfour", named, -1);
});

afterEach(() => db.close());

function call(path: string, cookie?: string, preference?: unknown) {
  const headers = new Headers({ Origin: origin });
  if (cookie) headers.set("Cookie", cookie);
  if (preference !== undefined) headers.set("Content-Type", "application/json");
  const options =
    preference === undefined
      ? { headers }
      : { headers, method: "PUT", body: JSON.stringify(preference) };
  return app.request(origin + "/api/v1" + path, options);
}

it("redacts the value across public endpoints and identities without changing post scores", async () => {
  const initial = await (await call("/people/lighthouse")).json();
  expect(initial.person.upvotes).toBe(2);
  const changed = await call("/me/profile-privacy", owner, { hideScore: true });
  expect(changed.status).toBe(200);
  expect(await changed.json()).toEqual({ hideScore: true });
  for (const cookie of [undefined, other, owner]) {
    const direct = await call("/people/lighthouse", cookie);
    expect(direct.headers.get("Cache-Control")).toBe("no-store");
    const projection = (await direct.json()).person;
    expect(projection).toEqual({ ...initial.person, upvotes: null });
  }
  for (const cookie of [undefined, other]) {
    const discovery = await call("/people?q=light", cookie);
    expect(discovery.headers.get("Cache-Control")).toBe("no-store");
    expect((await discovery.json()).people).toEqual([
      { ...initial.person, upvotes: null },
    ]);
  }
  expect((await (await call("/posts/" + named, other)).json()).post.score).toBe(
    2,
  );
  expect(await (await call("/me/profile-privacy", owner)).json()).toEqual({
    hideScore: true,
  });
  expect(await (await call("/me/profile-privacy", other)).json()).toEqual({
    hideScore: false,
  });
});

it("accepts only an authenticated current viewer's explicit privacy setting", async () => {
  expect((await call("/me/profile-privacy")).status).toBe(401);
  expect(
    (await call("/me/profile-privacy", undefined, { hideScore: true })).status,
  ).toBe(401);
  expect(
    (
      await call("/me/profile-privacy", other, {
        hideScore: true,
        username: "lighthouse",
      })
    ).status,
  ).toBe(400);
  expect(
    (await call("/me/profile-privacy", owner, { hideScore: true })).status,
  ).toBe(200);
  expect(
    (await call("/me/profile-privacy", other, { hideScore: false })).status,
  ).toBe(200);
  expect(
    (await (await call("/people/lighthouse")).json()).person.upvotes,
  ).toBeNull();
  db.prepare("DELETE FROM sessions WHERE identity_id = 'lighthouse'").run();
  expect(
    (await call("/me/profile-privacy", owner, { hideScore: false })).status,
  ).toBe(401);
  expect(
    (await (await call("/people/lighthouse")).json()).person.upvotes,
  ).toBeNull();
});

it("retiring an identity clears its visibility setting and sessions", async () => {
  const password = "Prism!trains-Ridge7-sodium";
  db.prepare("UPDATE identities SET password = ? WHERE id = 'lighthouse'").run(
    await hashPassword(password),
  );
  expect(
    (await call("/me/profile-privacy", owner, { hideScore: true })).status,
  ).toBe(200);
  const response = await app.request(origin + "/api/v1/me", {
    method: "DELETE",
    headers: {
      Origin: origin,
      Cookie: owner,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ password }),
  });
  expect(response.status).toBe(200);
  expect(
    db
      .prepare(
        "SELECT 1 FROM hidden_profile_scores WHERE identity_id = 'lighthouse'",
      )
      .get(),
  ).toBeUndefined();
  expect((await call("/people/lighthouse")).status).toBe(404);
  expect((await call("/me/profile-privacy", owner)).status).toBe(401);
  expect(
    db
      .prepare(
        "SELECT deleted_at AS deletedAt FROM identities WHERE id = 'lighthouse'",
      )
      .get()?.deletedAt,
  ).toBe(now);
});
