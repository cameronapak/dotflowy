import { hashOAuthToken } from "./mcp-provider";

export async function issueTicket(
  db: D1Database,
  authorization: string,
  writable: boolean,
) {
  const ticket = crypto.randomUUID();
  const now = Date.now();
  const [, insert] = await db.batch([
    db.prepare("DELETE FROM outlineEmbed WHERE expires <= ?").bind(now),
    db
      .prepare(`INSERT INTO outlineEmbed (digest, grantId, writable, expires)
      SELECT ?, id, ?, ? FROM oauthAccessToken WHERE token = ? AND revoked IS NULL AND expiresAt > ?`)
      .bind(
        await hashOAuthToken(ticket),
        Number(writable),
        now + 60_000,
        await hashOAuthToken(authorization.slice(7)),
        new Date(now).toISOString(),
      ),
  ]);
  if (!insert?.meta.changes) throw new Error("OAuth grant unavailable");
  return ticket;
}

// Rotate the digest in one conditional write. Only the winning request gets
// the session secret. Each frame has its own cookie path, even in the same chat.
export async function redeemTicket(
  db: D1Database,
  ticket: string,
  frame: string,
) {
  const secret = crypto.randomUUID();
  const now = Date.now();
  const result = await db
    .prepare(`UPDATE outlineEmbed SET digest = ?, frame = ?, expires = ?
    WHERE digest = ? AND frame IS NULL AND expires > ? AND EXISTS
    (SELECT 1 FROM oauthAccessToken WHERE id = outlineEmbed.grantId AND revoked IS NULL AND expiresAt > ?)`)
    .bind(
      await hashOAuthToken(secret),
      frame,
      now + 1_800_000,
      await hashOAuthToken(ticket),
      now,
      new Date(now).toISOString(),
    )
    .run();
  if (!result.meta.changes) return new Response(null, { status: 401 });
  return new Response(null, {
    status: 204,
    headers: {
      "cache-control": "no-store",
      "set-cookie": `__Secure-df-embed=${secret}; Path=/api/embed/${frame}/; Max-Age=1800; HttpOnly; Secure; SameSite=None; Partitioned`,
    },
  });
}

export async function embedSession(
  db: D1Database,
  request: Request,
  frame: string,
) {
  const secret = request.headers
    .get("cookie")
    ?.match(/(?:^|;\s*)__Secure-df-embed=([\da-f-]{36})(?:;|$)/)?.[1];
  if (!secret) return null;
  const now = Date.now();
  return db
    .prepare(`SELECT t.userId, e.writable, e.expires, t.expiresAt FROM outlineEmbed e
    JOIN oauthAccessToken t ON t.id = e.grantId WHERE e.digest = ? AND e.frame = ? AND e.expires > ?
    AND t.userId IS NOT NULL AND t.revoked IS NULL AND t.expiresAt > ?`)
    .bind(await hashOAuthToken(secret), frame, now, new Date(now).toISOString())
    .first<{
      userId: string;
      writable: number;
      expires: number;
      expiresAt: string;
    }>();
}
