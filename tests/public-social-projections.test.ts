import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../server/app.ts";
import { sessions } from "../server/auth.ts";
import { openDatabase } from "../server/db.ts";
import { createPost } from "../server/social.ts";

// Model a future internal-only column without adding it to the actual schema.
// The public wire object is an allowlist, not a copy of the query result.
vi.mock("../server/db.ts", async (original) => {
  const db = await original<typeof import("../server/db.ts")>();
  const tag = (record: unknown) =>
    record && typeof record === "object"
      ? { ...record, fixtureOnlyColumn: "not part of the public contract" }
      : record;
  return {
    ...db,
    row: (...args: Parameters<typeof db.row>) => tag(db.row(...args)),
    rows: (...args: Parameters<typeof db.rows>) => db.rows(...args).map(tag),
  };
});

const origin = "https://decognito.test";
const now = Date.UTC(2026, 10, 9, 12);
let db: ReturnType<typeof openDatabase>;
let app: ReturnType<typeof createApp>;
let id: string;
let readerCookie: string;

beforeEach(() => {
  db = openDatabase(":memory:");
  app = createApp(db, origin, () => now);
  const add = db.prepare(
    "INSERT INTO identities(id, username, bio, created_at) VALUES (?, ?, ?, ?)",
  );
  add.run("author-id", "riverlight", "Field notes", now);
  add.run("reader-id", "paperbird", "", now);
  add.run("third-id", "pinehill", "", now);
  id = createPost(
    db,
    "author-id",
    {
      title: "Tea or coffee?",
      body: "Pick one.",
      context: "",
      type: "Poll",
      channels: ["life"],
      options: ["Tea", "Coffee"],
    },
    now,
  );
  db.prepare("INSERT INTO votes VALUES (?, ?, ?)").run("reader-id", id, 1);
  db.prepare("INSERT INTO votes VALUES (?, ?, ?)").run("third-id", id, -1);
  db.prepare("INSERT INTO reactions VALUES (?, ?, ?)").run(
    "reader-id",
    id,
    "🎉",
  );
  db.prepare("INSERT INTO post_settings VALUES (?, ?, 1, 0)").run(
    "reader-id",
    id,
  );
  db.prepare("INSERT INTO poll_votes VALUES (?, ?, 0)").run("reader-id", id);
  db.prepare("INSERT INTO friends VALUES (?, ?)").run("reader-id", "author-id");
  readerCookie =
    "__Host-decognito=" + sessions(db, true, () => now).create("reader-id");
});
afterEach(() => db.close());

async function get(path: string, signedIn: boolean) {
  const response = await app.request(origin + "/api/v1" + path, {
    headers: signedIn ? { Cookie: readerCookie } : {},
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  return response.json();
}

describe.each([false, true])(
  "public projections (signed in: %s)",
  (signedIn) => {
    it("only exposes public reply fields for live children and deleted parents", async () => {
      const parent = randomUUID();
      const child = randomUUID();
      const reply = db.prepare(
        "INSERT INTO replies(id, post, parent, author, body, created_at, edited_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      );
      reply.run(parent, id, null, "author-id", "", now - 4, now - 3, now - 1);
      reply.run(
        child,
        id,
        parent,
        "reader-id",
        "Still here.",
        now - 2,
        null,
        null,
      );

      expect(await get(`/posts/${id}/replies`, signedIn)).toEqual({
        replies: [
          {
            id: parent,
            parent: null,
            author: null,
            authorKind: "deleted",
            canManage: false,
            body: "",
            createdAt: now - 4,
            editedAt: now - 3,
          },
          {
            id: child,
            parent,
            author: "paperbird",
            authorKind: "named",
            canManage: signedIn,
            interactions: { score: 0, vote: 0, reactions: [] },
            body: "Still here.",
            createdAt: now - 2,
            editedAt: null,
          },
        ],
        next: false,
      });
    });

    it("uses the same explicit post fields in detail and feed responses", async () => {
      const expected = {
        id,
        author: "riverlight",
        authorKind: "named",
        canManage: false,
        title: "Tea or coffee?",
        body: "Pick one.",
        context: "",
        type: "Poll",
        createdAt: now,
        editedAt: null,
        closesAt: null,
        score: 0,
        replies: 0,
        vote: signedIn ? 1 : 0,
        solved: false,
        saved: signedIn,
        muted: false,
        channels: ["life"],
        reactions: [{ emoji: "🎉", count: 1, active: signedIn }],
        poll: [
          { position: 0, label: "Tea", votes: 1, active: signedIn },
          { position: 1, label: "Coffee", votes: 0, active: false },
        ],
      };
      expect(await get("/posts/" + id, signedIn)).toEqual({ post: expected });
      expect(await get("/posts?view=latest", signedIn)).toEqual({
        posts: [expected],
        next: false,
      });
    });

    it("exposes the same profile in detail and discovery, not internal row fields", async () => {
      const expected = {
        username: "riverlight",
        bio: "Field notes",
        friends: 1,
        posts: 1,
        upvotes: 1,
        joined: Date.UTC(2026, 10, 1),
        added: signedIn,
        mutual: false,
        blocked: false,
        channels: ["life"],
      };
      expect(await get("/people/riverlight", signedIn)).toEqual({
        person: expected,
      });
      expect(await get("/people?q=river", signedIn)).toEqual({
        people: [expected],
      });
    });
  },
);
