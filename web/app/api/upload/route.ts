import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { makeKey, putObject, getObject, webKeyFor } from "@/lib/storage";
import { detectFaces, toVectorLiteral } from "@/lib/ai";
import { makeWebVersion } from "@/lib/watermark";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Multipart upload: one or more files + eventId.
 * For each file: store original -> detect faces -> insert photo + face vectors.
 * `relative_path` (from webkitdirectory) preserves the one-shot folder hierarchy.
 */
export async function POST(req: NextRequest) {
  const form = await req.formData();
  const eventId = form.get("eventId")?.toString();
  if (!eventId) {
    return NextResponse.json({ error: "eventId is required" }, { status: 400 });
  }
  const [event] = await query<{ id: string; name: string; watermark_url: string | null }>(
    `SELECT id, name, watermark_url FROM events WHERE id = $1`,
    [eventId],
  );
  if (!event) return NextResponse.json({ error: "event not found" }, { status: 404 });

  // Optional per-event logo (stored as a local key) for the watermark overlay.
  let logo: Buffer | null = null;
  if (event.watermark_url) {
    logo = await getObject(event.watermark_url).catch(() => null);
  }

  const files = form.getAll("files").filter((f): f is File => f instanceof File);
  if (files.length === 0) {
    return NextResponse.json({ error: "no files" }, { status: 400 });
  }
  // Parallel arrays of relative paths (optional, from directory uploads).
  const paths = form.getAll("paths").map((p) => p.toString());

  const results: { filename: string; photo_id: string; faces: number }[] = [];

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const buf = Buffer.from(await file.arrayBuffer());
    const relativePath = paths[i] || null;
    const key = makeKey(eventId, file.name);

    // Path A — preserve the pristine original (zero-loss).
    await putObject(key, buf);

    // Path B — compressed + watermarked web copy that clients actually see.
    // Best-effort: a non-image (or Sharp failure) falls back to serving the original.
    let webKey = key;
    try {
      const web = await makeWebVersion(buf, event.name, logo);
      webKey = webKeyFor(key);
      await putObject(webKey, web.buffer);
    } catch (err) {
      console.error(`watermark failed for ${file.name}:`, err);
    }

    // Detect faces (best-effort: a non-image or detection error still stores the photo).
    let width: number | null = null;
    let height: number | null = null;
    let faces: { embedding: number[]; bbox: number[]; det_score: number }[] = [];
    let indexed = false;
    try {
      const det = await detectFaces(buf, file.name);
      width = det.width;
      height = det.height;
      faces = det.faces;
      indexed = true;
    } catch (err) {
      console.error(`detect failed for ${file.name}:`, err);
    }

    const [photo] = await query<{ id: string }>(
      `INSERT INTO photos
         (event_id, original_filename, relative_path, storage_key, web_key, width, height, indexed)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`,
      [eventId, file.name, relativePath, key, webKey, width, height, indexed],
    );

    for (const f of faces) {
      await query(
        `INSERT INTO faces (photo_id, event_id, embedding, bbox, det_score)
         VALUES ($1, $2, $3::vector, $4::jsonb, $5)`,
        [photo.id, eventId, toVectorLiteral(f.embedding), JSON.stringify(f.bbox), f.det_score],
      );
    }

    results.push({ filename: file.name, photo_id: photo.id, faces: faces.length });
  }

  return NextResponse.json({ uploaded: results.length, results }, { status: 201 });
}
