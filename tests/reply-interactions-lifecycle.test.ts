import { randomUUID } from "node:crypto";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createApp } from "../server/app.ts";
import { hashPassword, sessions } from "../server/auth.ts";
import { openDatabase, transaction } from "../server/db.ts";
import {
  readReplyInteractionPage,
  setReplyReaction,
  setReplyVote,
} from "../server/reply-interactions.ts";
import { createPost } from "../server/social.ts";
import type { Reply } from "../src/model.ts";

// Synthetic identities use real cookie sessions and the normal numbered schema.
const origin = "https://localhost";
const now = Date.UTC(2026, 10, 9, 12);
const secret = randomUUID();
let digest: string;
let db: ReturnType<typeof openDatabase>;
let app: ReturnType<typeof createApp>;
let post: string;
let lead: string;
let peer: string;
let reader: string;
let other: string;

beforeAll(async () => {
  digest = await hashPassword(secret);
});
beforeEach(() => {
  db = openDatabase(":memory:");
  app = createApp(db, origin, () => now);
  const ids = db.prepare(
    "INSERT INTO identities (id, username, password, created_at) VALUES (?, ?, ?, ?)",
  );
  function add(name: string) {
    const id = randomUUID();
    ids.run(id, name, digest, now);
    return id;
  }
  lead = add("stoneleaf");
  peer = add("quietpine");
  reader = add("lakeblue");
  other = add("warmamber");
  post = createPost(
    db,
    lead,
    {
      title: "Study notes",
      body: "A question",
      context: "",
      type: "Question",
      channels: ["life"],
    },
    now,
  );
});
afterEach(() => db.close());

