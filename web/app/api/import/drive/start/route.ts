import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { DriveError, driveConfigured, inspectFolder, listFolderFiles, parseFolderId } from "@/lib/drive";
import { consumeQuota, QuotaExceeded } from "@/lib/quota";

export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * Enumerate a Drive folder and queue every file in it.
 *
 * Only the worklist is built here — no bytes move. A 1,200-photo folder is far
 * more than one function's 300 seconds, so the actual transfer happens in
 * slices via /drain, and this call's job is to give that a fixed denominator so
 * the UI can say "142 of 1,284" instead of showing a spinner of unknown length.
 *
 * Body: { eventId, link, folderId? }
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || user.role !== "photographer") {
    return NextResponse.json({ error: "photographer login required" }, { status: 401 });
  }
  if (!driveConfigured()) {
    return NextResponse.json({ error: "Drive import isn't configured" }, { status: 501 });
  }

  const body = await req.json().catch(() => ({}));
  const eventId = body.eventId?.toString();
  const folderId = body.folderId?.toString() || parseFolderId((body.link ?? "").toString());
  if (!eventId || !folderId) {
    return NextResponse.json({ error: "eventId and a Drive link are required" }, { status: 400 });
  }

  const [event] = await query<{ id: string; photographer_id: string }>(
    `SELECT id, photographer_id FROM events WHERE id = $1`,
    [eventId],
  );
  if (!event) return NextResponse.json({ error: "event not found" }, { status: 404 });
  if (event.photographer_id !== user.id) {
    return NextResponse.json({ error: "not your event" }, { status: 403 });
  }

  // One import at a time per event. Two jobs over the same folder would race on
  // the same content hashes and do the work twice to reach the same result.
  const [running] = await query<{ id: string }>(
    `SELECT id FROM drive_imports
      WHERE event_id = $1 AND status IN ('pending','running') LIMIT 1`,
    [eventId],
  );
  if (running) {
    return NextResponse.json(
      { error: "an import is already running for this event", importId: running.id },
      { status: 409 },
    );
  }

  try {
    await consumeQuota(user.id, user.role, "drive_imports", 1);
  } catch (err) {
    if (err instanceof QuotaExceeded) {
      return NextResponse.json({ error: err.message }, { status: 429 });
    }
    throw err;
  }

  let folderName: string;
  let files: { id: string; name: string; mimeType: string; size: number | null }[];
  try {
    const folder = await inspectFolder(folderId);
    folderName = folder.name;
    files = await listFolderFiles(folderId);
  } catch (err) {
    if (err instanceof DriveError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 400 });
    }
    throw err;
  }

  if (files.length === 0) {
    return NextResponse.json(
      { error: "that folder has no photos or videos in it" },
      { status: 400 },
    );
  }

  const targetFolderId = body.targetFolderId?.toString() || null;
  const [job] = await query<{ id: string }>(
    `INSERT INTO drive_imports (event_id, user_id, folder_id, folder_name,
                                target_folder_id, status, total_files)
     VALUES ($1,$2,$3,$4,$5,'pending',$6) RETURNING id`,
    [eventId, user.id, folderId, folderName, targetFolderId, files.length],
  );

  // One statement rather than a loop: 1,284 round trips would itself exceed the
  // function's budget. unnest turns the arrays into rows server-side.
  await query(
    `INSERT INTO drive_import_files (import_id, file_id, name, mime_type, size_bytes)
     SELECT $1, f.id, f.name, f.mime, f.size
       FROM unnest($2::text[], $3::text[], $4::text[], $5::bigint[])
            AS f(id, name, mime, size)
     ON CONFLICT (import_id, file_id) DO NOTHING`,
    [
      job.id,
      files.map((f) => f.id),
      files.map((f) => f.name),
      files.map((f) => f.mimeType),
      files.map((f) => f.size),
    ],
  );

  return NextResponse.json(
    { importId: job.id, folderName, totalFiles: files.length },
    { status: 201 },
  );
}
