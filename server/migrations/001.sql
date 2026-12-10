CREATE TABLE identities (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password TEXT,
  bio TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  deleted_at INTEGER,
  feed_enabled INTEGER NOT NULL DEFAULT 1 CHECK (feed_enabled IN (0, 1))
) STRICT;

CREATE TABLE sessions (
  digest TEXT PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX sessions_identity ON sessions(identity_id, created_at);
CREATE INDEX sessions_expiry ON sessions(expires_at);

CREATE TABLE channels (
  slug TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL
) STRICT;
CREATE TABLE channel_settings (
  identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  channel TEXT NOT NULL REFERENCES channels(slug),
  subscribed INTEGER NOT NULL DEFAULT 0 CHECK (subscribed IN (0, 1)),
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  muted INTEGER NOT NULL DEFAULT 0 CHECK (muted IN (0, 1)),
  PRIMARY KEY (identity_id, channel)
) STRICT;

CREATE TABLE friends (
  owner TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  target TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  PRIMARY KEY (owner, target),
  CHECK (owner <> target)
) STRICT;
CREATE INDEX friends_target ON friends(target);
CREATE TABLE blocks (
  owner TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  target TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  PRIMARY KEY (owner, target),
  CHECK (owner <> target)
) STRICT;
CREATE INDEX blocks_target ON blocks(target);

CREATE TABLE posts (
  id TEXT PRIMARY KEY,
  author TEXT NOT NULL REFERENCES identities(id),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  body TEXT NOT NULL CHECK (length(body) <= 2000),
  context TEXT NOT NULL DEFAULT '' CHECK (length(context) <= 1000),
  type TEXT NOT NULL CHECK (type IN ('Discussion','Question','Help','Opinion','Resource','Recommendation','Experience','Poll','Random')),
  created_at INTEGER NOT NULL,
  edited_at INTEGER,
  solved INTEGER NOT NULL DEFAULT 0 CHECK (solved IN (0, 1)),
  closes_at INTEGER,
  CHECK (solved = 0 OR type IN ('Question', 'Help')),
  CHECK (closes_at IS NULL OR type = 'Poll')
) STRICT;
CREATE INDEX posts_recent ON posts(created_at DESC, id DESC);
CREATE INDEX posts_author ON posts(author, created_at DESC);
CREATE TABLE post_channels (
  post TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  channel TEXT NOT NULL REFERENCES channels(slug),
  priority INTEGER NOT NULL CHECK (priority BETWEEN 0 AND 2),
  PRIMARY KEY (post, channel),
  UNIQUE (post, priority)
) STRICT;
CREATE INDEX posts_by_channel ON post_channels(channel, post);

CREATE TABLE replies (
  id TEXT PRIMARY KEY,
  post TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  parent TEXT,
  author TEXT NOT NULL REFERENCES identities(id),
  body TEXT NOT NULL CHECK (length(body) <= 2000),
  created_at INTEGER NOT NULL,
  edited_at INTEGER,
  deleted_at INTEGER,
  CHECK ((deleted_at IS NULL AND length(body) > 0) OR (deleted_at IS NOT NULL AND body = '')),
  UNIQUE (post, id),
  FOREIGN KEY (post, parent) REFERENCES replies(post, id) ON DELETE CASCADE
) STRICT;
CREATE INDEX replies_order ON replies(post, created_at, id);
CREATE INDEX replies_author ON replies(author);
CREATE TABLE votes (
  identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  post TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  value INTEGER NOT NULL CHECK (value IN (-1, 1)),
  PRIMARY KEY (identity_id, post)
) STRICT;
CREATE INDEX votes_post ON votes(post);
CREATE TABLE reactions (
  identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  post TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL CHECK (emoji IN ('👍','❤️','😂','🤔','🎉','👀')),
  PRIMARY KEY (identity_id, post, emoji)
) STRICT;
CREATE INDEX reactions_post ON reactions(post);
CREATE TABLE post_settings (
  identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  post TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  saved INTEGER NOT NULL DEFAULT 0 CHECK (saved IN (0, 1)),
  muted INTEGER NOT NULL DEFAULT 0 CHECK (muted IN (0, 1)),
  PRIMARY KEY (identity_id, post)
) STRICT;

CREATE TABLE poll_options (
  post TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 5),
  label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
  PRIMARY KEY (post, position)
) STRICT;
CREATE TABLE poll_votes (
  identity_id TEXT NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  post TEXT NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (identity_id, post),
  FOREIGN KEY (post, position) REFERENCES poll_options(post, position) ON DELETE CASCADE
) STRICT;
CREATE INDEX poll_results ON poll_votes(post, position);

