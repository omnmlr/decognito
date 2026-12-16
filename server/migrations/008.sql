CREATE TABLE moderation_cases (
  id TEXT PRIMARY KEY,
  reporter TEXT NOT NULL,
  post TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'dismissed', 'removed')),
  UNIQUE (reporter, post),
  FOREIGN KEY (reporter, post) REFERENCES reports(reporter, post) ON DELETE CASCADE
) STRICT;
INSERT INTO moderation_cases(id, reporter, post)
  SELECT lower(hex(randomblob(16))), reporter, post FROM reports;
CREATE TRIGGER report_case_created AFTER INSERT ON reports BEGIN
  INSERT INTO moderation_cases(id, reporter, post)
    VALUES (lower(hex(randomblob(16))), new.reporter, new.post);
END;
CREATE INDEX reports_moderation_order ON reports(created_at DESC);

-- Do not make removal depend on continued existence of the report or its author.
CREATE TABLE moderation_hidden_posts (
  post TEXT PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
  source_case TEXT NOT NULL UNIQUE
) STRICT;

-- Audit events deliberately omit reporter/author IDs, unpublished content and submitted report text.
CREATE TABLE moderation_restricted_identities (
  identity_id TEXT PRIMARY KEY REFERENCES identities(id) ON DELETE CASCADE,
  restricted_at INTEGER NOT NULL
) STRICT;

CREATE TABLE moderation_audit (
  id INTEGER PRIMARY KEY,
  action TEXT NOT NULL CHECK (action IN ('dismiss', 'remove', 'reopen', 'restore-post', 'restrict-account', 'reinstate-account', 'pause-registration', 'resume-registration')),
  case_id TEXT,
  post TEXT,
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
  created_at INTEGER NOT NULL
) STRICT;
