import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import {
  abortMultipart,
  createMultipart,
  makeKey,
  storageDriver,
  MULTIPART_THRESHOLD,
  MAX_PARTS,
  PART_SIZE,
} from "@/lib/storage";
import { uploadedPartNumbers } from "@/lib/multipart";
import { consumeQuota, QuotaExceeded } from "@/lib/quota";

export const runtime = "nodejs";

/**
 * Begin — or pick back up — a resumable upload for one large file.
 *
 * This is the endpoint that makes a dropped connection a hiccup instead of a
 * restart. The browser hashes the file it was handed and asks for a session;
 * if one is already in flight for that exact file in that event, it gets the
 * same upload id back plus the list of parts the bucket already holds, and
 * uploads only what is missing. A 4GB album that died at 90% resumes at 90%.
 *
 * Body:  { eventId, name, bytes, hash?, relativePath?, highRes? }
 * Reply: { key, sessionId, uploadId, partSize, parts, uploaded[], resumed }
 *        or { multipart: false } when the file is small enough that a single
 *        PUT is cheaper than negotiating about it.
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "login required" }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  const eventId = body.eventId?.toString();
  const name = (body.name ?? "file").toString();
  const bytes = Number(body.bytes);
  if (!eventId || !Number.isFinite(bytes) || bytes <= 0) {
    return NextResponse.json({ error: "eventId and bytes are required" }, { status: 400 });
  }

  const [event] = await query<{ id: string; photographer_id: string }>(
    `SELECT id, photographer_id FROM events WHERE id = $1`,
    [eventId],
  );
  if (!event) return NextResponse.json({ error: "event not found" }, { status: 404 });
  if (event.photographer_id !== user.id) {
    return NextResponse.json({ error: "not your event" }, { status: 403 });
  }

  // Multipart only exists on S3. The local driver has no equivalent, and a
  // small file does not benefit from one either.
  if (storageDriver() !== "s3" || bytes < MULTIPART_THRESHOLD) {
    return NextResponse.json({ multipart: false });
  }

  const hash =
    typeof body.hash === "string" && /^[a-f0-9]{64}$/.test(body.hash) ? body.hash : null;
  const relativePath = body.relativePath ? body.relativePath.toString() : null;
  const highRes = body.highRes === true;

  // Already in this event? Say so before allocating anything — the file need
  // never leave the machine.
  if (hash) {
    const [dupe] = await query<{ id: string }>(
      `SELECT id FROM photos
        WHERE event_id = $1 AND content_hash = $2 AND deleted_at IS NULL LIMIT 1`,
      [eventId, hash],
    );
    if (dupe) return NextResponse.json({ duplicate: true });
  }

  // Resume path: an active session for this exact file in this event.
  if (hash) {
    const [existing] = await query<{
      id: string;
      storage_key: string;
      upload_id: string;
      part_size: number;
    }>(
      `SELECT id, storage_key, upload_id, part_size FROM upload_sessions
        WHERE event_id = $1 AND content_hash = $2 AND status = 'active'`,
      [eventId, hash],
    );
    if (existing) {
      const uploaded = await uploadedPartNumbers(existing);
      await query(`UPDATE upload_sessions SET last_active_at = now() WHERE id = $1`, [
        existing.id,
      ]);
      return NextResponse.json({
        multipart: true,
        resumed: true,
        sessionId: existing.id,
        key: existing.storage_key,
        uploadId: existing.upload_id,
        partSize: existing.part_size,
        parts: Math.ceil(bytes / existing.part_size),
        uploaded,
      });
    }
  }

  // A file big enough to need more parts than S3 allows cannot be uploaded
  // this way at all. At 8MB parts that is 80GB, so this is a guard against
  // nonsense rather than a real ceiling.
  const parts = Math.ceil(bytes / PART_SIZE);
  if (parts > MAX_PARTS) {
    return NextResponse.json({ error: "file too large" }, { status: 413 });
  }

  // Charged once, at the start. A resumed upload does not pay again — it is
  // the same photo, and charging per attempt would penalise exactly the bad
  // connections this feature exists to help.
  try {
    await consumeQuota(user.id, user.role, "uploads", 1);
  } catch (err) {
    if (err instanceof QuotaExceeded) {
      return NextResponse.json({ error: err.message, quota: err.kind }, { status: 429 });
    }
    throw err;
  }

  const key = makeKey(eventId, name);
  const uploadId = await createMultipart(key);

  // ON CONFLICT covers two tabs starting the same file at once: the loser
  // adopts the winner's session instead of creating a second multipart upload
  // whose parts would be billed and never completed.
  const [session] = await query<{ id: string; upload_id: string; storage_key: string }>(
    `INSERT INTO upload_sessions
       (event_id, user_id, storage_key, upload_id, content_hash,
        original_filename, relative_path, total_bytes, part_size, high_res)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (event_id, content_hash) WHERE status = 'active' AND content_hash IS NOT NULL
       DO UPDATE SET last_active_at = now()
     RETURNING id, upload_id, storage_key`,
    [
      eventId,
      user.id,
      key,
      uploadId,
      hash,
      name,
      relativePath,
      Math.trunc(bytes),
      PART_SIZE,
      highRes,
    ],
  );

  // The conflict fired: our freshly created multipart upload is now unreferenced
  // and would accrue storage forever, so let it go and use the winner's.
  if (session.upload_id !== uploadId) {
    await abortMultipart(key, uploadId).catch(() => {});
    const uploaded = await uploadedPartNumbers(session);
    return NextResponse.json({
      multipart: true,
      resumed: true,
      sessionId: session.id,
      key: session.storage_key,
      uploadId: session.upload_id,
      partSize: PART_SIZE,
      parts,
      uploaded,
    });
  }

  return NextResponse.json({
    multipart: true,
    resumed: false,
    sessionId: session.id,
    key,
    uploadId,
    partSize: PART_SIZE,
    parts,
    uploaded: [] as number[],
  });
}
