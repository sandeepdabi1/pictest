import { NextRequest, NextResponse, after } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { completeMultipart, listParts } from "@/lib/storage";
import { loadSession, partCount } from "@/lib/multipart";
import { consumeBytes, QuotaExceeded } from "@/lib/quota";
import { processPendingForEvent } from "@/lib/process";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Assemble the parts and register the photo.
 *
 * The part manifest comes from ListParts rather than from the client. The
 * client knows which parts it *believes* it uploaded; the bucket knows which
 * ones actually exist and what their ETags are. Trusting the client here would
 * mean a manifest that disagrees with reality gets a 400 from the provider —
 * and, worse, that a retry after a partial failure completes an object with a
 * hole in it.
 *
 * Body: { sessionId }
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "login required" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const session = await loadSession((body.sessionId ?? "").toString(), user.id);
  if (!session) return NextResponse.json({ error: "session not found" }, { status: 404 });

  // Already finished: a client whose success response was lost will retry, and
  // that retry must be a no-op rather than a second CompleteMultipartUpload
  // against an upload id the provider has already discarded.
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

  const parts = await listParts(session.storage_key, session.upload_id);
  if (parts.length === 0) {
    return NextResponse.json({ error: "no parts uploaded" }, { status: 409 });
  }

  // Refuse to assemble an object with a gap in it. S3 will happily complete a
  // manifest of parts 1,2,4 and produce a corrupt file — a JPEG missing its
  // middle, which decodes far enough to make a thumbnail and fails on full
  // view. Better to fail loudly here and let the client upload part 3.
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
  // Charged on completion, not on start: the byte ceiling should reflect what
  // actually reached the bucket, and an abandoned upload should not count.
  try {
    await consumeBytes(user.id, user.role, total);
  } catch (err) {
    // The object exists at this point — refusing to register it would strand
    // it exactly like the orphans. Record it, and let the count-based quota
    // stop the *next* one.
    if (!(err instanceof QuotaExceeded)) throw err;
  }

  const [photo] = await query<{ id: string }>(
    `INSERT INTO photos (event_id, original_filename, relative_path, storage_key,
                         status, content_hash, high_res, bytes)
     VALUES ($1, $2, $3, $4, 'pending', $5, $6, $7)
     ON CONFLICT (event_id, content_hash)
       WHERE content_hash IS NOT NULL AND deleted_at IS NULL
       DO NOTHING
     RETURNING id`,
    [
      session.event_id,
      session.original_filename,
      session.relative_path,
      session.storage_key,
      session.content_hash,
      session.high_res,
      total,
    ],
  );

  await query(`UPDATE upload_sessions SET status = 'completed' WHERE id = $1`, [
    session.id,
  ]);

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
