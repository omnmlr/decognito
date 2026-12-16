import type { DatabaseSync } from "node:sqlite";
import { postNotModerated } from "./moderation-policy.ts";

// Used in the same projection for direct profile reads and people discovery.
// Only the explicit display value crosses the API boundary. Per-post scores
// remain signed; hiding this aggregate does not hide publicly visible posts.
export const profileDisplayScore = `
  CASE WHEN EXISTS (
    SELECT 1 FROM hidden_profile_scores h WHERE h.identity_id = u.id
  ) THEN NULL ELSE MAX(1, COALESCE((
    SELECT SUM(v.value) FROM posts p JOIN votes v ON v.post = p.id
    WHERE p.author = u.id AND p.anonymous = 0 AND ${postNotModerated}
  ), 0)) END
`;

export function profileScoreHidden(db: DatabaseSync, identity: string) {
  return Boolean(
    db
      .prepare("SELECT 1 FROM hidden_profile_scores WHERE identity_id = ?")
      .get(identity),
  );
}

// The route must use the authenticated session identity and a write transaction.
export function setProfileScoreHidden(
  db: DatabaseSync,
  identity: string,
  hidden: boolean,
) {
  if (hidden) {
    db.prepare(
      "INSERT INTO hidden_profile_scores(identity_id) VALUES (?) ON CONFLICT(identity_id) DO NOTHING",
    ).run(identity);
  } else {
    db.prepare("DELETE FROM hidden_profile_scores WHERE identity_id = ?").run(
      identity,
    );
  }
}
