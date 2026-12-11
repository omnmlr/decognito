CREATE TABLE reserved_username_terms (term TEXT PRIMARY KEY) STRICT;

CREATE TRIGGER enforce_new_username BEFORE INSERT ON identities BEGIN
  SELECT RAISE(ABORT, 'invalid username') WHERE
    length(NEW.username) NOT BETWEEN 3 AND 24 OR instr(NEW.username, char(0)) > 0 OR
    NEW.username GLOB '*[^a-z0-9-]*' OR NEW.username GLOB '-*' OR NEW.username GLOB '*-' OR
    instr(NEW.username, '--') > 0;
  SELECT RAISE(ABORT, 'reserved username') WHERE
    instr(replace(NEW.username, '-', ''), 'decognito') > 0 OR EXISTS (
      WITH RECURSIVE parts(part, rest) AS (
        SELECT replace(NEW.username, '-', ''), NEW.username || '-'
        UNION ALL
        SELECT substr(rest, 1, instr(rest, '-') - 1), substr(rest, instr(rest, '-') + 1)
        FROM parts WHERE length(rest) > 0
      )
      SELECT 1 FROM parts JOIN reserved_username_terms ON term = trim(part, '0123456789')
    );
  -- An INSERT OR REPLACE must never evict a live or retired identity.
  SELECT RAISE(ABORT, 'identity already reserved') WHERE EXISTS
    (SELECT 1 FROM identities WHERE username = NEW.username OR id = NEW.id);
END;

CREATE TRIGGER permanent_identity BEFORE UPDATE ON identities
WHEN NEW.username COLLATE BINARY <> OLD.username OR NEW.id <> OLD.id OR OLD.deleted_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'identity is permanent');
END;

CREATE TRIGGER preserve_identity BEFORE DELETE ON identities BEGIN
  SELECT RAISE(ABORT, 'retire identity instead of deleting it');
END;
