import { NextRequest, NextResponse, after } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { objectExists } from "@/lib/storage";
import { processPendingForEvent } from "@/lib/process";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Step 2 of direct-to-S3 upload: after the browser has PUT files straight to S3,
 * it calls this with the keys to register a 'pending' photo row for each, then
 * background processing (watermark + face detection) runs exactly as for the
 * classic upload path.
 *
 * Body: { eventId, photos: [{ name, key, relativePath? }] }
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || user.role !== "photographer") {
    return NextResponse.json({ error: "photographer login required" }, { status: 401 });
  }
  const body = await req.json().catch(() => ({}));
  const eventId = body.eventId?.toString();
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

  const photos = Array.isArray(body.photos) ? body.photos : [];
  const results: { name: string; photo_id: string }[] = [];
  let skipped = 0;
  let duplicates = 0;

  for (const p of photos) {
    const key = (p?.key ?? "").toString();
    const name = (p?.name ?? "file").toString();
    const relativePath = p?.relativePath ? p.relativePath.toString() : null;
    // Digest of the source file, computed in the browser before any re-encode.
    // Validated here rather than trusted: it becomes a unique key.
    const hash =
      typeof p?.hash === "string" && /^[a-f0-9]{64}$/.test(p.hash) ? p.hash : null;
    const highRes = p?.highRes === true;
    const bytes = Number.isFinite(p?.bytes) ? Math.trunc(p.bytes) : null;

    // Security: only accept keys this event owns (presign mints "<eventId>/…"),
    // so a photographer can't register objects outside their own event.
    if (!key.startsWith(`${eventId}/`)) {
      skipped++;
      continue;
    }
    // Confirm the object really landed before recording it.
    if (!(await objectExists(key))) {
      skipped++;
      continue;
    }

    // ON CONFLICT DO NOTHING against the partial unique index closes the race
    // the presign check cannot: two tabs uploading the same folder both pass
    // the "do we have it?" question before either has inserted. The index is
    // the only thing that can arbitrate, so let it.
    const [photo] = await query<{ id: string }>(
      `INSERT INTO photos (event_id, original_filename, relative_path, storage_key,
                           status, content_hash, high_res, bytes)
       VALUES ($1, $2, $3, $4, 'pending', $5, $6, $7)
       ON CONFLICT (event_id, content_hash)
         WHERE content_hash IS NOT NULL AND deleted_at IS NULL
         DO NOTHING
       RETURNING id`,
      [eventId, name, relativePath, key, hash, highRes, bytes],
    );
    if (!photo) {
      duplicates++; // another writer got there first
      continue;
    }
    results.push({ name, photo_id: photo.id });
  }

  // Drain the queue after responding — doesn't block the client.
  after(async () => {
    try {
      await processPendingForEvent(eventId);
    } catch (err) {
      console.error("background processing failed:", err);
    }
  });

  return NextResponse.json(
    { registered: results.length, skipped, duplicates, results },
    { status: 201 },
  );
}
