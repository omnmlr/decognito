import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { emojis, type ReplyInteractions } from "../src/model.ts";
import { row, rows, transaction } from "./db.ts";
import {
  isModerationRestricted,
  postNotModerated,
} from "./moderation-policy.ts";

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
      reason:
        | "invalid-input"
        | "sign-in"
        | "unavailable"
        | "self-vote"
        | "restricted";
    };

// The selector is internal, never client-provided. ?1 is the parent and ?3 the verified viewer.
const visibleTarget = (target: "one" | "page") => `
  FROM replies r
  JOIN posts p ON p.id = r.post
  JOIN identities post_author ON post_author.id = p.author
  JOIN identities reply_author ON reply_author.id = r.author
  WHERE p.id = ?1 AND ${target === "one" ? "r.id = ?2" : "r.id IN (SELECT value FROM json_each(?2))"}
    AND r.deleted_at IS NULL AND ${postNotModerated}
    AND post_author.deleted_at IS NULL AND reply_author.deleted_at IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM blocks
      WHERE (owner = ?3 AND target IN (p.author, r.author))
         OR (target = ?3 AND owner IN (p.author, r.author))
    )
`;

// Reports use the same live parent, writer and two-way block boundary as other
// reply interactions. No underlying author or moderator-only fields are returned.
export function canReportReply(
  db: DatabaseSync,
  target: ReplyTarget,
  viewer: string,
) {
  return Boolean(
    row(
      db,
      `SELECT 1 ${visibleTarget("one")} AND r.author <> ?3`,
      target.post,
      target.reply,
      viewer,
    ),
  );
}

export function readReplyInteractions(
  db: DatabaseSync,
  target: ReplyTarget,
  viewer: string | null,
): ReplyInteractions | undefined {
  return readReplyInteractionPage(db, target.post, [target.reply], viewer).get(
    target.reply,
  );
}

// The caller supplies the actual response page (never its 51st lookahead row).
// Recheck visibility and read public counts + viewer-only flags in one statement.
// The map is internal: callers preserve the reply order and never project identities.
export function readReplyInteractionPage(
  db: DatabaseSync,
  post: string,
  replyIds: readonly string[],
  viewer: string | null,
): Map<string, ReplyInteractions> {
  if (replyIds.length > 50)
    throw new RangeError("A reply page contains at most 50 items.");
  const result = new Map<string, ReplyInteractions>();
  if (!replyIds.length) return result;
  const list = rows<{
    id: string;
    score: number;
    vote: ReplyVote;
    emoji: ReplyEmoji | null;
    count: number | null;
    active: number | null;
  }>(
    db,
    `WITH visible_replies AS (SELECT r.id ${visibleTarget("page")}),
      totals AS (
        SELECT a.id, SUM(v.value) AS score,
          MAX(CASE WHEN v.identity_id = ?3 THEN v.value END) AS vote
        FROM visible_replies a CROSS JOIN reply_votes v ON v.reply = a.id
        GROUP BY a.id
      ),
      reactions AS (
        SELECT a.id, e.emoji, COUNT(*) AS count, MAX(e.identity_id = ?3) AS active
        FROM visible_replies a CROSS JOIN reply_reactions e ON e.reply = a.id
        GROUP BY a.id, e.emoji
      )
      SELECT a.id, COALESCE(t.score, 0) AS score, COALESCE(t.vote, 0) AS vote,
        e.emoji, e.count, e.active FROM visible_replies a
      LEFT JOIN totals t ON t.id = a.id LEFT JOIN reactions e ON e.id = a.id
      ORDER BY a.id, e.emoji`,
    post,
    JSON.stringify(replyIds),
    viewer,
  );
  for (const { id, score, vote, emoji, count, active } of list) {
    let summary = result.get(id);
    if (!summary) {
      summary = { score, vote, reactions: [] };
      result.set(id, summary);
    }
    if (emoji !== null && count !== null)
      summary.reactions.push({ emoji, count, active: Boolean(active) });
  }
  return result;
}

// Route adapters pass a fresh cookie-session lookup, not an identity from the body.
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
    if (isModerationRestricted(db, viewer))
      return { ok: false, reason: "restricted" };
    const match = row<{ author: string }>(
      db,
      `SELECT r.author ${visibleTarget("one")}`,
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
