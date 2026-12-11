import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { HTTPException } from "hono/http-exception";

// All checks and recording belong inside the same transaction as publication.
// Each operation has one request namespace per actor, regardless of byline.
export function publicationReceipt(
  db: DatabaseSync,
  kind: "post" | "reply",
  actor: string,
  requestId: string | undefined,
  fingerprintInput: unknown,
  now: number,
) {
  const table = kind === "post" ? "post_requests" : "reply_requests";
  db.prepare(`DELETE FROM ${table} WHERE expires_at <= ?`).run(now);
  if (!requestId) return;
  const fingerprint = createHash("sha256")
    .update(JSON.stringify(fingerprintInput))
    .digest("hex");
  const prior = db
    .prepare(
      `SELECT ${kind} AS id, fingerprint FROM ${table} WHERE author = ? AND request_id = ?`,
    )
    .get(actor, requestId);
  if (prior && (!prior.id || prior.fingerprint !== fingerprint)) {
    throw new HTTPException(409, {
      message:
        "This draft was already published. Start a new draft to publish again.",
    });
  }
  return {
    id: prior?.id as string | undefined,
    record(id: string) {
      db.prepare(
        `INSERT INTO ${table}(author, request_id, ${kind}, fingerprint, expires_at) VALUES (?, ?, ?, ?, ?)`,
      ).run(actor, requestId, id, fingerprint, now + 86_400_000);
    },
  };
}
