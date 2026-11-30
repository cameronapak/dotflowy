-- One welcome email per account (ADR 0096). The row is claimed before the send
-- and never retried; messageId is set only after provider acceptance.
CREATE TABLE welcome_email (
  userId TEXT PRIMARY KEY REFERENCES user(id) ON DELETE CASCADE,
  attemptedAt INTEGER NOT NULL,
  messageId TEXT
);
