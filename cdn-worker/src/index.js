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
