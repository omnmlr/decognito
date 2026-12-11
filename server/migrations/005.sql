-- The existing author foreign keys remain the private, accountable writers. There
-- is no shared identity row. Every old post and reply remains named.
ALTER TABLE posts ADD COLUMN anonymous INTEGER NOT NULL DEFAULT 0 CHECK (anonymous IN (0, 1));
ALTER TABLE replies ADD COLUMN anonymous INTEGER NOT NULL DEFAULT 0 CHECK (anonymous IN (0, 1));

CREATE TRIGGER preserve_post_attribution BEFORE UPDATE OF author, anonymous ON posts
WHEN NEW.author <> OLD.author OR NEW.anonymous <> OLD.anonymous
BEGIN SELECT RAISE(ABORT, 'Publication attribution is fixed'); END;
CREATE TRIGGER preserve_reply_attribution BEFORE UPDATE OF author, anonymous ON replies
WHEN NEW.author <> OLD.author OR NEW.anonymous <> OLD.anonymous
BEGIN SELECT RAISE(ABORT, 'Publication attribution is fixed'); END;

-- One temporary receipt per identity and request, shared across reply modes.
CREATE TABLE reply_requests (
  author TEXT NOT NULL REFERENCES identities(id),
  request_id TEXT NOT NULL,
  reply TEXT UNIQUE REFERENCES replies(id) ON DELETE SET NULL,
  fingerprint TEXT,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (author, request_id)
) STRICT;
CREATE INDEX reply_requests_expiry ON reply_requests(expires_at);
CREATE TRIGGER clear_removed_reply_receipt AFTER UPDATE OF deleted_at ON replies
WHEN NEW.deleted_at IS NOT NULL BEGIN
  UPDATE reply_requests SET reply = NULL WHERE reply = NEW.id;
END;
CREATE TRIGGER clear_removed_reply_fingerprint AFTER UPDATE OF reply ON reply_requests
WHEN NEW.reply IS NULL BEGIN
  UPDATE reply_requests SET fingerprint = NULL WHERE author = NEW.author AND request_id = NEW.request_id;
END;
