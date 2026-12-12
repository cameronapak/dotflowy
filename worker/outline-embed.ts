/// <reference types="@cloudflare/workers-types" />
/**
 * Tickets and sessions for the outline framed inside ChatGPT (ADR 0101).
 *
 * A show tool mints a 60-second single-use ticket bound to the caller's OAuth
 * grant (client and grant epoch). The frame redeems it for a cookie scoped to
 * its own random path, so no other frame in ChatGPT's shared cookie partition
 * can read or replace it. The session lasts 30 minutes and ends when the user
 * disconnects the app, which bumps the epoch and drops consent. A token
 * refresh keeps the grant, so it keeps the session.
 */
import { hashOAuthToken } from "./mcp-provider";

const TICKET_MS = 60_000;
const SESSION_MS = 30 * 60_000;

/** The grant is live: same epoch as when the ticket was minted, consent
 *  still on record, and the client still holds an unrevoked token. A
 *  disconnect fails the first two; a client revoking its own token through
 *  the OAuth revoke endpoint fails the last. Token expiry is stored as ISO
 *  text, so it compares with SQLite's clock in the same format. */
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
const LIVE_GRANT = `EXISTS (SELECT 1 FROM mcpGrant g WHERE g.userId = outlineEmbed.userId
  AND g.clientId = outlineEmbed.clientId AND g.epoch = outlineEmbed.epoch)
  AND EXISTS (SELECT 1 FROM oauthConsent c WHERE c.userId = outlineEmbed.userId
  AND c.clientId = outlineEmbed.clientId)
  AND (EXISTS (SELECT 1 FROM oauthAccessToken t WHERE t.userId = outlineEmbed.userId
  AND t.clientId = outlineEmbed.clientId AND t.revoked IS NULL AND t.expiresAt > ${NOW})
  OR EXISTS (SELECT 1 FROM oauthRefreshToken r WHERE r.userId = outlineEmbed.userId
  AND r.clientId = outlineEmbed.clientId AND r.revoked IS NULL AND r.expiresAt > ${NOW}))`;

export async function issueTicket(
  db: D1Database,
  authorization: string,
  writable: boolean,
) {
  const ticket = crypto.randomUUID();
  const now = Date.now();
  const [, insert] = await db.batch([
    db.prepare("DELETE FROM outlineEmbed WHERE expires <= ?").bind(now),
    // The epoch is read in the statement that checks the token and consent,
    // so a disconnect cannot slip between them.
    db
      .prepare(`INSERT INTO outlineEmbed (digest, userId, clientId, epoch, writable, expires)
      SELECT ?, t.userId, t.clientId, g.epoch, ?, ? FROM oauthAccessToken t
      JOIN mcpGrant g ON g.userId = t.userId AND g.clientId = t.clientId
      WHERE t.token = ? AND t.revoked IS NULL AND t.expiresAt > ? AND EXISTS
      (SELECT 1 FROM oauthConsent c WHERE c.userId = t.userId AND c.clientId = t.clientId)`)
      .bind(
        await hashOAuthToken(ticket),
        Number(writable),
        now + TICKET_MS,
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
    .prepare(`UPDATE outlineEmbed SET digest = ?1, frame = ?2, expires = ?3
    WHERE digest = ?4 AND frame IS NULL AND expires > ?5 AND ${LIVE_GRANT}`)
    .bind(
      await hashOAuthToken(secret),
      frame,
      now + SESSION_MS,
      await hashOAuthToken(ticket),
      now,
    )
    .run();
  if (!result.meta.changes) return new Response(null, { status: 401 });
  return new Response(null, {
    status: 204,
    headers: {
      "cache-control": "no-store",
      "set-cookie": `__Secure-df-embed=${secret}; Path=/api/embed/${frame}/; Max-Age=${SESSION_MS / 1000}; HttpOnly; Secure; SameSite=None; Partitioned`,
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
    .prepare(`SELECT userId, writable, expires FROM outlineEmbed
    WHERE digest = ?1 AND frame = ?2 AND expires > ?3 AND ${LIVE_GRANT}`)
    .bind(await hashOAuthToken(secret), frame, now)
    .first<{ userId: string; writable: number; expires: number }>();
}
