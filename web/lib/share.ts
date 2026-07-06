/**
 * Shareable-link helpers. Each event has a `share_slug` (see db/migrations/002);
 * guests reach a no-signup gallery at `/g/<slug>`. The QR code encodes the same
 * absolute URL so a printed/scanned code lands in the same place.
 */
import type { NextRequest } from "next/server";

/**
 * Absolute origin for building links a phone/QR scanner can resolve.
 *
 * Prefers an explicit APP_URL (set this in prod), then the forwarded/Host header
 * of the incoming request — so QR codes scanned over the LAN point at the dev
 * machine's real address rather than an unreachable `localhost`.
 */
export function getBaseUrl(req: NextRequest): string {
  const configured = process.env.APP_URL ?? process.env.NEXT_PUBLIC_APP_URL;
  if (configured) return configured.replace(/\/+$/, "");

  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (host) {
    const proto = req.headers.get("x-forwarded-proto") ?? req.nextUrl.protocol.replace(":", "");
    return `${proto}://${host}`;
  }
  return req.nextUrl.origin;
}

/** Path (no origin) to the guest landing page for a slug. */
export function guestPath(slug: string): string {
  return `/g/${slug}`;
}

/** Absolute guest URL for a slug, derived from the incoming request. */
export function guestUrl(req: NextRequest, slug: string): string {
  return `${getBaseUrl(req)}${guestPath(slug)}`;
}

/**
 * SQL expression that mints a fresh slug, mirroring the column DEFAULT. Used by
 * the rotate endpoint so revoking a link stays a single, race-free UPDATE.
 */
export const SHARE_SLUG_SQL =
  "replace(translate(encode(gen_random_bytes(8), 'base64'), '+/', '-_'), '=', '')";
