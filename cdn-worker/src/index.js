import { AwsClient } from "aws4fetch";

const B2_BUCKET = "wesharephotos";
// Keys are "<eventId>/<uuid>-<filename>" (or "web/<...>" for watermarked
// copies) — the uuid makes every key unique, so bytes never change under a
// key. Safe to cache "forever".
const CACHE_CONTROL = "public, max-age=31536000, immutable";

/**
 * Public image CDN for WeSharePhotos, backed by Backblaze B2.
 *
 * Serves ONLY the watermarked "web/" copies — the same public/private split
 * already enforced by web/app/api/file/[...key]/route.ts on the main app.
 * Pristine originals and videos stay behind that authenticated Vercel route;
 * this Worker must never become a way around that gate, so the "web/" prefix
 * check is enforced here too, not just trusted from the caller.
 *
 * When MEDIA_SIGNING_KEY is set, every request must also carry a ?t= token
 * minted by web/lib/mediasign.ts. Without it a photo URL worked forever once
 * anyone had seen it: rotating an event's share link revoked the gallery page
 * and left every image link already handed out fully working. The token binds
 * the URL to an expiry AND to the event's media_key_version, so the app can
 * kill every outstanding link for one event at once by bumping that number.
 */
export default {
  async fetch(request, env, ctx) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("method not allowed", { status: 405 });
    }

    const url = new URL(request.url);
    const key = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
    if (!key.startsWith("web/")) {
      return new Response("not found", { status: 404 });
    }

    // Signature check, when a key is configured. Unset means signing is off and
    // the Worker behaves exactly as before — deliberate, so rolling this out
    // cannot black out every gallery the moment it deploys.
    if (env.MEDIA_SIGNING_KEY) {
      const ok = await verify(key, url.searchParams.get("t"), env.MEDIA_SIGNING_KEY);
      if (!ok) {
        // 403 rather than 404: the object may well exist, the caller just has
        // no valid claim on it, and saying so makes expired links debuggable.
        return new Response("link expired", {
          status: 403,
          headers: { "Cache-Control": "no-store" },
        });
      }
    }

    // The token is part of the cache key. Two guests holding different valid
    // tokens for the same photo would otherwise share one cached entry, and
    // whichever expiry got cached first would decide when BOTH links died.
    const cache = caches.default;
    const cacheKey = new Request(url.toString(), request);
    const cached = await cache.match(cacheKey);
    if (cached) return cached;

    const aws = new AwsClient({
      accessKeyId: env.B2_KEY_ID,
      secretAccessKey: env.B2_APP_KEY,
      region: env.B2_REGION,
      service: "s3",
    });
    const signed = await aws.sign(
      `${env.B2_ENDPOINT}/${B2_BUCKET}/${key.split("/").map(encodeURIComponent).join("/")}`,
      { method: "GET" },
    );
    const upstream = await fetch(signed);
    if (!upstream.ok) {
      return new Response("not found", { status: upstream.status });
    }

    const response = new Response(upstream.body, {
      status: 200,
      headers: {
        "Content-Type": upstream.headers.get("Content-Type") ?? "application/octet-stream",
        "Cache-Control": CACHE_CONTROL,
      },
    });
    ctx.waitUntil(cache.put(cacheKey, response.clone()));
    return response;
  },
};

/**
 * Verify `<expiry>.<version>.<hmac>` against the key.
 *
 * Mirrors web/lib/mediasign.ts. WebCrypto rather than node:crypto because this
 * runs on the edge runtime; the HMAC input string must stay byte-identical to
 * the signer's or every link fails.
 */
async function verify(key, token, secret) {
  if (!token) return false;
  const [expStr, version, mac] = token.split(".");
  if (!expStr || !version || !mac) return false;

  const expires = Number(expStr);
  if (!Number.isFinite(expires) || expires < Date.now() / 1000) return false;

  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    cryptoKey,
    new TextEncoder().encode(`${key}:${expires}:${version}`),
  );
  const expected = [...new Uint8Array(sig)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  // Constant-time compare: a fast reject on the first wrong byte would leak the
  // expected signature a byte at a time to anyone willing to time the response.
  if (expected.length !== mac.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ mac.charCodeAt(i);
  return diff === 0;
}