CREATE TABLE reports (
  reporter TEXT NOT NULL REFERENCES identities(id),
  post TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (reporter, post)
) STRICT;
CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;

CREATE VIRTUAL TABLE posts_search USING fts5(title, body, context, content='posts', content_rowid='rowid');
INSERT INTO posts_search(posts_search, rank) VALUES ('secure-delete', 1);
CREATE TRIGGER posts_insert AFTER INSERT ON posts BEGIN
  INSERT INTO posts_search(rowid, title, body, context) VALUES (new.rowid, new.title, new.body, new.context);
END;
CREATE TRIGGER posts_delete AFTER DELETE ON posts BEGIN
  INSERT INTO posts_search(posts_search, rowid, title, body, context)
    VALUES ('delete', old.rowid, old.title, old.body, old.context);
END;
CREATE TRIGGER posts_update AFTER UPDATE OF title, body, context ON posts BEGIN
  INSERT INTO posts_search(posts_search, rowid, title, body, context)
    VALUES ('delete', old.rowid, old.title, old.body, old.context);
  INSERT INTO posts_search(rowid, title, body, context) VALUES (new.rowid, new.title, new.body, new.context);
END;

CREATE VIRTUAL TABLE replies_search USING fts5(body, content='replies', content_rowid='rowid');
INSERT INTO replies_search(replies_search, rank) VALUES ('secure-delete', 1);
CREATE TRIGGER replies_insert AFTER INSERT ON replies BEGIN
  INSERT INTO replies_search(rowid, body) VALUES (new.rowid, new.body);
END;
CREATE TRIGGER replies_delete AFTER DELETE ON replies BEGIN
  INSERT INTO replies_search(replies_search, rowid, body) VALUES ('delete', old.rowid, old.body);
END;
CREATE TRIGGER replies_update AFTER UPDATE OF body ON replies BEGIN
  INSERT INTO replies_search(replies_search, rowid, body) VALUES ('delete', old.rowid, old.body);
  INSERT INTO replies_search(rowid, body) VALUES (new.rowid, new.body);
END;

INSERT INTO channels(slug, name, description) VALUES
  ('technology', 'Technology', 'Tools, code and the things we build.'),
  ('science', 'Science', 'Questions and discoveries about how the world works.'),
  ('life', 'Life', 'The small and big things that happen along the way.'),
  ('philosophy', 'Philosophy', 'Ideas worth thinking about twice.'),
  ('music', 'Music', 'Records, live shows and everything you listen to.'),
  ('design', 'Design', 'How things look, feel and work.'),
  ('business', 'Business', 'Starting, growing and running things.'),
  ('money', 'Money', 'Personal finance and the choices behind it.'),
  ('education', 'Education', 'Learning, studying and teaching.'),
  ('career', 'Career', 'Work, skills and finding your footing.'),
  ('football', 'Football', 'The beautiful game.'),
  ('sports', 'Sports', 'Training, matches and competition.'),
  ('gaming', 'Gaming', 'Games and the people who play them.'),
  ('movies', 'Film & TV', 'What’s on screen and how it got there.'),
  ('literature', 'Literature', 'Books, stories and writing.'),
  ('art', 'Art', 'Making things and looking closely.'),
  ('relationships', 'Relationships', 'The people we share our lives with.'),
  ('health', 'Health', 'Wellbeing, habits and lived experience.'),
  ('world-affairs', 'World affairs', 'Events, policy and the world beyond your doorstep.'),
  ('culture', 'Culture', 'Traditions, trends and the way we live.'),
  ('opportunities', 'Opportunities', 'Things to learn, join or apply for.'),
  ('environment', 'Environment', 'Nature, climate and the places we live.'),
  ('food', 'Food', 'Cooking, eating and sharing a table.'),
  ('random', 'Random', 'For the things that don’t fit anywhere else.');
