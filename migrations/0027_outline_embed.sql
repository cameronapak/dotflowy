-- ChatGPT's framed outline (ADR 0101). A show tool mints a single-use
-- ticket; the frame trades it for an outline-only session on its own cookie
-- path. Rows store a SHA-256 digest, never the secret. `clientId` and `epoch`
-- bind the OAuth grant, so disconnecting the app ends the session while a
-- token refresh does not.
CREATE TABLE outlineEmbed (
  digest TEXT PRIMARY KEY NOT NULL,
  userId TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  clientId TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  writable INTEGER NOT NULL,
  frame TEXT,
  expires INTEGER NOT NULL
);
CREATE INDEX outlineEmbed_expires ON outlineEmbed(expires);
