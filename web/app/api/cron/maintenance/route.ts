import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { sweepStaleSessions } from "@/lib/multipart";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Periodic cleanup of things that cost money when nobody is watching.
 *
 * Two jobs, both of which exist because the browser is not a reliable worker:
 *
 *   1. Multipart uploads nobody finished. Their parts are billed as stored data
 *      indefinitely and appear in no object listing — invisible in a way even
 *      the 1,006 orphaned objects were not, since those at least showed up in a
 *      bucket listing.
 *
 *   2. Drive imports whose tab was closed mid-job. The worklist is durable, so
 *      picking one row up here is enough to carry the whole import forward one
 *      slice per run.
 *
 * Scheduled daily (vercel.json), not hourly: Vercel's Hobby plan rejects any
 * cron running more than once a day, and fails the whole deploy rather than
 * degrading. Daily suits job 1, where the threshold is 24h idle anyway. It is
 * poor for job 2 — a closed tab could leave an import waiting until 03:00 — so
 * the browser remains the primary drain driver and this is only the backstop.
 * On the Pro plan, move the schedule to "0 * * * *".
 *
 * Authenticated by CRON_SECRET. Vercel sends it as a bearer token on scheduled
 * invocations; without the check this is a public endpoint that anyone can use
 * to make us do work.
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const auth = req.headers.get("authorization");
    if (auth !== `Bearer ${secret}`) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
  }

  const swept = await sweepStaleSessions(24);

  // Imports that are still outstanding and have not moved recently — either
  // nobody is driving them, or whoever was has gone away.
  const stalled = await query<{ id: string }>(
    `SELECT id FROM drive_imports
      WHERE status IN ('pending','running')
        AND updated_at < now() - interval '2 minutes'
      ORDER BY updated_at ASC LIMIT 3`,
  );

  // Reclaim rows a dead slice left claimed, so the next drain can take them.
  for (const job of stalled) {
    await query(
      `UPDATE drive_import_files SET status = 'pending'
        WHERE import_id = $1 AND status = 'importing'
          AND updated_at < now() - interval '10 minutes'`,
      [job.id],
    );
  }

  // An import whose files are all resolved but whose header never caught up —
  // the slice that finished the last file was killed before it could tally.
  await query(
    `UPDATE drive_imports d SET status = 'done', updated_at = now()
      WHERE d.status IN ('pending','running')
        AND NOT EXISTS (
          SELECT 1 FROM drive_import_files f
           WHERE f.import_id = d.id AND f.status IN ('pending','importing')
        )`,
  );

  return NextResponse.json({
    ok: true,
    sessionsSwept: swept,
    importsNudged: stalled.length,
  });
}
