CREATE TABLE moderation_subject_reports (
  id TEXT PRIMARY KEY,
  reporter TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  reply TEXT REFERENCES replies(id) ON DELETE CASCADE,
  account TEXT REFERENCES identities(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
  created_at INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'dismissed')),
  CHECK ((reply IS NULL) <> (account IS NULL)),
  CHECK (account IS NULL OR account <> reporter),
  UNIQUE (reporter, reply),
  UNIQUE (reporter, account)
) STRICT;
CREATE INDEX moderation_subject_reply ON moderation_subject_reports(reply) WHERE reply IS NOT NULL;
CREATE INDEX moderation_subject_account ON moderation_subject_reports(account) WHERE account IS NOT NULL;
CREATE INDEX moderation_subject_order ON moderation_subject_reports(created_at DESC, id DESC);

-- Reply deletion is normally semantic (tombstone), so a foreign key alone is not enough.
CREATE TRIGGER moderation_forget_deleted_reply AFTER UPDATE OF deleted_at ON replies
WHEN old.deleted_at IS NULL AND new.deleted_at IS NOT NULL BEGIN
  DELETE FROM moderation_subject_reports WHERE reply = new.id;
END;
-- Identity retirement reserves the public handle but removes live cases about/by it.
CREATE TRIGGER moderation_forget_retired_account AFTER UPDATE OF deleted_at ON identities
WHEN old.deleted_at IS NULL AND new.deleted_at IS NOT NULL BEGIN
  DELETE FROM moderation_subject_reports WHERE reporter = new.id OR account = new.id;
END;

ALTER TABLE moderation_audit ADD COLUMN subject_kind TEXT
  CHECK (subject_kind IN ('reply', 'account'));
