import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { makeKey, presignUpload, storageDriver } from "@/lib/storage";
import { consumeQuota, refundQuota, QuotaExceeded } from "@/lib/quota";

export const runtime = "nodejs";

const MAX_FILES_PER_REQUEST = 100;

/**
 * Step 1 of direct-to-S3 upload: hand the browser a presigned PUT URL per file so
 * it can upload straight to S3 (bypassing this server — the path that scales to
 * 20–100GB albums). On the local-disk driver there's no S3 to target, so we reply
 * { direct: false } and the client falls back to the classic /api/upload route.
 *
 * Body: { eventId, files: [{ name }] }
 * Reply: { direct: true, uploads: [{ name, key, url }] }  (same order as input)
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

  if (storageDriver() !== "s3") {
    return NextResponse.json({ direct: false });
  }

  const files = Array.isArray(body.files) ? body.files : [];
  if (files.length === 0) {
    return NextResponse.json({ error: "no files" }, { status: 400 });
  }
  if (files.length > MAX_FILES_PER_REQUEST) {
    return NextResponse.json(
      { error: `max ${MAX_FILES_PER_REQUEST} files per request` },
      { status: 400 },
    );
  }

  // Duplicate detection happens HERE, before a byte moves. The browser hashes
  // each source file and sends the digest with the presign request; anything we
  // already hold gets no URL and is never uploaded. Doing it later — at process
  // time, where the server does see the bytes — would mean paying the upload
  // and the storage first and only then noticing, which is exactly the bill
  // this is meant to avoid. Re-dragging a 400-photo folder becomes one cheap
  // round trip.
  const hashes = files
    .map((f: { hash?: string }) => (typeof f?.hash === "string" ? f.hash : null))
    .filter((h: string | null): h is string => !!h && /^[a-f0-9]{64}$/.test(h));

  const known = new Set<string>();
  if (hashes.length > 0) {
    const rows = await query<{ content_hash: string }>(
      // Scoped to this event and to live rows, matching the partial unique
      // index: the same frame legitimately belongs to two weddings, and a
      // trashed photo should not block re-uploading the file.
      `SELECT DISTINCT content_hash FROM photos
        WHERE event_id = $1 AND deleted_at IS NULL AND content_hash = ANY($2::text[])`,
      [eventId, hashes],
    );
    rows.forEach((r) => known.add(r.content_hash));
  }

  // A batch can also contain the same file twice (nested folders, or a copy
  // sitting alongside the original). Collapse those to one upload too.
  const seenInBatch = new Set<string>();

  // Reserve before minting URLs — a presigned URL is permission to write, so
  // the ceiling has to be applied at the moment it is handed out rather than
  // after the bytes have already landed. Duplicates are refunded below, since
  // they never move anything.
  const willUpload = files.filter((f: { hash?: string }) => {
    const h = typeof f?.hash === "string" ? f.hash : null;
    return !h || !known.has(h);
  }).length;

  try {
    await consumeQuota(user.id, user.role, "uploads", willUpload);
  } catch (err) {
    if (err instanceof QuotaExceeded) {
      return NextResponse.json(
        { error: err.message, quota: err.kind, limit: err.limit },
        { status: 429 },
      );
    }
    throw err;
  }

  const uploads = await Promise.all(
    files.map(async (f: { name?: string; hash?: string }) => {
      const name = (f?.name ?? "file").toString();
      const hash = typeof f?.hash === "string" ? f.hash : null;

      if (hash && (known.has(hash) || seenInBatch.has(hash))) {
        return { name, hash, duplicate: true as const };
      }
      if (hash) seenInBatch.add(hash);

      const key = makeKey(eventId, name); // always under "<eventId>/", verified on complete
      const url = await presignUpload(key);
      return { name, key, url, hash, duplicate: false as const };
    }),
  );

  // Within-batch duplicates were reserved above but get no URL, so give those
  // slots back. Without this, re-dragging a folder full of copies would spend
  // the day's allowance on files that never leave the machine.
  const collapsed = uploads.filter((u) => u.duplicate).length;
  const refundable = collapsed - (files.length - willUpload);
  if (refundable > 0) await refundQuota(user.id, "uploads", refundable);

  return NextResponse.json({
    direct: true,
    uploads,
    skipped: collapsed,
  });
}
