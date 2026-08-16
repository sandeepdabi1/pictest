import { NextRequest, NextResponse, after } from "next/server";
import crypto from "crypto";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { downloadFile } from "@/lib/drive";
import { makeKey, putObject } from "@/lib/storage";
import { consumeBytes, QuotaExceeded } from "@/lib/quota";
import { processPendingForEvent } from "@/lib/process";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Files moved per call. Sized so a slice finishes well inside maxDuration even
 * when every file is a 30MB original on a slow Drive read — a timeout mid-slice
 * would leave rows stuck in 'importing' waiting on the reclaim below.
 *
 * Four, not twelve, because this runs in a 60s function (see maxDuration). The
 * caller loops, so a smaller slice costs round trips rather than throughput.
 */
const SLICE = 4;

/** Stop starting new files this close to the limit, and return what we have. */
const TIME_BUDGET_MS = 45_000;

/**
 * Move one slice of a Drive import: download from Drive, put to storage,
 * register the photo.
 *
 * Called repeatedly — by the browser tab watching the import, and by cron if
 * that tab is gone. Each call claims its own rows atomically, so two callers
 * racing simply split the work rather than importing the same file twice.
 *
 * Body:  { importId }
 * Reply: { done, imported, failed, skipped, remaining }
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "login required" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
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
  // mid-file. Without this they would sit in 'importing' forever and the job
  // could never reach done.
  await query(
    `UPDATE drive_import_files SET status = 'pending'
      WHERE import_id = $1 AND status = 'importing' AND updated_at < now() - interval '10 minutes'`,
    [importId],
  );

  // Claim atomically. FOR UPDATE SKIP LOCKED is what makes concurrent drains
  // safe: each transaction takes rows nobody else holds instead of blocking or
  // duplicating.
  const claimed = await query<{
    id: string;
    file_id: string;
    name: string;
    size_bytes: string | null;
    attempts: number;
  }>(
    `UPDATE drive_import_files SET status = 'importing', attempts = attempts + 1,
                                   updated_at = now()
      WHERE id IN (
        SELECT id FROM drive_import_files
         WHERE import_id = $1 AND status = 'pending' AND attempts < 3
         ORDER BY id LIMIT $2
         FOR UPDATE SKIP LOCKED
      )
     RETURNING id, file_id, name, size_bytes, attempts`,
    [importId, SLICE],
  );

  const started = Date.now();
  let imported = 0;
  let failed = 0;
  let skipped = 0;

  for (const f of claimed) {
    // Out of time: hand the row back so the next slice takes it, rather than
    // burning one of its three attempts on a file we never tried.
    if (Date.now() - started > TIME_BUDGET_MS) {
      await query(`UPDATE drive_import_files SET status='pending', attempts=attempts-1 WHERE id=$1`, [
        f.id,
      ]);
      continue;
    }

    try {
      const buf = await downloadFile(f.file_id);
      // Hashed from the real bytes, server-side — unlike a browser upload,
      // there is no untrusted client in this path to take a digest from.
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
          // Stop the whole job rather than this one file: the ceiling is
          // reached and the next 400 files would each fail the same way.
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
      // Three strikes, then it stays failed — the claim query filters on
      // attempts, so a permanently broken file can't stall the job.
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

  const [tally] = await query<{ remaining: string; done_n: string; failed_n: string; skipped_n: string }>(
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
    [importId, Number(tally?.done_n ?? 0), Number(tally?.failed_n ?? 0), Number(tally?.skipped_n ?? 0), remaining],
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

  return NextResponse.json({
    done: remaining === 0,
    imported,
    failed,
    skipped,
    remaining,
  });
}
