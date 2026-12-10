CREATE TABLE post_requests (
  author TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  post TEXT UNIQUE REFERENCES posts(id) ON DELETE SET NULL,
  fingerprint TEXT,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (author, request_id)
) STRICT;
CREATE INDEX post_request_expiry ON post_requests(expires_at);
CREATE TRIGGER clear_deleted_post_fingerprint AFTER UPDATE OF post ON post_requests
WHEN new.post IS NULL BEGIN
  UPDATE post_requests SET fingerprint = NULL WHERE author = new.author AND request_id = new.request_id;
END;
