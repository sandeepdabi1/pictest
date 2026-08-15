/**
 * Bearer tokens for things that are not a browser.
 *
 * The desktop watch folder runs on a laptop at a reception with no cookie jar
 * and nobody to click a login button, so it needs a credential it can hold in a
 * config file. That credential is deliberately weaker than a session: it can be
 * scoped to a single event, it is listed and revocable, and it never grants
 * account-level actions like changing a password or deleting an event.
 */
import crypto from "crypto";
import { query } from "@/lib/db";

const PREFIX = "wsp_";

export type TokenIdentity = {
  userId: string;
  role: string;
  /** Non-null when the token may only touch one event. */
  eventId: string | null;
  tokenId: string;
};

/**
 * SHA-256, not bcrypt.
 *
 * Correct here and wrong for passwords, for the same reason: this is 256 bits
 * of output from a CSPRNG, so there is no dictionary to attack and no work
 * factor worth paying. bcrypt would only make every authenticated request
 * slower. Passwords, which are low-entropy and human-chosen, still need it.
 */
function hash(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

/** Mint a token. The plaintext is returned once and never stored. */
export async function issueToken(
  userId: string,
  name: string,
  eventId: string | null,
): Promise<{ token: string; id: string; hint: string }> {
  const secret = crypto.randomBytes(32).toString("base64url");
  const token = `${PREFIX}${secret}`;
  const hint = `${PREFIX}…${secret.slice(-4)}`;

  const [row] = await query<{ id: string }>(
    `INSERT INTO api_tokens (user_id, name, token_hash, token_hint, event_id)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [userId, name.slice(0, 80) || "token", hash(token), hint, eventId],
  );
  return { token, id: row.id, hint };
}

/**
 * Resolve an Authorization header to an identity, or null.
 *
 * Returns null for every failure mode — malformed, unknown, revoked — because
 * the caller has no use for the difference and telling a prober which of their
 * guesses was structurally valid is free information.
 */
export async function identifyToken(header: string | null): Promise<TokenIdentity | null> {
  if (!header) return null;
  const m = header.match(/^Bearer\s+(\S+)$/i);
  if (!m) return null;
  const token = m[1];
  if (!token.startsWith(PREFIX)) return null;

  const [row] = await query<{
    id: string;
    user_id: string;
    event_id: string | null;
    role: string;
  }>(
    `SELECT t.id, t.user_id, t.event_id, u.role
       FROM api_tokens t
       JOIN users u ON u.id = t.user_id
      WHERE t.token_hash = $1 AND t.revoked_at IS NULL`,
    [hash(token)],
  );
  if (!row) return null;

  // Fire-and-forget: the "last used" column is for the photographer's benefit
  // in the UI, and making every authenticated request wait on a write to it
  // would be a poor trade.
  query(`UPDATE api_tokens SET last_used_at = now() WHERE id = $1`, [row.id]).catch(() => {});

  return { userId: row.user_id, role: row.role, eventId: row.event_id, tokenId: row.id };
}

/**
 * The signed-in user, whether they arrived by cookie or by bearer token.
 *
 * Cookie first: a browser request that also happens to carry a stray
 * Authorization header should still be treated as the person sitting there.
 */
export async function getCurrentUserOrToken(
  req: Request,
): Promise<{ id: string; role: string; viaToken: TokenIdentity | null } | null> {
  const { getCurrentUser } = await import("@/lib/auth");
  const user = await getCurrentUser();
  if (user) return { id: user.id, role: user.role, viaToken: null };

  const identity = await identifyToken(req.headers.get("authorization"));
  if (!identity) return null;
  return { id: identity.userId, role: identity.role, viaToken: identity };
}

/** Tokens a photographer holds. Never includes anything usable. */
export async function listTokens(userId: string) {
  return query<{
    id: string;
    name: string;
    token_hint: string;
    event_id: string | null;
    last_used_at: string | null;
    created_at: string;
  }>(
    `SELECT id, name, token_hint, event_id, last_used_at, created_at
       FROM api_tokens WHERE user_id = $1 AND revoked_at IS NULL
      ORDER BY created_at DESC`,
    [userId],
  );
}

export async function revokeToken(userId: string, tokenId: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(tokenId)) return false;
  const rows = await query<{ id: string }>(
    `UPDATE api_tokens SET revoked_at = now()
      WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id`,
    [tokenId, userId],
  );
  return rows.length > 0;
}