function call(path: string, method = "GET", actor?: string, input?: unknown) {
  const headers = new Headers({ Origin: origin });
  if (actor)
    headers.set(
      "Cookie",
      "__Host-decognito=" + sessions(db, true, () => now).create(actor),
    );
  if (input !== undefined) headers.set("Content-Type", "application/json");
  return app.request(origin + "/api/v1" + path, {
    method,
    headers,
    ...(input === undefined ? {} : { body: JSON.stringify(input) }),
  });
}
async function reply(actor: string) {
  const res = await call("/posts/" + post + "/replies", "POST", actor, {
    body: "A synthetic reply.",
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}
function interact(actor: string, id: string, vote: -1 | 1) {
  const target = { post, reply: id };
  expect(setReplyVote(db, target, () => actor, { value: vote })).toEqual({
    ok: true,
  });
  expect(
    setReplyReaction(db, target, () => actor, { emoji: "👍", active: true }),
  ).toEqual({ ok: true });
}

it("reads the real 50-reply page in a single bounded lookup, not its lookahead or another page", async () => {
  const first = await reply(peer);
  const stmt = db.prepare(
    "INSERT INTO replies (id, post, author, body, created_at) VALUES (?, ?, ?, 'More notes', ?)",
  );
  transaction(db, () => {
    for (let i = 1; i <= 50; i++) stmt.run(randomUUID(), post, peer, now + i);
  });
  interact(reader, first, -1);
  interact(other, first, 1);
  const path = "/posts/" + post + "/replies";
  const response = await call(path);
  expect(response.status).toBe(200);
  const { replies, next } = (await response.json()) as {
    replies: Reply[];
    next: boolean;
  };
  expect(replies).toHaveLength(50);
  expect(next).toBe(true);
  const ids = replies.map((r) => r.id);
  const { replies: tail } = (await (await call(path + "?page=2")).json()) as {
    replies: Reply[];
  };
  expect(tail).toHaveLength(1);
  const statements = vi.spyOn(db, "prepare");
  try {
    const page = readReplyInteractionPage(db, post, ids, reader);
    expect(statements).toHaveBeenCalledTimes(1);
    expect(page.size).toBe(50);
    expect(page.has(tail[0]!.id)).toBe(false);
    expect(page.get(first)).toEqual({
      score: 0,
      vote: -1,
      reactions: [{ emoji: "👍", count: 2, active: true }],
    });
    expect(page.get(ids[1]!)).toEqual({ score: 0, vote: 0, reactions: [] });
    expect(
      readReplyInteractionPage(db, post, [first, first], null).get(first),
    ).toEqual({
      score: 0,
      vote: 0,
      reactions: [{ emoji: "👍", count: 2, active: false }],
    });
    statements.mockClear();
    expect(readReplyInteractionPage(db, post, [], reader).size).toBe(0);
    expect(() =>
      readReplyInteractionPage(db, post, [...ids, tail[0]!.id], reader),
    ).toThrow(RangeError);
    expect(statements).not.toHaveBeenCalled();
  } finally {
    statements.mockRestore();
  }
});

it("omits stale or hidden reply IDs after an ordinary block, without removing other authors' summaries", async () => {
  const hidden = await reply(peer);
  const visible = await reply(other);
  interact(reader, hidden, 1);
  const res = await call("/people/quietpine/block", "PUT", reader, {
    active: true,
  });
  expect(res.status).toBe(200);
  const list = readReplyInteractionPage(db, post, [hidden, visible], reader);
  expect([...list.keys()]).toEqual([visible]);
  expect(
    readReplyInteractionPage(db, post, [hidden], null).get(hidden),
  ).toEqual({
    score: 1,
    vote: 0,
    reactions: [{ emoji: "👍", count: 1, active: false }],
  });
  expect(
    readReplyInteractionPage(db, randomUUID(), [hidden, visible], null).size,
  ).toBe(0);
});

it("honors account retirement, reply tombstoning and post deletion through the current HTTP lifecycle", async () => {
  const first = await reply(peer);
  const second = await reply(other);
  interact(reader, first, -1);
  interact(other, first, 1);
  interact(reader, second, 1);
  expect(
    (await call("/me", "DELETE", reader, { password: secret })).status,
  ).toBe(200);
  const surviving = readReplyInteractionPage(db, post, [first, second], other);
  expect(surviving.get(first)).toEqual({
    score: 1,
    vote: 1,
    reactions: [{ emoji: "👍", count: 1, active: true }],
  });
  expect(surviving.get(second)).toEqual({ score: 0, vote: 0, reactions: [] });
  expect(
    (await call("/posts/" + post + "/replies/" + first, "DELETE", peer)).status,
  ).toBe(200);
  const { replies } = (await (
    await call("/posts/" + post + "/replies")
  ).json()) as { replies: Reply[] };
  expect(replies.find((r) => r.id === first)).toMatchObject({
    author: null,
    body: "",
  });
  expect([
    ...readReplyInteractionPage(db, post, [first, second], null).keys(),
  ]).toEqual([second]);
  interact(peer, second, 1);
  expect((await call("/posts/" + post, "DELETE", lead)).status).toBe(200);
  expect(readReplyInteractionPage(db, post, [first, second], null).size).toBe(
    0,
  );
  for (const table of ["reply_votes", "reply_reactions"])
    expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({
      n: 0,
    });
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});

it("removes third-party interactions from a reply when its author retires, without touching unrelated replies", async () => {
  const removed = await reply(peer);
  const kept = await reply(other);
  interact(reader, removed, 1);
  interact(reader, kept, -1);
  expect((await call("/me", "DELETE", peer, { password: secret })).status).toBe(
    200,
  );
  const { replies } = (await (
    await call("/posts/" + post + "/replies")
  ).json()) as { replies: Reply[] };
  expect(replies.find((r) => r.id === removed)).toMatchObject({
    author: null,
    body: "",
  });
  const values = readReplyInteractionPage(db, post, [removed, kept], reader);
  expect([...values.keys()]).toEqual([kept]);
  expect(values.get(kept)).toEqual({
    score: -1,
    vote: -1,
    reactions: [{ emoji: "👍", count: 1, active: true }],
  });
  for (const table of ["reply_votes", "reply_reactions"])
    expect(db.prepare(`SELECT reply FROM ${table}`).all()).toEqual([
      { reply: kept },
    ]);
});

it.each(["post", "account"])(
  "removes a deeply nested discussion through %s deletion and preserves unrelated threads",
  async (target) => {
    const insert = db.prepare(
      "INSERT INTO replies(id, post, parent, author, body, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    );
    const last = transaction(db, () => {
      let parent: string | null = null;
      for (let i = 0; i < 1100; i++) {
        const id = randomUUID();
        insert.run(id, post, parent, peer, "Nested notes", now + i);
        parent = id;
      }
      return parent;
    });
    const requestId = randomUUID();
    const published = await call("/posts/" + post + "/replies", "POST", peer, {
      parent: last,
      body: "Deepest note",
      requestId,
    });
    expect(published.status).toBe(201);
    const { id } = (await published.json()) as { id: string };
    interact(reader, id, 1);

    const retired = target === "account";
    const kept = createPost(
      db,
      retired ? peer : lead,
      {
        title: "Other thread",
        body: "",
        context: "",
        type: "Discussion",
        channels: ["art"],
      },
      now,
    );
    const root = randomUUID();
    const child = randomUUID();
    insert.run(root, kept, null, lead, "Earlier note", now);
    insert.run(child, kept, root, peer, "Followup", now + 1);
    const result = retired
      ? await call("/me", "DELETE", lead, { password: secret })
      : await call("/posts/" + post, "DELETE", lead);
    expect(result.status).toBe(200);
    expect(db.prepare("SELECT id FROM posts").all()).toEqual([{ id: kept }]);
    expect(
      db
        .prepare("SELECT id, parent, body FROM replies ORDER BY created_at")
        .all(),
    ).toEqual([
      { id: root, parent: null, body: retired ? "" : "Earlier note" },
      { id: child, parent: root, body: "Followup" },
    ]);
    expect(
      db
        .prepare(
          "SELECT reply, fingerprint FROM reply_requests WHERE request_id = ?",
        )
        .get(requestId),
    ).toEqual({ reply: null, fingerprint: null });
    for (const table of ["reply_votes", "reply_reactions"])
      expect(db.prepare(`SELECT 1 FROM ${table}`).get()).toBeUndefined();
    db.exec(
      "INSERT INTO replies_search(replies_search, rank) VALUES ('integrity-check', 1)",
    );
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(db.isTransaction).toBe(false);
  },
);

it("keeps parent links on unauthorized or interrupted discussion deletion", async () => {
  const root = await reply(peer);
  const child = randomUUID();
  db.prepare(
    "INSERT INTO replies(id, post, parent, author, body, created_at) VALUES (?, ?, ?, ?, 'Followup', ?)",
  ).run(child, post, root, reader, now + 1);
  const parent = db.prepare("SELECT parent FROM replies WHERE id = ?");
  const path = "/posts/" + post;
  expect((await call(path, "DELETE", peer)).status).toBe(403);
  expect(parent.get(child)).toEqual({ parent: root });
  db.exec(`CREATE TEMP TRIGGER interrupt_delete BEFORE DELETE ON posts
    BEGIN SELECT RAISE(ABORT, 'synthetic interruption'); END`);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect((await call(path, "DELETE", lead)).status).toBe(500);
  } finally {
    error.mockRestore();
  }
  expect(db.isTransaction).toBe(false);
  expect(parent.get(child)).toEqual({ parent: root });
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});
