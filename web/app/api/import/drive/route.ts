import { NextRequest, NextResponse, after } from "next/server";
import crypto from "crypto";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import {
  DriveError,
  driveConfigured,
  downloadFile,
  inspectFolder,
  listFolderFiles,
  parseFolderId,
} from "@/lib/drive";
import { makeKey, putObject } from "@/lib/storage";
import { consumeQuota, consumeBytes, QuotaExceeded } from "@/lib/quota";
import { processPendingForEvent } from "@/lib/process";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Google Drive folder import.
 *
 * POST dispatches on `action`: validate, start, drain. GET reports one job's
 * progress; DELETE cancels it.
 *
 * Folded into one route file because Vercel's Hobby plan caps a deployment at
 * 12 serverless functions and each route file counts toward that. These four
 * operations are stages of a single workflow over the same two tables, so the
 * seam is a natural one.
 *
 * The point of the feature: a photographer whose wedding already sits in a
 * Drive folder should not download 40GB to their laptop to upload it again.
 * Bytes go Drive → us → B2, and their machine is never in the path.
 */

/** Files moved per drain call — small, because this runs in a 60s function. */
const SLICE = 4;

/** Stop starting new files this close to the limit and return what we have. */
const TIME_BUDGET_MS = 45_000;

type User = { id: string; role: string };

export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "login required" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  switch ((body.action ?? "").toString()) {
    case "validate":
      return validate(user, body);
    case "start":
      return start(user, body);
    case "drain":
      return drain(user, body);
    default:
      return NextResponse.json(
        { error: "action must be validate, start or drain" },
        { status: 400 },
      );
  }
}

/* ---- validate: check the link before committing to anything -------------- */

async function validate(user: User, body: Record<string, unknown>) {
  if (user.role !== "photographer") {
    return NextResponse.json({ error: "photographer login required" }, { status: 401 });
  }
  if (!driveConfigured()) {
    return NextResponse.json(
      { error: "Google Drive import isn't set up on this server yet." },
      { status: 501 },
    );
  }

  const folderId = parseFolderId((body.link ?? "").toString());
  if (!folderId) {
    return NextResponse.json(
      {
        error:
          "That doesn't look like a Drive folder link. In Drive, open the folder, " +
          "press Share, and copy the link.",
      },
      { status: 400 },
    );
  }

  try {
    const folder = await inspectFolder(folderId);
    const files = await listFolderFiles(folderId);
    return NextResponse.json({
      folderId: folder.id,
      folderName: folder.name,
      fileCount: files.length,
      totalBytes: files.reduce((s, f) => s + (f.size ?? 0), 0),
      sample: files.slice(0, 5).map((f) => f.name),
    });
  } catch (err) {
    if (err instanceof DriveError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.code === "rate_limited" ? 429 : 400 },
      );
    }
    throw err;
  }
}

/* ---- start: build the durable worklist ----------------------------------- */

async function start(user: User, body: Record<string, unknown>) {
  if (user.role !== "photographer") {
    return NextResponse.json({ error: "photographer login required" }, { status: 401 });
  }
  if (!driveConfigured()) {
    return NextResponse.json({ error: "Drive import isn't configured" }, { status: 501 });
  }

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

  // One at a time per event: two jobs over the same folder would race on the
  // same content hashes and do the work twice to reach the same result.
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
    folderName = (await inspectFolder(folderId)).name;
    files = await listFolderFiles(folderId);
  } catch (err) {
    if (err instanceof DriveError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 400 });
    }
    throw err;
  }

  if (files.length === 0) {
    return NextResponse.json({ error: "that folder has no photos or videos in it" }, { status: 400 });
  }

  const [job] = await query<{ id: string }>(
    `INSERT INTO drive_imports (event_id, user_id, folder_id, folder_name,
                                target_folder_id, status, total_files)
     VALUES ($1,$2,$3,$4,$5,'pending',$6) RETURNING id`,
    [eventId, user.id, folderId, folderName, body.targetFolderId?.toString() || null, files.length],
  );

  // One statement, not 1,284 round trips — unnest turns the arrays into rows
  // server-side.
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

  return NextResponse.json({ importId: job.id, folderName, totalFiles: files.length }, { status: 201 });
}

/* ---- drain: move one slice ----------------------------------------------- */

