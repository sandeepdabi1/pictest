/**
 * Background photo processing. Decoupled from the upload request so that large /
 * high-res batches can't time out: /api/upload only stores the pristine original
 * and inserts a 'pending' row, then this drains the queue (watermarked web copy +
 * face detection), moving each row pending -> processing -> ready | failed.
 *
 * Invoked two ways, both safe to call repeatedly:
 *   - after() on POST /api/upload  (fire-and-forget, runs after the response)
 *   - POST /api/process            (the gallery polls this so progress survives a
 *                                    server restart that interrupts an after() run)
 */
import { query } from "@/lib/db";
import {
  getObject,
  putObject,
  webKeyFor,
  isVideoFile,
  presignDownload,
  storageDriver,
} from "@/lib/storage";
import { detectFaces, detectVideoFaces, toVectorLiteral, type DetectedFace } from "@/lib/ai";
import { makeWebVersion } from "@/lib/watermark";
import { readCapturedAt } from "@/lib/exif";
import { recordWatchHits } from "@/lib/faces";
import { sendWatchNotifications } from "@/lib/notify";

const MAX_ATTEMPTS = 3;

// Per-event in-memory guard: collapse overlapping drains in this process to one.
// Cross-process correctness is handled by FOR UPDATE SKIP LOCKED below.
const inFlight = new Set<string>();

type PendingPhoto = {
  id: string;
  event_id: string;
  storage_key: string;
  original_filename: string;
  event_name: string;
  watermark_url: string | null;
};

/**
 * Process pending photos for an event until none remain or the time budget is
 * spent (kept under the route's maxDuration so the caller never hangs).
 */
export async function processPendingForEvent(
  eventId: string,
  budgetMs = 50_000,
): Promise<number> {
  if (inFlight.has(eventId)) return 0;
  inFlight.add(eventId);
  const deadline = Date.now() + budgetMs;
  let processed = 0;
  const indexed: string[] = [];
  try {
    while (Date.now() < deadline) {
      const photo = await claimNextPending(eventId);
      if (!photo) break;
      await processOne(photo);
      indexed.push(photo.id);
      processed++;
    }
  } finally {
    inFlight.delete(eventId);
  }

  // Anyone watching this gallery for their own face gets the newly indexed
  // photos matched against them. Best-effort throughout: a guest missing a
  // notification is a far smaller failure than an upload appearing to break.
  if (indexed.length > 0) {
    try {
      await recordWatchHits(eventId, indexed);
      await sendWatchNotifications(eventId);
    } catch (err) {
      console.error("watch notification pass failed:", err);
    }
  }
  return processed;
}

/**
 * Atomically grab the oldest pending photo and flip it to 'processing'.
 * FOR UPDATE SKIP LOCKED lets multiple drains (or server instances) run in
 * parallel without ever handing the same photo to two workers.
 */
async function claimNextPending(eventId: string): Promise<PendingPhoto | null> {
  const rows = await query<PendingPhoto>(
    `WITH next AS (
       SELECT id FROM photos
        WHERE event_id = $1 AND status = 'pending' AND deleted_at IS NULL
        ORDER BY uploaded_at
        FOR UPDATE SKIP LOCKED
        LIMIT 1
     )
     UPDATE photos p
        SET status = 'processing'
       FROM next, events e
      WHERE p.id = next.id AND e.id = p.event_id
      RETURNING p.id, p.event_id, p.storage_key, p.original_filename,
                e.name AS event_name, e.watermark_url`,
    [eventId],
  );
  return rows[0] ?? null;
}

