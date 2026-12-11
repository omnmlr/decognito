-- Proposal only: not part of the active migration chain. Tests apply this explicitly.
CREATE TABLE reply_votes (
  identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  reply TEXT NOT NULL REFERENCES replies(id) ON DELETE CASCADE,
  value INTEGER NOT NULL CHECK (value IN (-1, 1)),
  PRIMARY KEY (identity_id, reply)
) STRICT;
CREATE INDEX reply_votes_by_reply ON reply_votes(reply);

CREATE TABLE reply_reactions (
  identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  reply TEXT NOT NULL REFERENCES replies(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL CHECK (emoji IN ('👍','❤️','😂','🤔','🎉','👀')),
  PRIMARY KEY (identity_id, reply, emoji)
) STRICT;
CREATE INDEX reply_reactions_by_reply ON reply_reactions(reply, emoji);

-- Replies can retain blank placeholders, not their interaction records.
CREATE TRIGGER clear_tombstoned_reply_interactions AFTER UPDATE OF deleted_at ON replies
WHEN old.deleted_at IS NULL AND new.deleted_at IS NOT NULL BEGIN
  DELETE FROM reply_votes WHERE reply = new.id;
  DELETE FROM reply_reactions WHERE reply = new.id;
END;

-- Retired identities retain their permanent names and internal IDs, not their interactions.
CREATE TRIGGER clear_retired_reply_interactions AFTER UPDATE OF deleted_at ON identities
WHEN old.deleted_at IS NULL AND new.deleted_at IS NOT NULL BEGIN
  DELETE FROM reply_votes WHERE identity_id = new.id;
  DELETE FROM reply_reactions WHERE identity_id = new.id;
END;
