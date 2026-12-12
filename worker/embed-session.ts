/// <reference types="@cloudflare/workers-types" />
/**
 * Sessions for the Dotflowy view framed inside ChatGPT (ADR 0101).
 *
 * A show tool mints a single-use ticket that lives for a minute. The frame
 * trades it here for a partitioned cookie, so the session exists only inside
 * the host that framed it. The session reaches the outline routes in
 * `EMBED_ROUTES` and nothing else, keeps the scope of the credential that
 * minted it, and ends when that OAuth grant or API key does.
 */
import { Schema } from "effect";

import { captureDigest } from "./capture-input";

export const EMBED_COOKIE = "__Host-dotflowy-embed";
export const EMBED_TICKET_MS = 60_000;
export const EMBED_SESSION_MS = 60 * 60_000;

/** The outline routes an embed session reaches. Billing, keys, account
 *  deletion, admin, feedback and MCP stay on the browser session. */
export const EMBED_ROUTES = new Set([
  "/api/sync",
  "/api/nodes",
  "/api/kv",
  "/api/daily/week-start",
  "/api/unfurl",
  "/api/embeds",
]);

/** The credential a ticket inherits: an OAuth grant or one API key secret. */
export type EmbedGrant =
  | { clientId: string; scope: "write" }
  | { keyId: string; keyHash: string; scope: "read" | "write" };

export interface EmbedSession {
  userId: string;
  scope: "read" | "write";
}

const secret = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

/** Mints a ticket, or returns null when the OAuth grant was revoked since its
 *  token was checked. The grant epoch is read in the same statement that
 *  requires consent, so a disconnect cannot slip between them. */
export async function issueEmbedTicket(
  db: D1Database,
  userId: string,
  grant: EmbedGrant,
  now: number,
) {
  const ticket = secret();
  const hash = await captureDigest(ticket);
  const expiresAt = now + EMBED_TICKET_MS;
  const insert =
    "clientId" in grant
      ? db
          .prepare(
            `INSERT INTO mcp_embed (hash, kind, userId, scope, clientId, epoch, expiresAt)
            SELECT ?1, 'ticket', g.userId, ?2, g.clientId, g.epoch, ?3 FROM mcpGrant g
            WHERE g.userId = ?4 AND g.clientId = ?5 AND EXISTS (
              SELECT 1 FROM oauthConsent c WHERE c.userId = g.userId AND c.clientId = g.clientId
            ) RETURNING hash`,
          )
          .bind(hash, grant.scope, expiresAt, userId, grant.clientId)
      : db
          .prepare(
            `INSERT INTO mcp_embed (hash, kind, userId, scope, keyId, keyHash, expiresAt)
            VALUES (?, 'ticket', ?, ?, ?, ?, ?) RETURNING hash`,
          )
          .bind(
            hash,
            userId,
            grant.scope,
            grant.keyId,
            grant.keyHash,
            expiresAt,
          );
  const [, inserted] = await db.batch([
    db
      .prepare("DELETE FROM mcp_embed WHERE userId = ? AND expiresAt <= ?")
      .bind(userId, now),
    insert,
  ]);
  return inserted?.results.length ? { ticket, expiresAt } : null;
}

/** The account an embed frame says it signed into (header, or a query
 *  parameter on the sync socket). Requests without it are not from a frame
 *  and use the browser session. */
export const embedAccount = (request: Request, url: URL) =>
  request.headers.get("x-dotflowy-account") ?? url.searchParams.get("account");

const cookieValue = (request: Request) =>
  request.headers
    .get("cookie")
    ?.split(/;\s*/)
    .find((part) => part.startsWith(`${EMBED_COOKIE}=`))
    ?.slice(EMBED_COOKIE.length + 1) ?? null;

/** The live session behind the request's embed cookie, or null. A revoked
 *  OAuth grant bumps its epoch and drops its consent; a revoked, rotated,
 *  expired or password-invalidated API key fails like it does on /mcp. */
export async function readEmbedSession(
  db: D1Database,
  request: Request,
  now: number,
): Promise<EmbedSession | null> {
  const value = cookieValue(request);
  if (!value || !/^[0-9a-f]{64}$/.test(value)) return null;
  const row = await db
    .prepare(
      `SELECT s.userId, s.scope, k.credentialVersion, a.password,
        s.keyId IS NULL AND EXISTS (
          SELECT 1 FROM mcpGrant g WHERE g.userId = s.userId AND g.clientId = s.clientId AND g.epoch = s.epoch
        ) AND EXISTS (
          SELECT 1 FROM oauthConsent c WHERE c.userId = s.userId AND c.clientId = s.clientId
        ) AS granted
      FROM mcp_embed s
      LEFT JOIN capture_key k ON k.id = s.keyId AND k.hash = s.keyHash
        AND k.userId = s.userId AND k.expiresAt > ?2
        AND k.permission IN ('read', 'write')
      LEFT JOIN account a ON a.userId = k.userId AND a.providerId = 'credential'
      WHERE s.hash = ?1 AND s.kind = 'session' AND s.expiresAt > ?2`,
    )
    .bind(await captureDigest(value), now)
    .first<{
      userId: string;
      scope: "read" | "write";
      credentialVersion: string | null;
      password: string | null;
      granted: number;
    }>();
  if (!row) return null;
  const keyValid =
    row.credentialVersion !== null &&
    row.password !== null &&
    row.credentialVersion === (await captureDigest(row.password));
  return row.granted || keyValid
    ? { userId: row.userId, scope: row.scope }
    : null;
}

const ExchangeBody = Schema.Struct({
  ticket: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
});

const reply = (body: Record<string, string>, status: number, cookie?: string) =>
  Response.json(body, {
    status,
    headers: {
      "cache-control": "private, no-store",
      ...(cookie && { "set-cookie": cookie }),
    },
  });

/** POST /api/embed/session: spend a ticket once, set the partitioned cookie,
 *  and tell the frame which account it is bound to. */
export async function exchangeEmbedTicket(
  request: Request,
  db: D1Database,
  now: number,
): Promise<Response> {
  if (request.method !== "POST")
    return reply({ error: "method not allowed" }, 405);
  if (request.headers.get("origin") !== new URL(request.url).origin)
    return reply({ error: "invalid origin" }, 403);
  const body = Schema.decodeUnknownOption(ExchangeBody)(
    await request.json().catch(() => null),
  );
  if (body._tag === "None") return reply({ error: "invalid ticket" }, 400);
  const session = secret();
  const [spent] = await db.batch<{ userId: string; scope: "read" | "write" }>([
    db
      .prepare(
        `INSERT INTO mcp_embed (hash, kind, userId, scope, clientId, epoch, keyId, keyHash, expiresAt)
        SELECT ?, 'session', userId, scope, clientId, epoch, keyId, keyHash, ?
        FROM mcp_embed WHERE hash = ? AND kind = 'ticket' AND expiresAt > ?
        RETURNING userId, scope`,
      )
      .bind(
        await captureDigest(session),
        now + EMBED_SESSION_MS,
        await captureDigest(body.value.ticket),
        now,
      ),
    db
      .prepare("DELETE FROM mcp_embed WHERE hash = ? AND kind = 'ticket'")
      .bind(await captureDigest(body.value.ticket)),
  ]);
  const account = spent?.results[0];
  if (!account) return reply({ error: "expired ticket" }, 401);
  return reply(
    { userId: account.userId, scope: account.scope },
    200,
    `${EMBED_COOKIE}=${session}; Path=/; Max-Age=${EMBED_SESSION_MS / 1000}; HttpOnly; Secure; SameSite=None; Partitioned`,
  );
}
