import { NextRequest, NextResponse } from "next/server";
import { Readable } from "stream";
import { ZipArchive } from "archiver";
import { query } from "@/lib/db";
import { getObject, isVideoFile } from "@/lib/storage";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_PHOTOS = 300;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Bulk download: POST form (eventId, photoIds csv) → streaming ZIP of the
 * pristine originals. Submitted as a plain <form> so the browser saves the
 * response straight to disk — no client-side memory to blow up on phones.
 *
 * Gated by the event's `allow_downloads`, same policy as single-photo
 * downloads in /api/file. Photos are fetched from storage one at a time and
 * streamed through the archive, so peak memory ≈ the largest single photo.
 * ZIP uses store (no re-compression): JPEGs don't shrink, and it's much faster.
 */
export async function POST(req: NextRequest) {
  const form = await req.formData();
  const eventId = form.get("eventId")?.toString() ?? "";
  const ids = (form.get("photoIds")?.toString() ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => UUID_RE.test(s))
    .slice(0, MAX_PHOTOS);
  if (!UUID_RE.test(eventId) || ids.length === 0) {
    return NextResponse.json({ error: "eventId and photoIds are required" }, { status: 400 });
  }

  const [event] = await query<{ name: string; allow_downloads: boolean }>(
    `SELECT name, allow_downloads FROM events WHERE id = $1`,
    [eventId],
  );
  if (!event) return NextResponse.json({ error: "event not found" }, { status: 404 });
  if (!event.allow_downloads) {
    return NextResponse.json({ error: "downloads are disabled for this event" }, { status: 403 });
  }

  // event_id in the WHERE keeps a guest from smuggling other events' photo ids.
  const rows = await query<{ storage_key: string; original_filename: string }>(
    `SELECT storage_key, original_filename
       FROM photos WHERE event_id = $1 AND id = ANY($2::uuid[])`,
    [eventId, ids],
  );
  // Videos are excluded from the ZIP: one large file would blow the function's
  // memory/duration budget. They stream individually via /api/file instead.
  const photos = rows.filter((p) => !isVideoFile(p.storage_key));
  if (photos.length === 0) {
    return NextResponse.json({ error: "no downloadable photos" }, { status: 404 });
  }

  const archive = new ZipArchive({ store: true });
  (async () => {
    try {
      for (const [i, p] of photos.entries()) {
        const buf = await getObject(p.storage_key);
        // Index prefix keeps duplicate filenames from clobbering each other.
        archive.append(buf, { name: `${String(i + 1).padStart(3, "0")}-${p.original_filename}` });
      }
      await archive.finalize();
    } catch (err) {
      archive.destroy(err instanceof Error ? err : new Error(String(err)));
    }
  })();

  const safeName = event.name.replace(/[^\w-]+/g, "_") || "photos";
  return new Response(Readable.toWeb(archive) as ReadableStream, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${safeName}-photos.zip"`,
      "Cache-Control": "no-store",
    },
  });
}
