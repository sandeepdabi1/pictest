import { NextRequest, NextResponse } from "next/server";
import { getObject, isVideoFile, presignDownload, storageDriver } from "@/lib/storage";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { hasPass } from "@/lib/guestpass";

export const runtime = "nodejs";

const MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
};

/**
 * Serve stored objects.
 *
 * Web copies (keys under `web/`) are the compressed, watermarked client view and
 * are public. Pristine originals (storage_key) are gated: only the event owner,
 * or anyone when the event has `allow_downloads`, may fetch them — so lifting a
 * key out of the page no longer leaks the un-watermarked original.
 *
 * A photo whose web copy failed to generate (web_key == storage_key) has no
 * separate original to protect, so it stays viewable.
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ key: string[] }> },
) {
  const { key: parts } = await params;
  const key = parts.map(decodeURIComponent).join("/");

  if (!key.startsWith("web/")) {
    const [photo] = await query<{
      event_id: string;
      allow_downloads: boolean;
      photographer_id: string;
      has_download_pin: boolean;
      web_key: string | null;
      storage_key: string;
    }>(
      `SELECT e.id AS event_id, e.allow_downloads, e.photographer_id,
              e.download_pin_hash IS NOT NULL AS has_download_pin,
              p.web_key, p.storage_key
         FROM photos p JOIN events e ON e.id = p.event_id
        WHERE p.storage_key = $1`,
      [key],
    );

    // It's a genuine original only if a distinct watermarked web copy exists.
    const isProtectedOriginal =
      photo && photo.web_key !== null && photo.web_key !== photo.storage_key;

    if (isProtectedOriginal) {
      const user = await getCurrentUser();
      const isOwner = user?.id === photo.photographer_id;
      if (!isOwner && !photo.allow_downloads) {
        return NextResponse.json({ error: "downloads are disabled for this event" }, { status: 403 });
      }
      // Same PIN gate the bulk ZIP enforces — otherwise a guest could sidestep
      // it by pulling originals one key at a time.
      if (!isOwner && photo.has_download_pin && !(await hasPass("download", photo.event_id))) {
        return NextResponse.json(
          { error: "This event needs a download PIN.", pin_required: true },
          { status: 428 },
        );
      }
    }
  }

  // Videos: too big to buffer through a serverless function (memory + duration
  // limits). On the s3 driver, 302 to a short-lived presigned bucket URL — the
  // bucket then serves Range requests natively, so seeking works. The gating
  // above has already run, so the redirect grants nothing extra.
  if (isVideoFile(key) && storageDriver() === "s3") {
    try {
      const url = await presignDownload(key);
      return NextResponse.redirect(url, {
        // Don't let CDNs/browsers cache the redirect past the signature's life.
        headers: { "Cache-Control": "private, max-age=600" },
      });
    } catch {
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }
  }

  try {
    const buf = await getObject(key);
    const ext = key.split(".").pop()?.toLowerCase() ?? "";
    // Keys are unique per upload, so bytes never change under a key. Public web
    // copies get s-maxage → Vercel's edge CDN serves repeat views from a node
    // near the visitor instead of re-pulling from S3 (eu-north-1) every time.
    // Originals stay `private`: their response depends on the auth cookie, and
    // a shared CDN cache would leak them to non-owners.
    const cache = key.startsWith("web/")
      ? "public, max-age=86400, s-maxage=31536000, immutable"
      : "private, max-age=3600";
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        "Content-Type": MIME[ext] ?? "application/octet-stream",
        "Cache-Control": cache,
      },
    });
  } catch {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
}
