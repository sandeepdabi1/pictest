import { NextRequest, NextResponse, after } from "next/server";
import crypto from "crypto";
import { query } from "@/lib/db";
import { makeKey, putObject } from "@/lib/storage";
import { getCurrentUser } from "@/lib/auth";
import { identifyToken } from "@/lib/apitoken";
import { consumeQuota, consumeBytes, QuotaExceeded } from "@/lib/quota";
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
 *
 * Also serves the desktop watch folder, which authenticates with a bearer token
 * instead of a cookie. Same work — receive files, store originals, register
 * rows — so it is the same handler rather than a near-copy that would drift.
 * Only the credential differs, and the token carries an event scope the cookie
 * does not.
 */
export async function POST(req: NextRequest) {
  // Cookie first: a browser request that happens to carry a stray Authorization
  // header is still the person sitting there.
  const session = await getCurrentUser();
  const token = session ? null : await identifyToken(req.headers.get("authorization"));
  const user = session ?? (token ? { id: token.userId, role: token.role } : null);
  if (!user || user.role !== "photographer") {
    return NextResponse.json(
      { error: session ? "photographer login required" : "invalid or missing API token" },
      { status: 401 },
    );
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
  // A token pinned to one event may not write into another, even one the same
  // account owns. That scoping is what makes it safe to leave on a laptop at a
  // venue.
  if (token?.eventId && token.eventId !== eventId) {
    return NextResponse.json({ error: "this token is scoped to another event" }, { status: 403 });
  }

  // The watcher posts one frame at a time and names the field "file"; the
  // browser posts a batch as "files".
  const files = [...form.getAll("files"), ...form.getAll("file")].filter(
    (f): f is File => f instanceof File,
  );
  if (files.length === 0) {
    return NextResponse.json({ error: "no files" }, { status: 400 });
  }
  // Parallel arrays of relative paths (optional, from directory uploads).
  const paths = form.getAll("paths").map((p) => p.toString());
  // Parallel arrays of source-file digests and the high-res flag, so this
  // fallback path records the same ingest metadata as the direct-to-S3 one.
  const hashes = form.getAll("hashes").map((h) => h.toString());
  const highRes = form.get("highRes")?.toString() === "true";

  try {
    await consumeQuota(user.id, user.role, "uploads", files.length);
  } catch (err) {
    if (err instanceof QuotaExceeded) {
      return NextResponse.json({ error: err.message }, { status: 429 });
    }
    throw err;
  }

  // Set for the watcher so an imported photo is distinguishable from a
  // hand-uploaded one; null (the default) means a browser upload.
  const source = token ? "watch" : null;
  const folderId = form.get("folderId")?.toString() || null;

  const results: { filename: string; photo_id: string }[] = [];
  let duplicates = 0;
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const buf = Buffer.from(await file.arrayBuffer());
    const key = makeKey(eventId, file.name);

    // Persist the pristine original (zero-loss); processing happens later.
    await putObject(key, buf);

    // The browser sends a digest it computed before compressing. The watcher
    // sends none worth trusting, so hash the real bytes here — this side has
    // them anyway.
    const hash = /^[a-f0-9]{64}$/.test(hashes[i] ?? "")
      ? hashes[i]
      : token
        ? crypto.createHash("sha256").update(buf).digest("hex")
        : null;
    await consumeBytes(user.id, user.role, buf.length).catch(() => {});
    const [photo] = await query<{ id: string }>(
      `INSERT INTO photos (event_id, folder_id, original_filename, relative_path,
                           storage_key, status, content_hash, high_res, bytes, source)
       VALUES ($1, $2, $3, $4, $5, 'pending', $6, $7, $8, $9)
       ON CONFLICT (event_id, content_hash)
         WHERE content_hash IS NOT NULL AND deleted_at IS NULL
         DO NOTHING
       RETURNING id`,
      [eventId, folderId, file.name, paths[i] || null, key, hash, highRes, buf.length, source],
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
