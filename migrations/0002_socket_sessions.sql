-- Remember only the spaces a session has actually connected to. Closing a
-- session must not instantiate every Durable Object that account can access.
CREATE TABLE socket_sessions (
  token_hash TEXT NOT NULL,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY(token_hash, space_id)
) STRICT;
CREATE INDEX sockets_expiry ON socket_sessions(expires_at);
CREATE INDEX sockets_space ON socket_sessions(space_id);

-- Keep work durable across a disconnect or failed call to the space. Cascading
-- session deletion would lose these jobs before we could close live sockets.
CREATE TRIGGER expire_sockets AFTER DELETE ON sessions
BEGIN
  UPDATE socket_sessions SET expires_at = 0 WHERE token_hash = OLD.token_hash;
END;
