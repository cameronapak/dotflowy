-- ChatGPT's framed Dotflowy view (ADR 0101). A show tool mints a
-- single-use ticket; the frame trades it for a partitioned outline-only
-- session. Rows store a SHA-256 digest, never the secret. `clientId` and
-- `epoch` bind an OAuth grant; `keyId` and `keyHash` bind one secret of a
-- personal API key, so rotating the key ends the session.
CREATE TABLE mcp_embed (
  hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('ticket', 'session')),
  userId TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  scope TEXT NOT NULL CHECK (scope IN ('read', 'write')),
  clientId TEXT,
  epoch INTEGER,
  keyId TEXT,
  keyHash TEXT,
  expiresAt INTEGER NOT NULL,
  CHECK ((clientId IS NOT NULL AND epoch IS NOT NULL) <> (keyId IS NOT NULL AND keyHash IS NOT NULL))
);
CREATE INDEX mcp_embed_user ON mcp_embed (userId, expiresAt);