async function drain(user: User, body: Record<string, unknown>) {
  const importId = (body.importId ?? "").toString();
  if (!/^[0-9a-f-]{36}$/i.test(importId)) {
    return NextResponse.json({ error: "importId is required" }, { status: 400 });
  }

  const [job] = await query<{
    id: string;
    event_id: string;
    user_id: string;
    status: string;
    target_folder_id: string | null;
  }>(
    `SELECT id, event_id, user_id, status, target_folder_id FROM drive_imports WHERE id = $1`,
    [importId],
  );
  if (!job) return NextResponse.json({ error: "import not found" }, { status: 404 });
  if (job.user_id !== user.id) {
    return NextResponse.json({ error: "not your import" }, { status: 403 });
  }
  if (job.status === "cancelled" || job.status === "done") {
    return NextResponse.json({ done: true, status: job.status });
  }

  await query(
    `UPDATE drive_imports SET status = 'running', updated_at = now()
      WHERE id = $1 AND status = 'pending'`,
    [importId],
  );

  // Rows a previous slice claimed and never finished — the function was killed
  // mid-file. Without this they sit in 'importing' forever and the job never
  // reaches done.
  await query(
    `UPDATE drive_import_files SET status = 'pending'
      WHERE import_id = $1 AND status = 'importing' AND updated_at < now() - interval '10 minutes'`,
    [importId],
  );

  // FOR UPDATE SKIP LOCKED is what makes concurrent drains safe: each claims
  // rows nobody else holds instead of blocking or duplicating.
  const claimed = await query<{ id: string; file_id: string; name: string; attempts: number }>(
    `UPDATE drive_import_files SET status = 'importing', attempts = attempts + 1,
                                   updated_at = now()
      WHERE id IN (
        SELECT id FROM drive_import_files
         WHERE import_id = $1 AND status = 'pending' AND attempts < 3
         ORDER BY id LIMIT $2
         FOR UPDATE SKIP LOCKED
      )
     RETURNING id, file_id, name, attempts`,
    [importId, SLICE],
  );

  const started = Date.now();
  let imported = 0;
  let failed = 0;
  let skipped = 0;

  for (const f of claimed) {
    // Out of time: hand the row back rather than burning one of its three
    // attempts on a file we never tried.
    if (Date.now() - started > TIME_BUDGET_MS) {
      await query(
        `UPDATE drive_import_files SET status='pending', attempts=attempts-1 WHERE id=$1`,
        [f.id],
      );
      continue;
    }

    try {
      const buf = await downloadFile(f.file_id);
      // Hashed server-side from the real bytes — no untrusted client here.
      const hash = crypto.createHash("sha256").update(buf).digest("hex");

      const [dupe] = await query<{ id: string }>(
        `SELECT id FROM photos
          WHERE event_id = $1 AND content_hash = $2 AND deleted_at IS NULL LIMIT 1`,
        [job.event_id, hash],
      );
      if (dupe) {
        await query(
          `UPDATE drive_import_files SET status='skipped', photo_id=$2, updated_at=now() WHERE id=$1`,
          [f.id, dupe.id],
        );
        skipped++;
        continue;
      }

      const key = makeKey(job.event_id, f.name);
      await putObject(key, buf);

      try {
        await consumeBytes(user.id, user.role, buf.byteLength);
      } catch (err) {
        if (err instanceof QuotaExceeded) {
          // Stop the whole job: the ceiling is reached and the next 400 files
          // would each fail identically.
          await query(
            `UPDATE drive_import_files SET status='pending', attempts=attempts-1 WHERE id=$1`,
            [f.id],
          );
          await query(
            `UPDATE drive_imports SET status='failed', error=$2, updated_at=now() WHERE id=$1`,
            [importId, err.message],
          );
          return NextResponse.json({ done: true, error: err.message, imported, failed, skipped });
        }
        throw err;
      }

      const [photo] = await query<{ id: string }>(
        `INSERT INTO photos (event_id, folder_id, original_filename, storage_key,
                             status, content_hash, bytes, source)
         VALUES ($1,$2,$3,$4,'pending',$5,$6,'drive')
         ON CONFLICT (event_id, content_hash)
           WHERE content_hash IS NOT NULL AND deleted_at IS NULL
           DO NOTHING
         RETURNING id`,
        [job.event_id, job.target_folder_id, f.name, key, hash, buf.byteLength],
      );

      await query(
        `UPDATE drive_import_files SET status=$2, photo_id=$3, updated_at=now() WHERE id=$1`,
        [f.id, photo ? "done" : "skipped", photo?.id ?? null],
      );
      if (photo) imported++;
      else skipped++;
    } catch (err) {
      const message = String((err as Error).message ?? err).slice(0, 300);
      // Three strikes then it stays failed — the claim query filters on
      // attempts, so one broken file can't stall the job.
      await query(
        `UPDATE drive_import_files
            SET status = CASE WHEN attempts >= 3 THEN 'failed' ELSE 'pending' END,
                error = $2, updated_at = now()
          WHERE id = $1`,
        [f.id, message],
      );
      if (f.attempts >= 3) failed++;
    }
  }

  const [tally] = await query<{
    remaining: string; done_n: string; failed_n: string; skipped_n: string;
  }>(
    `SELECT count(*) FILTER (WHERE status IN ('pending','importing')) AS remaining,
            count(*) FILTER (WHERE status = 'done')    AS done_n,
            count(*) FILTER (WHERE status = 'failed')  AS failed_n,
            count(*) FILTER (WHERE status = 'skipped') AS skipped_n
       FROM drive_import_files WHERE import_id = $1`,
    [importId],
  );
  const remaining = Number(tally?.remaining ?? 0);

  await query(
    `UPDATE drive_imports
        SET imported = $2, failed = $3, skipped = $4,
            status = CASE WHEN $5 = 0 THEN 'done' ELSE status END,
            updated_at = now()
      WHERE id = $1`,
    [
      importId, Number(tally?.done_n ?? 0), Number(tally?.failed_n ?? 0),
      Number(tally?.skipped_n ?? 0), remaining,
    ],
  );

  if (imported > 0) {
    after(async () => {
      try {
        await processPendingForEvent(job.event_id);
      } catch (err) {
        console.error("post-import processing failed:", err);
      }
    });
  }

  return NextResponse.json({ done: remaining === 0, imported, failed, skipped, remaining });
}