async function processOne(photo: PendingPhoto): Promise<void> {
  // Videos: no watermark (sharp is image-only). Faces are detected on sampled
  // frames by the worker, which downloads the clip from a presigned URL so the
  // large file never passes through this function. Best-effort: any failure
  // (worker down/slow, undecodable/HEVC, or the local-disk driver) leaves the
  // video viewable but not selfie-searchable — it never blocks or fails it.
  if (isVideoFile(photo.storage_key)) {
    let faces: DetectedFace[] = [];
    if (storageDriver() === "s3") {
      try {
        const url = await presignDownload(photo.storage_key);
        const det = await detectVideoFaces(url);
        faces = det.faces ?? [];
      } catch (err) {
        console.error(`video face-detect failed for ${photo.original_filename}:`, err);
      }
    }
    await query(
      `UPDATE photos
          SET status = 'ready', indexed = $2, error = NULL,
              web_key = storage_key,
              face_count = $3,
              -- Video carries no EXIF worth reading, but marking it scanned
              -- keeps it out of the backfill's queue forever.
              exif_scanned_at = now()
        WHERE id = $1`,
      [photo.id, faces.length > 0, faces.length],
    );
    // Replace face rows so a retried video doesn't accumulate duplicates.
    await query(`DELETE FROM faces WHERE photo_id = $1`, [photo.id]);
    for (const f of faces) {
      await query(
        `INSERT INTO faces (photo_id, event_id, embedding, bbox, det_score)
         VALUES ($1, $2, $3::vector, $4::jsonb, $5)`,
        [photo.id, photo.event_id, toVectorLiteral(f.embedding), JSON.stringify(f.bbox), f.det_score],
      );
    }
    return;
  }

  let original: Buffer;
  try {
    original = await getObject(photo.storage_key);
  } catch (err) {
    // Can't even read the stored original — retry, then give up.
    await markFailedOrRetry(photo.id, err);
    return;
  }

  // When the shutter actually fired. Read from the pristine original, before
  // any re-encode: makeWebVersion() drops EXIF, so this is the only point the
  // tag is still there. Null (no EXIF) is normal — CAPTURED_AT_* sorting falls
  // back to uploaded_at.
  //
  // The client now splices the original APP1 block back into the compressed
  // copy (lib/compress.ts), so this finds a timestamp on the default upload
  // path too — before that fix it only ever succeeded for "Original quality"
  // uploads, which quietly reduced CAPTURED_AT_* sorting to upload order.
  const capturedAt = await readCapturedAt(original);

  // Web copy (compressed + watermarked) — best-effort; on failure we fall back to
  // serving the original, matching the previous inline behaviour.
  let webKey: string | null = null;
  try {
    const logo = photo.watermark_url
      ? await getObject(photo.watermark_url).catch(() => null)
      : null;
    const web = await makeWebVersion(original, photo.event_name, logo);
    webKey = webKeyFor(photo.storage_key);
    await putObject(webKey, web.buffer);
  } catch (err) {
    console.error(`watermark failed for ${photo.original_filename}:`, err);
  }

  // Face detection — best-effort: a non-image or worker hiccup still leaves the
  // photo viewable, just flagged "no faces" (indexed=false).
  let width: number | null = null;
  let height: number | null = null;
  let faces: DetectedFace[] = [];
  let indexed = false;
  try {
    const det = await detectFaces(original, photo.original_filename);
    width = det.width;
    height = det.height;
    faces = det.faces;
    indexed = true;
  } catch (err) {
    console.error(`detect failed for ${photo.original_filename}:`, err);
  }

  await query(
    `UPDATE photos
        SET status = 'ready', indexed = $2, error = NULL,
            web_key = COALESCE($3, storage_key),
            width = $4, height = $5,
            captured_at = $6,
            -- Denormalised here rather than by trigger: this is the one place
            -- face rows are written, so the count cannot drift from them.
            face_count = $7,
            bytes = COALESCE(bytes, $8),
            -- Stamped whatever the outcome, so "checked, no EXIF" is
            -- distinguishable from "never checked" (the backfill's cursor).
            exif_scanned_at = now()
      WHERE id = $1`,
    [photo.id, indexed, webKey, width, height, capturedAt,
     indexed ? faces.length : 0, original.length],
  );

  if (indexed) {
    // Replace face rows so a retried photo doesn't accumulate duplicates.
    await query(`DELETE FROM faces WHERE photo_id = $1`, [photo.id]);
    for (const f of faces) {
      await query(
        `INSERT INTO faces (photo_id, event_id, embedding, bbox, det_score)
         VALUES ($1, $2, $3::vector, $4::jsonb, $5)`,
        [photo.id, photo.event_id, toVectorLiteral(f.embedding), JSON.stringify(f.bbox), f.det_score],
      );
    }
  }
}

async function markFailedOrRetry(photoId: string, err: unknown): Promise<void> {
  const message = String((err as Error)?.message ?? err).slice(0, 500);
  await query(
    `UPDATE photos
        SET attempts = attempts + 1,
            status = CASE WHEN attempts + 1 >= $2 THEN 'failed' ELSE 'pending' END,
            error = $3
      WHERE id = $1`,
    [photoId, MAX_ATTEMPTS, message],
  );
}
