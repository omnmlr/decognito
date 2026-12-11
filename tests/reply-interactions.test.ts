import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, row, transaction } from "../server/db.ts";
import {
  readReplyInteractions,
  setReplyReaction,
  setReplyVote,
} from "../server/reply-interactions.ts";
import { emojis } from "../src/model.ts";

const proposal = readFileSync(
  new URL("../docs/engineering/reply-interactions.sql", import.meta.url),
  "utf8",
);
const target = { post: "thread", reply: "answer" };
const roles = ["host", "helper", "reader", "reader2"];
let db: ReturnType<typeof openDatabase>;

function viewer(id?: string) {
  return () => id;
}

function vote(id: string | undefined, value: unknown) {
  return setReplyVote(db, target, viewer(id), { value });
}

function react(id: string | undefined, emoji: unknown, active: unknown) {
  return setReplyReaction(db, target, viewer(id), { emoji, active });
}

function read(id: string | null = null) {
  return readReplyInteractions(db, target, id);
}

function inventory() {
  return row<{ votes: number; reactions: number }>(
    db,
    `SELECT (SELECT count(*) FROM reply_votes) AS votes,
      (SELECT count(*) FROM reply_reactions) AS reactions`,
  );
}

beforeEach(() => {
  db = openDatabase(":memory:");
  transaction(db, () => db.exec(proposal));
  for (const id of roles) {
    db.prepare(
      "INSERT INTO identities (id, username, created_at) VALUES (?, ?, 1)",
    ).run(id, id);
  }
  for (const id of [target.post, "other-thread"]) {
    db.prepare(
      `INSERT INTO posts (id, author, title, body, type, created_at)
       VALUES (?, 'host', 'A question', 'A fixture', 'Question', 1)`,
    ).run(id);
  }
  db.prepare(
    `INSERT INTO replies (id, post, author, body, created_at)
     VALUES (?, ?, 'helper', 'A synthetic answer', 2)`,
  ).run(target.reply, target.post);
});
afterEach(() => db.close());

