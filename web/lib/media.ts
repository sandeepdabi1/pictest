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
