import { NextRequest, NextResponse, after } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import {
  abortMultipart,
  completeMultipart,
  createMultipart,
  listParts,
  makeKey,
  presignPart,
  storageDriver,
  MULTIPART_THRESHOLD,
  MAX_PARTS,
  PART_SIZE,
} from "@/lib/storage";
import { loadSession, partCount, uploadedPartNumbers } from "@/lib/multipart";
import { consumeQuota, consumeBytes, refundQuota, QuotaExceeded } from "@/lib/quota";
import { processPendingForEvent } from "@/lib/process";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Resumable uploads — all four steps behind one endpoint, dispatched on
 * `action`: start, sign, finish, abort.
 *
 * One file rather than four sibling routes because Vercel's Hobby plan caps a
 * deployment at 12 serverless functions and Next.js bills each route file
 * toward that. Four endpoints that share a session lookup, an owner check and
 * an error vocabulary are a reasonable thing to fold together; four *unrelated*
 * endpoints would not be.
 *
 * The flow this serves: the browser hashes a large file and asks to start. If
 * an upload for that exact file is already in flight it gets the same upload id
 * back plus the parts the bucket already holds, and sends only what is missing.
 * A dropped connection then costs the part in flight, not the whole transfer.
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "login required" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  switch ((body.action ?? "").toString()) {
    case "start":
      return start(user, body);
    case "sign":
      return sign(user, body);
    case "finish":
      return finish(user, body);
    case "abort":
      return abort(user, body);
    default:
      return NextResponse.json(
        { error: "action must be start, sign, finish or abort" },
        { status: 400 },
      );
  }
}

type User = { id: string; role: string };

/* ---- start: create or resume -------------------------------------------- */