describe("isolated reply-interaction proposal", () => {
  it("is not applied by the production database opener", () => {
    const base = openDatabase(":memory:");
    try {
      expect(row(base, "PRAGMA user_version")).toEqual(
        row(db, "PRAGMA user_version"),
      );
      expect(
        row(base, "SELECT name FROM sqlite_schema WHERE name = 'reply_votes'"),
      ).toBeUndefined();
    } finally {
      base.close();
    }
  });

  it("sets, replaces and removes one private vote for each viewer", () => {
    expect(read()).toEqual({ score: 0, vote: 0, reactions: [] });
    expect(vote("reader", 1)).toEqual({ ok: true });
    expect(vote("reader", 1)).toEqual({ ok: true });
    expect(vote("reader2", -1)).toEqual({ ok: true });
    expect(read()).toEqual({ score: 0, vote: 0, reactions: [] });
    expect(read("reader")).toEqual({ score: 0, vote: 1, reactions: [] });
    expect(read("reader2")).toEqual({ score: 0, vote: -1, reactions: [] });
    expect(vote("reader2", 1)).toEqual({ ok: true });
    expect(read()?.score).toBe(2);
    expect(vote("reader", 0)).toEqual({ ok: true });
    expect(vote("reader", 0)).toEqual({ ok: true });
    expect(read("reader")).toEqual({ score: 1, vote: 0, reactions: [] });
    expect(inventory()).toEqual({ votes: 1, reactions: 0 });
  });

  it("sets and removes allowlisted reactions idempotently; only the viewer sees their own flag", () => {
    for (const emoji of emojis) {
      expect(react("reader", emoji, true)).toEqual({ ok: true });
    }
    expect(react("reader", "👍", true)).toEqual({ ok: true });
    expect(react("helper", "👍", true)).toEqual({ ok: true });
    expect(inventory()?.reactions).toBe(emojis.length + 1);
    expect(read()?.reactions).toHaveLength(emojis.length);
    expect(read()?.reactions).toContainEqual({
      emoji: "👍",
      count: 2,
      active: false,
    });
    expect(read("helper")?.reactions).toContainEqual({
      emoji: "👍",
      count: 2,
      active: true,
    });
    expect(read("reader2")?.reactions).toEqual(read()?.reactions);
    expect(react("reader", "👍", false)).toEqual({ ok: true });
    expect(react("reader", "👍", false)).toEqual({ ok: true });
    expect(read("reader")?.reactions).toContainEqual({
      emoji: "👍",
      count: 1,
      active: false,
    });
    expect(react("helper", "👍", false)).toEqual({ ok: true });
    expect(read()?.reactions).not.toContainEqual(
      expect.objectContaining({ emoji: "👍" }),
    );
  });

  it("requires an active identity on every mutation and rejects invalid mutations", () => {
    expect(vote(undefined, 1)).toEqual({ ok: false, reason: "sign-in" });
    expect(react("unknown", "👍", true)).toEqual({
      ok: false,
      reason: "sign-in",
    });
    db.prepare(
      "UPDATE identities SET deleted_at = 3 WHERE id = 'reader2'",
    ).run();
    expect(vote("reader2", 1)).toEqual({ ok: false, reason: "sign-in" });
    expect(vote("helper", 1)).toEqual({ ok: false, reason: "self-vote" });
    for (const invalid of [2, null, undefined, "1", true, 0.5])
      expect(vote("reader", invalid)).toEqual({
        ok: false,
        reason: "invalid-input",
      });
    for (const [emoji, active] of [
      ["💥", true],
      ["❤️", 1],
      ["❤", true],
      ["👀", "true"],
    ])
      expect(react("reader", emoji, active)).toEqual({
        ok: false,
        reason: "invalid-input",
      });
    expect(inventory()).toEqual({ votes: 0, reactions: 0 });
  });

  it.each([
    ["reader", "host"],
    ["host", "reader"],
    ["reader", "helper"],
    ["helper", "reader"],
  ])(
    "honors the block from %s to %s on the parent discussion or reply",
    (owner, blocked) => {
      db.prepare("INSERT INTO blocks (owner, target) VALUES (?, ?)").run(
        owner,
        blocked,
      );
      expect(read("reader")).toBeUndefined();
      expect(read()).toEqual({ score: 0, vote: 0, reactions: [] });
      expect(vote("reader", 1)).toEqual({ ok: false, reason: "unavailable" });
      expect(react("reader", "😂", true)).toEqual({
        ok: false,
        reason: "unavailable",
      });
      expect(inventory()).toEqual({ votes: 0, reactions: 0 });
    },
  );

  it("keeps public aggregates independent of blocks between third parties", () => {
    expect(vote("reader", 1)).toEqual({ ok: true });
    expect(react("reader", "👀", true)).toEqual({ ok: true });
    db.prepare(
      "INSERT INTO blocks (owner, target) VALUES ('reader', 'reader2')",
    ).run();
    const publicSummary = {
      score: 1,
      vote: 0,
      reactions: [{ emoji: "👀", count: 1, active: false }],
    };
    expect(read()).toEqual(publicSummary);
    expect(read("reader2")).toEqual(publicSummary);
  });

  it.each([["host"], ["helper"]])(
    "does not expose live content attributed to retired %s",
    (id) => {
      db.prepare("UPDATE identities SET deleted_at = 3 WHERE id = ?").run(id);
      expect(read()).toBeUndefined();
      expect(vote("reader", 1)).toEqual({ ok: false, reason: "unavailable" });
      expect(react("reader", "😂", true)).toEqual({
        ok: false,
        reason: "unavailable",
      });
    },
  );

  it("requires reply and discussion IDs to match", () => {
    const other = { ...target, post: "other-thread" };
    expect(readReplyInteractions(db, other, null)).toBeUndefined();
    expect(setReplyVote(db, other, viewer("reader"), { value: 1 })).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(
      setReplyReaction(db, other, viewer("reader"), {
        emoji: "👀",
        active: true,
      }),
    ).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });

  it.each([
    "UPDATE replies SET body = '', deleted_at = 3 WHERE id = ?",
    "DELETE FROM posts WHERE id = (SELECT post FROM replies WHERE id = ?)",
  ])(
    "removes interactions and rejects later changes when content is deleted: %s",
    (remove) => {
      expect(vote("reader", 1)).toEqual({ ok: true });
      expect(react("reader", "😂", true)).toEqual({ ok: true });
      db.prepare(remove).run(target.reply);
      expect(inventory()).toEqual({ votes: 0, reactions: 0 });
      expect(read()).toBeUndefined();
      expect(vote("reader", 0)).toEqual({ ok: false, reason: "unavailable" });
      expect(react("reader", "😂", false)).toEqual({
        ok: false,
        reason: "unavailable",
      });
    },
  );

  it("removes only the retired identity's own interactions", () => {
    expect(vote("reader", 1)).toEqual({ ok: true });
    expect(react("reader", "👀", true)).toEqual({ ok: true });
    expect(vote("reader2", -1)).toEqual({ ok: true });
    expect(react("reader2", "👀", true)).toEqual({ ok: true });
    db.prepare(
      "UPDATE identities SET deleted_at = 4 WHERE id = 'reader'",
    ).run();
    expect(read()).toEqual({
      score: -1,
      vote: 0,
      reactions: [{ emoji: "👀", count: 1, active: false }],
    });
    expect(read("reader2")).toEqual({
      score: -1,
      vote: -1,
      reactions: [{ emoji: "👀", count: 1, active: true }],
    });
  });

  it("enforces keys, relationships and the allowlists directly in SQLite", () => {
    const writeVote = db.prepare("INSERT INTO reply_votes VALUES (?, ?, ?)");
    const writeReaction = db.prepare(
      "INSERT INTO reply_reactions VALUES (?, ?, ?)",
    );
    for (const statement of [writeVote, writeReaction]) {
      const value = statement === writeVote ? 1 : "👍";
      expect(() => statement.run("missing", target.reply, value)).toThrow(
        /FOREIGN KEY/,
      );
      expect(() => statement.run("reader", "missing", value)).toThrow(
        /FOREIGN KEY/,
      );
      statement.run("reader", target.reply, value);
      expect(() => statement.run("reader", target.reply, value)).toThrow(
        /UNIQUE/,
      );
    }
    expect(() => writeVote.run("reader2", target.reply, 0)).toThrow(/CHECK/);
    expect(() => writeReaction.run("reader2", target.reply, "💥")).toThrow(
      /CHECK/,
    );
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });
});