/* ---- status and cancel --------------------------------------------------- */

type Job = {
  id: string;
  user_id: string;
  event_id: string;
  folder_name: string | null;
  status: string;
  total_files: number;
  imported: number;
  failed: number;
  skipped: number;
  error: string | null;
};

async function ownJob(importId: string, userId: string): Promise<Job | null> {
  if (!/^[0-9a-f-]{36}$/i.test(importId)) return null;
  const [job] = await query<Job>(
    `SELECT id, user_id, event_id, folder_name, status, total_files,
            imported, failed, skipped, error
       FROM drive_imports WHERE id = $1`,
    [importId],
  );
  return job && job.user_id === userId ? job : null;
}

/** Progress for one import: /api/import/drive?id=… */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "login required" }, { status: 401 });

  const job = await ownJob(req.nextUrl.searchParams.get("id") ?? "", user.id);
  if (!job) return NextResponse.json({ error: "not found" }, { status: 404 });

  // Capped: an import where everything failed shouldn't return 1,284 rows to
  // render a list nobody scrolls to the end of.
  const failures = await query<{ name: string; error: string | null }>(
    `SELECT name, error FROM drive_import_files
      WHERE import_id = $1 AND status = 'failed' ORDER BY updated_at DESC LIMIT 20`,
    [job.id],
  );
  return NextResponse.json({ ...job, failures });
}

/**
 * Cancel: /api/import/drive?id=…
 *
 * Photos already transferred stay — they are in the gallery and removing them
 * would be a surprise. Only the outstanding queue is dropped.
 */
export async function DELETE(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "login required" }, { status: 401 });

  const job = await ownJob(req.nextUrl.searchParams.get("id") ?? "", user.id);
  if (!job) return NextResponse.json({ error: "not found" }, { status: 404 });

  await query(
    `UPDATE drive_imports SET status = 'cancelled', updated_at = now()
      WHERE id = $1 AND status IN ('pending','running')`,
    [job.id],
  );
  // Only 'pending' rows: a slice mid-download keeps the row it claimed rather
  // than having it yanked out from under it.
  await query(
    `UPDATE drive_import_files SET status = 'skipped', updated_at = now()
      WHERE import_id = $1 AND status = 'pending'`,
    [job.id],
  );
  return NextResponse.json({ ok: true });
}
