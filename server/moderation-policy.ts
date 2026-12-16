import type { DatabaseSync } from "node:sqlite";
import { row } from "./db.ts";

/** Internal SQL for the canonical 'p' post alias. Never interpolate an input. */
export const postNotModerated =
  "NOT EXISTS (SELECT 1 FROM moderation_hidden_posts h WHERE h.post = p.id)";

export function isModerationRegistrationPaused(db: DatabaseSync) {
  return Boolean(
    row(
      db,
      "SELECT 1 FROM metadata WHERE key = 'moderation-registration-paused'",
    ),
  );
}

export function isModerationRestricted(db: DatabaseSync, identity: string) {
  return Boolean(
    row(
      db,
      "SELECT 1 FROM moderation_restricted_identities WHERE identity_id = ?",
      identity,
    ),
  );
}
