/**
 * Media-type helpers safe for both server and client code (no Node imports —
 * gallery pages need this to pick <video> vs <img> tiles).
 */
const VIDEO_EXT = new Set(["mp4", "m4v", "mov", "webm"]);

/** Is this filename/key a video? (Videos skip the watermark/face pipeline and
 * are streamed via presigned URL instead of proxied through the server.) */
export function isVideoFile(nameOrKey: string): boolean {
  return VIDEO_EXT.has(nameOrKey.split(".").pop()?.toLowerCase() ?? "");
}

// Public CDN (Cloudflare Worker -> B2) for the watermarked "web/" copies.
// Only those are safe on a shared cache — originals/videos stay on the
// auth-gated /api/file route. Empty (e.g. STORAGE_DRIVER=local dev) -> no CDN.
const IMG_CDN = process.env.NEXT_PUBLIC_IMG_CDN ?? "";

/** URL the browser should use for a stored object. */
export function fileUrl(key: string): string {
  if (IMG_CDN && key.startsWith("web/")) return `${IMG_CDN}/${key}`;
  return `/api/file/${key}`;
}
