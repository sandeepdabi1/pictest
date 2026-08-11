/**
 * Short-lived signatures on public photo URLs.
 *
 * The gap this closes: a `web/` key served by the CDN worked forever once
 * anybody had seen the URL. Rotating share_slug revoked the *gallery page* and
 * did nothing at all to the image links already handed out — like changing a
 * hotel lock while the old keycard still opens the door.
 *
 * Now every image URL carries an expiry and an HMAC over (key, expiry, event
 * version). The Worker verifies it before fetching anything from B2. Two
 * separate revocations become possible:
 *
 *   time      every link stops working after MEDIA_TTL_SECONDS regardless.
 *   version   bumping events.media_key_version stops the app minting links at
 *             the old version, so nothing further can be handed out.
 *
 * Be precise about what the second one buys: a signature ALREADY issued keeps
 * working at the edge until it expires, because the Worker verifies the mac
 * without asking the database anything. Revocation is bounded by the TTL, not
 * instant — the same bound CloudFront and S3 presigned URLs have. Shorten
 * MEDIA_TTL_SECONDS if that window matters more than re-signing traffic.
 *
 * The secret is shared with the Worker (MEDIA_SIGNING_KEY) rather than reusing
 * AUTH_SECRET: the Worker is a separate deployment with a separate blast
 * radius, and it has no business holding the key that signs login sessions.
 */
import { createHmac, timingSafeEqual } from "crypto";

/**
 * How long a signed image URL stays valid.
 *
 * Long enough that a guest can open a gallery, scroll for a while and come back
 * from a lock screen without images breaking; short enough that a URL pasted
 * into a group chat is dead by the time it spreads. Also the ceiling on how
 * long a revoked event's images stay reachable via already-issued links.
 */
const TTL = Number(process.env.MEDIA_TTL_SECONDS ?? 3600);

function secret(): string | null {
  // Unset means signing is off and URLs stay plain — deliberate, so a deploy
  // that hasn't been given the key serves working (unsigned) images rather
  // than a gallery of broken ones.
  return process.env.MEDIA_SIGNING_KEY || null;
}

export function signingEnabled(): boolean {
  return secret() !== null;
}

/** `<expiry-unix>.<version>.<hex hmac>` — everything the Worker needs. */
export function signKey(key: string, version = 1, ttl = TTL): string | null {
  const k = secret();
  if (!k) return null;
  const expires = Math.floor(Date.now() / 1000) + ttl;
  const mac = createHmac("sha256", k)
    .update(`${key}:${expires}:${version}`)
    .digest("hex");
  return `${expires}.${version}.${mac}`;
}

/**
 * Verify a token. Exported so the app can check its own links in tests and so
 * the Worker's logic has one authoritative implementation to mirror.
 */
export function verifyKey(key: string, token: string, version: number): boolean {
  const k = secret();
  if (!k) return true; // signing disabled — nothing to verify against
  const [expStr, verStr, mac] = token.split(".");
  if (!expStr || !verStr || !mac) return false;

  const expires = Number(expStr);
  if (!Number.isFinite(expires) || expires < Date.now() / 1000) return false;
  // Caller-side version check, used where the current version is known (tests,
  // and any server-side verification). The Worker cannot do this — it has no
  // database — which is exactly why revocation is bounded by the TTL.
  if (Number(verStr) !== version) return false;

  const expected = createHmac("sha256", k)
    .update(`${key}:${expires}:${verStr}`)
    .digest("hex");
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(mac, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Public URL for a stored object, signed when a key is configured.
 *
 * Server-side counterpart to lib/media.ts's fileUrl(), which cannot sign
 * because it also runs in the browser — and a signing key that reaches the
 * browser is not a signing key.
 */
export function signedFileUrl(key: string, version = 1): string {
  const cdn = process.env.NEXT_PUBLIC_IMG_CDN ?? "";
  if (!cdn || !key.startsWith("web/")) return `/api/file/${key}`;
  const token = signKey(key, version);
  return token ? `${cdn}/${key}?t=${token}` : `${cdn}/${key}`;
}
