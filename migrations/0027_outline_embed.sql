CREATE TABLE outlineEmbed (
  digest TEXT PRIMARY KEY NOT NULL,
  grantId TEXT NOT NULL REFERENCES oauthAccessToken(id) ON DELETE CASCADE,
  writable INTEGER NOT NULL,
  frame TEXT,
  expires INTEGER NOT NULL
);
CREATE INDEX outlineEmbed_expires ON outlineEmbed(expires);
CREATE INDEX outlineEmbed_grant ON outlineEmbed(grantId);
