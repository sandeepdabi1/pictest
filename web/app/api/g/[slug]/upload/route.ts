import { NextRequest, NextResponse, after } from "next/server";
import { query } from "@/lib/db";
import { makeKey, putObject } from "@/lib/storage";
import { getCurrentUser } from "@/lib/auth";
import { processPendingForEvent } from "@/lib/process";
import { rateLimit, clientIp } from "@/lib/ratelimit";

export const runtime = "nodejs";
export const maxDuration = 60;

// Guests upload from phones — a handful of already-compressed frames per request,
// not 100GB albums — so this reuses the simple multipart path (no presign dance).
const MAX_FILES = 30;
const MAX_BYTES = 30 * 1024 * 1024; // per file, after browser-side compression

/**
 * Guest photo contribution. Scoped by the event's share slug — the slug IS the
 * capability, exactly like the read-only guest gallery at /g/<slug>. Only works
 * when the owner has enabled `allow_guest_uploads`; otherwise 403.
 *
 * Files land as 'pending' and are watermarked + face-indexed by the same
 * background pass as owner uploads (lib/process.ts), so a guest's photo is
 * searchable by selfie just like the photographer's. If the visitor has a guest
 * session (name captured on the page), we attribute via `uploaded_by`.
 *
 * Multipart body: files[] (+ optional paths[]), keyed to the event by the slug.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;

  const [event] = await query<{ id: string; allow_guest_uploads: boolean }>(
    `SELECT id, allow_guest_uploads FROM events WHERE share_slug = $1`,
    [slug],
  );
  if (!event) return NextResponse.json({ error: "event not found" }, { status: 404 });
  if (!event.allow_guest_uploads) {
    return NextResponse.json({ error: "guest uploads are off for this event" }, { status: 403 });
  }

  // Abuse guard: cap how fast one visitor can push contributions. DB-backed so it
  // holds across serverless instances (see lib/ratelimit).
  const ip = clientIp(req);
  const withinLimit = await rateLimit(`guest-upload:${event.id}:${ip}`, 40, 600);
  if (!withinLimit) {
    return NextResponse.json({ error: "too many uploads — try again shortly" }, { status: 429 });
  }

  // Optional attribution: set only when the visitor introduced themselves (guest
  // session). Anonymous uploads are still allowed, recorded as uploaded_by = NULL.
  const user = await getCurrentUser();
  const uploadedBy = user?.id ?? null;

  const form = await req.formData();
  const files = form.getAll("files").filter((f): f is File => f instanceof File);
  if (files.length === 0) {
    return NextResponse.json({ error: "no files" }, { status: 400 });
  }
  if (files.length > MAX_FILES) {
    return NextResponse.json({ error: `max ${MAX_FILES} photos per upload` }, { status: 400 });
  }
  const paths = form.getAll("paths").map((p) => p.toString());

  const results: { filename: string; photo_id: string }[] = [];
  let skipped = 0;
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    // Only accept images, and reject anything implausibly large for a phone photo.
    if (!file.type.startsWith("image/") || file.size > MAX_BYTES) {
      skipped++;
      continue;
    }
    const buf = Buffer.from(await file.arrayBuffer());
    const key = makeKey(event.id, file.name);
    await putObject(key, buf);

    const [photo] = await query<{ id: string }>(
      `INSERT INTO photos (event_id, original_filename, relative_path, storage_key, status, uploaded_by)
       VALUES ($1, $2, $3, $4, 'pending', $5)
       RETURNING id`,
      [event.id, file.name, paths[i] || null, key, uploadedBy],
    );
    results.push({ filename: file.name, photo_id: photo.id });
  }

  if (results.length === 0) {
    return NextResponse.json({ error: "no valid images", skipped }, { status: 400 });
  }

  // Watermark + face-index in the background — same drain as owner uploads.
  after(async () => {
    try {
      await processPendingForEvent(event.id);
    } catch (err) {
      console.error("background processing failed:", err);
    }
  });

  return NextResponse.json({ uploaded: results.length, skipped, results }, { status: 201 });
}
