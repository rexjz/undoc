CREATE TABLE users (
  id TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  plan_tier TEXT NOT NULL DEFAULT 'free',
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE auth_attempts (
  scope TEXT PRIMARY KEY NOT NULL,
  attempts INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX attempts_expiry ON auth_attempts(expires_at);

CREATE TABLE spaces (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
  owner_id TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX owned_spaces ON spaces(owner_id);

-- The only source of ownership is spaces.owner_id. Grants never confer ownership.
CREATE TABLE space_members (
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('editor', 'viewer')),
  PRIMARY KEY (space_id, user_id)
) STRICT;
CREATE INDEX joined_spaces ON space_members(user_id);
CREATE TRIGGER prevent_owner_grant BEFORE INSERT ON space_members
WHEN NEW.user_id = (SELECT owner_id FROM spaces WHERE id = NEW.space_id)
BEGIN
  SELECT RAISE(ABORT, 'Cannot change the owner grant');
END;

CREATE VIEW space_access AS
  SELECT id AS space_id, owner_id AS user_id, 'owner' AS role FROM spaces
  UNION ALL
  SELECT space_id, user_id, role FROM space_members;

-- Revoke access and enqueue cleanup in the same transaction, even on Worker interruption.
CREATE TABLE space_cleanup (
  space_id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  attempted_at INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX cleanup_order ON space_cleanup(attempted_at);
CREATE TRIGGER enqueue_cleanup AFTER DELETE ON spaces
BEGIN
  INSERT INTO space_cleanup (space_id, owner_id) VALUES (OLD.id, OLD.owner_id);
END;
