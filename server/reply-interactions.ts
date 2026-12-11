import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { emojis } from "../src/model.ts";
import { row, rows, transaction } from "./db.ts";

const voteInput = z.object({
  value: z.union([z.literal(-1), z.literal(0), z.literal(1)]),
});
const reactionInput = z.object({ emoji: z.enum(emojis), active: z.boolean() });

type ReplyTarget = { post: string; reply: string };
type ReplyVote = z.output<typeof voteInput>["value"];
type ReplyEmoji = (typeof emojis)[number];

type WriteResult =
  | { ok: true }
  | {
      ok: false;
      reason: "invalid-input" | "sign-in" | "unavailable" | "self-vote";
    };

type ReplyInteractions = {
  score: number;
  vote: ReplyVote;
  reactions: { emoji: ReplyEmoji; count: number; active: boolean }[];
};

// Parameters are post ID, reply ID, and verified viewer ID (or NULL for public reads).
const visibleTarget = `
  FROM replies r
  JOIN posts p ON p.id = r.post
  JOIN identities post_author ON post_author.id = p.author
  JOIN identities reply_author ON reply_author.id = r.author
  WHERE p.id = ?1 AND r.id = ?2 AND r.deleted_at IS NULL
    AND post_author.deleted_at IS NULL AND reply_author.deleted_at IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM blocks
      WHERE (owner = ?3 AND target IN (p.author, r.author))
         OR (target = ?3 AND owner IN (p.author, r.author))
    )
`;

export function readReplyInteractions(
  db: DatabaseSync,
  target: ReplyTarget,
  viewer: string | null,
): ReplyInteractions | undefined {
  // Admission, public aggregates and the viewer's own flags use one read snapshot.
  const list = rows<{
    score: number;
    vote: ReplyVote;
    emoji: ReplyEmoji | null;
    count: number | null;
    active: number | null;
  }>(
    db,
    `WITH visible_reply AS (SELECT r.id ${visibleTarget}),
      totals AS (
        SELECT COALESCE(SUM(value), 0) AS score,
          COALESCE(MAX(CASE WHEN identity_id = ?3 THEN value END), 0) AS vote
        FROM reply_votes WHERE reply = (SELECT id FROM visible_reply)
      ),
      reactions AS (
        SELECT emoji, COUNT(*) AS count, MAX(identity_id = ?3) AS active
        FROM reply_reactions WHERE reply = (SELECT id FROM visible_reply)
        GROUP BY emoji
      )
      SELECT score, vote, emoji, count, active FROM visible_reply
      CROSS JOIN totals LEFT JOIN reactions ON true ORDER BY emoji`,
    target.post,
    target.reply,
    viewer,
  );
  const first = list[0];
  if (!first) return undefined;
  return {
    score: first.score,
    vote: first.vote,
    reactions: list.flatMap(({ emoji, count, active }) =>
      emoji !== null && count !== null
        ? [{ emoji, count, active: Boolean(active) }]
        : [],
    ),
  };
}

// Future route adapters pass a fresh session lookup, not an identity from the body.
// These operations own the write transaction and must not be nested in app.write().
function mutate(
  db: DatabaseSync,
  target: ReplyTarget,
  readViewer: () => string | undefined,
  apply: (viewer: string, author: string) => WriteResult,
): WriteResult {
  return transaction(db, () => {
    const viewer = readViewer();
    if (
      !viewer ||
      !row(
        db,
        "SELECT 1 FROM identities WHERE id = ? AND deleted_at IS NULL",
        viewer,
      )
    )
      return { ok: false, reason: "sign-in" };
    const match = row<{ author: string }>(
      db,
      `SELECT r.author ${visibleTarget}`,
      target.post,
      target.reply,
      viewer,
    );
    if (!match) return { ok: false, reason: "unavailable" };
    return apply(viewer, match.author);
  });
}

export function setReplyVote(
  db: DatabaseSync,
  target: ReplyTarget,
  readViewer: () => string | undefined,
  input: unknown,
): WriteResult {
  const result = voteInput.safeParse(input);
  if (!result.success) return { ok: false, reason: "invalid-input" };
  const { value } = result.data;
  return mutate(db, target, readViewer, (viewer, author) => {
    if (viewer === author) return { ok: false, reason: "self-vote" };
    if (value === 0) {
      db.prepare(
        "DELETE FROM reply_votes WHERE identity_id = ? AND reply = ?",
      ).run(viewer, target.reply);
    } else {
      db.prepare(
        `INSERT INTO reply_votes (identity_id, reply, value) VALUES (?, ?, ?)
         ON CONFLICT (identity_id, reply) DO UPDATE SET value = excluded.value
         WHERE value <> excluded.value`,
      ).run(viewer, target.reply, value);
    }
    return { ok: true };
  });
}

export function setReplyReaction(
  db: DatabaseSync,
  target: ReplyTarget,
  readViewer: () => string | undefined,
  input: unknown,
): WriteResult {
  const result = reactionInput.safeParse(input);
  if (!result.success) return { ok: false, reason: "invalid-input" };
  const { emoji, active } = result.data;
  return mutate(db, target, readViewer, (viewer) => {
    if (active) {
      db.prepare(
        `INSERT INTO reply_reactions (identity_id, reply, emoji) VALUES (?, ?, ?)
         ON CONFLICT (identity_id, reply, emoji) DO NOTHING`,
      ).run(viewer, target.reply, emoji);
    } else {
      db.prepare(
        "DELETE FROM reply_reactions WHERE identity_id = ? AND reply = ? AND emoji = ?",
      ).run(viewer, target.reply, emoji);
    }
    return { ok: true };
  });
}