async function start(user: User, body: Record<string, unknown>) {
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

  // Multipart only exists on S3, and a small file gains nothing from it.
  if (storageDriver() !== "s3" || bytes < MULTIPART_THRESHOLD) {
    return NextResponse.json({ multipart: false });
  }

  const hash =
    typeof body.hash === "string" && /^[a-f0-9]{64}$/.test(body.hash) ? body.hash : null;
  const relativePath = body.relativePath ? body.relativePath.toString() : null;
  const highRes = body.highRes === true;

  // Already here? Say so before allocating anything — the bytes need never
  // leave the machine.
  if (hash) {
    const [dupe] = await query<{ id: string }>(
      `SELECT id FROM photos
        WHERE event_id = $1 AND content_hash = $2 AND deleted_at IS NULL LIMIT 1`,
      [eventId, hash],
    );
    if (dupe) return NextResponse.json({ duplicate: true });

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

  const parts = Math.ceil(bytes / PART_SIZE);
  if (parts > MAX_PARTS) {
    return NextResponse.json({ error: "file too large" }, { status: 413 });
  }

  // Charged once, at the start. A resumed upload does not pay again — it is the
  // same photo, and charging per attempt would penalise exactly the bad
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
  // adopts the winner's session rather than creating a second multipart upload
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
      eventId, user.id, key, uploadId, hash, name, relativePath,
      Math.trunc(bytes), PART_SIZE, highRes,
    ],
  );

  // The conflict fired: our freshly created upload is unreferenced and would
  // accrue storage forever, so let it go and use the winner's.
  if (session.upload_id !== uploadId) {
    await abortMultipart(key, uploadId).catch(() => {});
    await refundQuota(user.id, "uploads", 1);
    return NextResponse.json({
      multipart: true,
      resumed: true,
      sessionId: session.id,
      key: session.storage_key,
      uploadId: session.upload_id,
      partSize: PART_SIZE,
      parts,
      uploaded: await uploadedPartNumbers(session),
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

/* ---- sign: presigned PUT URLs for a window of parts ---------------------- */

/** Signed in batches — a 4GB file is 500 parts, and a signature lasts an hour. */
const MAX_PARTS_PER_REQUEST = 100;

async function sign(user: User, body: Record<string, unknown>) {
  const session = await loadSession((body.sessionId ?? "").toString(), user.id);
  if (!session) return NextResponse.json({ error: "session not found" }, { status: 404 });
  if (session.status !== "active") {
    return NextResponse.json({ error: `session is ${session.status}` }, { status: 409 });
  }

  const requested = Array.isArray(body.partNumbers) ? body.partNumbers : [];
  const partNumbers = requested
    .map((n: unknown) => Number(n))
    // S3 part numbers are 1-based and cap at 10,000. Filtering rather than
    // erroring keeps a client bug from failing an otherwise fine upload.
    .filter((n: number) => Number.isInteger(n) && n >= 1 && n <= 10_000)
    .slice(0, MAX_PARTS_PER_REQUEST);

  if (partNumbers.length === 0) {
    return NextResponse.json({ error: "no valid part numbers" }, { status: 400 });
  }

  const urls = await Promise.all(
    partNumbers.map(async (partNumber: number) => ({
      partNumber,
      url: await presignPart(session.storage_key, session.upload_id, partNumber),
    })),
  );

  await query(`UPDATE upload_sessions SET last_active_at = now() WHERE id = $1`, [session.id]);
  return NextResponse.json({ urls });
}

/* ---- finish: assemble and register --------------------------------------- */

async function finish(user: User, body: Record<string, unknown>) {
  const session = await loadSession((body.sessionId ?? "").toString(), user.id);
  if (!session) return NextResponse.json({ error: "session not found" }, { status: 404 });

  // A client whose success response was lost will retry; that retry must be a
  // no-op, not a second complete against an upload id the provider has dropped.
  if (session.status === "completed") {
    const [photo] = await query<{ id: string }>(
      `SELECT id FROM photos WHERE event_id = $1 AND storage_key = $2 AND deleted_at IS NULL`,
      [session.event_id, session.storage_key],
    );
    return NextResponse.json({ ok: true, alreadyCompleted: true, photoId: photo?.id ?? null });
  }
  if (session.status !== "active") {
    return NextResponse.json({ error: `session is ${session.status}` }, { status: 409 });
  }

  // The manifest comes from the bucket, not the client: the client knows which
  // parts it believes it sent, the bucket knows which exist and their ETags.
  const parts = await listParts(session.storage_key, session.upload_id);
  if (parts.length === 0) {
    return NextResponse.json({ error: "no parts uploaded" }, { status: 409 });
  }

  // Refuse to assemble an object with a gap. S3 will happily complete parts
  // 1,2,4 and produce a JPEG missing its middle — which thumbnails fine and
  // fails on full view, the worst kind of failure.
  const expected = session.total_bytes
    ? partCount(Number(session.total_bytes), session.part_size)
    : parts.length;
  const have = new Set(parts.map((p) => p.PartNumber));
  const missing: number[] = [];
  for (let i = 1; i <= expected; i++) if (!have.has(i)) missing.push(i);
  if (missing.length > 0) {
    return NextResponse.json(
      { error: "upload incomplete", missing: missing.slice(0, 100) },
      { status: 409 },
    );
  }

  await completeMultipart(session.storage_key, session.upload_id, parts);
  const total = parts.reduce((s, p) => s + (p.Size ?? 0), 0);

  try {
    await consumeBytes(user.id, user.role, total);
  } catch (err) {
    // The object exists now — refusing to register it would strand it exactly
    // like the orphans. Record it, and let the count quota stop the next one.
    if (!(err instanceof QuotaExceeded)) throw err;
  }

  const [photo] = await query<{ id: string }>(
    `INSERT INTO photos (event_id, original_filename, relative_path, storage_key,
                         status, content_hash, high_res, bytes)
     VALUES ($1,$2,$3,$4,'pending',$5,$6,$7)
     ON CONFLICT (event_id, content_hash)
       WHERE content_hash IS NOT NULL AND deleted_at IS NULL
       DO NOTHING
     RETURNING id`,
    [
      session.event_id, session.original_filename, session.relative_path,
      session.storage_key, session.content_hash, session.high_res, total,
    ],
  );

  await query(`UPDATE upload_sessions SET status = 'completed' WHERE id = $1`, [session.id]);

  if (photo) {
    after(async () => {
      try {
        await processPendingForEvent(session.event_id);
      } catch (err) {
        console.error("background processing failed:", err);
      }
    });
  }

  return NextResponse.json(
    { ok: true, photoId: photo?.id ?? null, duplicate: !photo, bytes: total },
    { status: 201 },
  );
}

/* ---- abort: release the parts -------------------------------------------- */

async function abort(user: User, body: Record<string, unknown>) {
  const session = await loadSession((body.sessionId ?? "").toString(), user.id);
  // An abort arriving twice, or after completion, is a success from the
  // client's point of view.
  if (!session || session.status !== "active") return NextResponse.json({ ok: true });

  try {
    await abortMultipart(session.storage_key, session.upload_id);
  } catch {
    /* provider already dropped it; the row still needs closing */
  }
  await query(`UPDATE upload_sessions SET status = 'aborted' WHERE id = $1`, [session.id]);

  // The slot was reserved at start; a cancelled upload should not spend it, or
  // a flaky connection would eat the day's allowance without uploading.
  await refundQuota(user.id, "uploads", 1);
  return NextResponse.json({ ok: true });
}
