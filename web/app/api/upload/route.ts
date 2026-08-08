import { NextRequest, NextResponse, after } from "next/server";
import { query } from "@/lib/db";
import { makeKey, putObject } from "@/lib/storage";
import { getCurrentUser } from "@/lib/auth";
import { processPendingForEvent } from "@/lib/process";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Multipart upload: one or more files + eventId.
 *
 * This only stores the pristine original and records a 'pending' photo row, then
 * returns immediately — so even large/high-res batches finish fast and never hit
 * the request timeout that surfaced as "TypeError: Load failed". The heavy work
 * (watermarked web copy + face detection) runs in the background via process.ts,
 * kicked off here with after() and also drained by the gallery polling /api/process.
 *
 * `relative_path` (from webkitdirectory) preserves the one-shot folder hierarchy.
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || user.role !== "photographer") {
    return NextResponse.json({ error: "photographer login required" }, { status: 401 });
  }
  const form = await req.formData();
  const eventId = form.get("eventId")?.toString();
  if (!eventId) {
    return NextResponse.json({ error: "eventId is required" }, { status: 400 });
  }
  const [event] = await query<{ id: string; photographer_id: string }>(
    `SELECT id, photographer_id FROM events WHERE id = $1`,
    [eventId],
  );
  if (!event) return NextResponse.json({ error: "event not found" }, { status: 404 });
  if (event.photographer_id !== user.id) {
    return NextResponse.json({ error: "not your event" }, { status: 403 });
  }

  const files = form.getAll("files").filter((f): f is File => f instanceof File);
  if (files.length === 0) {
    return NextResponse.json({ error: "no files" }, { status: 400 });
  }
  // Parallel arrays of relative paths (optional, from directory uploads).
  const paths = form.getAll("paths").map((p) => p.toString());
  // Parallel arrays of source-file digests and the high-res flag, so this
  // fallback path records the same ingest metadata as the direct-to-S3 one.
  const hashes = form.getAll("hashes").map((h) => h.toString());
  const highRes = form.get("highRes")?.toString() === "true";

  const results: { filename: string; photo_id: string }[] = [];
  let duplicates = 0;
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const buf = Buffer.from(await file.arrayBuffer());
    const key = makeKey(eventId, file.name);

    // Persist the pristine original (zero-loss); processing happens later.
    await putObject(key, buf);

    const hash = /^[a-f0-9]{64}$/.test(hashes[i] ?? "") ? hashes[i] : null;
    const [photo] = await query<{ id: string }>(
      `INSERT INTO photos (event_id, original_filename, relative_path, storage_key,
                           status, content_hash, high_res, bytes)
       VALUES ($1, $2, $3, $4, 'pending', $5, $6, $7)
       ON CONFLICT (event_id, content_hash)
         WHERE content_hash IS NOT NULL AND deleted_at IS NULL
         DO NOTHING
       RETURNING id`,
      [eventId, file.name, paths[i] || null, key, hash, highRes, buf.length],
    );
    if (!photo) {
      duplicates++;
      continue;
    }
    results.push({ filename: file.name, photo_id: photo.id });
  }

  // Drain the queue after the response is sent — doesn't block the upload.
  after(async () => {
    try {
      await processPendingForEvent(eventId);
    } catch (err) {
      console.error("background processing failed:", err);
    }
  });

  return NextResponse.json(
    { uploaded: results.length, duplicates, results },
    { status: 201 },
  );
}
