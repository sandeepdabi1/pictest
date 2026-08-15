import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";

export const runtime = "nodejs";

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

/** Progress for one import, plus the names of anything that failed. */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ importId: string }> },
) {
  const { importId } = await params;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "login required" }, { status: 401 });

  const job = await ownJob(importId, user.id);
  if (!job) return NextResponse.json({ error: "not found" }, { status: 404 });

  // Capped: an import where every file failed shouldn't return 1,284 rows to
  // render a list nobody scrolls to the end of.
  const failures = await query<{ name: string; error: string | null }>(
    `SELECT name, error FROM drive_import_files
      WHERE import_id = $1 AND status = 'failed' ORDER BY updated_at DESC LIMIT 20`,
    [importId],
  );

  return NextResponse.json({ ...job, failures });
}

/**
 * Cancel an import.
 *
 * Photos already transferred stay — they are in the gallery and deleting them
 * would be a surprise. Only the outstanding queue is dropped.
 */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ importId: string }> },
) {
  const { importId } = await params;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "login required" }, { status: 401 });

  const job = await ownJob(importId, user.id);
  if (!job) return NextResponse.json({ error: "not found" }, { status: 404 });

  await query(
    `UPDATE drive_imports SET status = 'cancelled', updated_at = now()
      WHERE id = $1 AND status IN ('pending','running')`,
    [importId],
  );
  // A slice currently running keeps its claimed rows; marking only 'pending'
  // ones avoids fighting it for rows it is mid-download on.
  await query(
    `UPDATE drive_import_files SET status = 'skipped', updated_at = now()
      WHERE import_id = $1 AND status = 'pending'`,
    [importId],
  );

  return NextResponse.json({ ok: true });
}
