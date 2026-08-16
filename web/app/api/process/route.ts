import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { processPendingForEvent } from "@/lib/process";
import { sweepStaleSessions } from "@/lib/multipart";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Drain pending photos for an event (watermark + face detection). The gallery
 * polls this while any photo is pending so processing keeps progressing even if
 * the upload request's after() hook was interrupted (e.g. a dev-server reload).
 * Safe to call repeatedly — overlapping drains are collapsed in process.ts and
 * guarded across instances by FOR UPDATE SKIP LOCKED.
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || user.role !== "photographer") {
    return NextResponse.json({ error: "photographer login required" }, { status: 401 });
  }
  const eventId = new URL(req.url).searchParams.get("event_id");
  if (!eventId) {
    return NextResponse.json({ error: "event_id is required" }, { status: 400 });
  }
  const [event] = await query<{ photographer_id: string }>(
    `SELECT photographer_id FROM events WHERE id = $1`,
    [eventId],
  );
  if (!event) return NextResponse.json({ error: "event not found" }, { status: 404 });
  if (event.photographer_id !== user.id) {
    return NextResponse.json({ error: "not your event" }, { status: 403 });
  }

  const processed = await processPendingForEvent(eventId);
  return NextResponse.json({ processed });
}

/**
 * Scheduled cleanup of things that cost money when nobody is watching.
 *
 * Lives on this route rather than its own because Vercel's Hobby plan caps a
 * deployment at 12 serverless functions and each route file counts toward it.
 * The seam is defensible: POST drains an event's queue on demand, GET drains
 * the whole deployment's backlog on a timer — both are "run the background
 * work nobody else is going to".
 *
 * Two jobs, both existing because the browser is not a reliable worker:
 *
 *   1. Multipart uploads nobody finished. Their parts are billed as stored data
 *      indefinitely and appear in no object listing — invisible in a way even
 *      the orphaned objects were not, since those at least showed up in a
 *      bucket listing.
 *
 *   2. Drive imports whose tab was closed mid-job. The worklist is durable, so
 *      reclaiming rows here carries the import forward on the next drain.
 *
 * Scheduled daily (vercel.json), not hourly: Hobby rejects anything more
 * frequent and fails the whole deploy rather than degrading. That suits job 1,
 * whose threshold is 24h idle anyway. It is poor for job 2 — a closed tab can
 * leave an import waiting until 03:00 — so the browser remains the primary
 * drain driver and this is only the backstop. On Pro, move the schedule to
 * "0 * * * *".
 *
 * Authenticated by CRON_SECRET. Vercel sends it as a bearer token on scheduled
 * invocations; without the check this is a public endpoint anyone can use to
 * make us do work.
 */
export async function GET(req: NextRequest) {
  // Fails closed. An earlier version only checked the header when CRON_SECRET
  // happened to be set, which meant a deployment that forgot the variable
  // silently published an endpoint anyone could call to make the server abort
  // multipart uploads and reclaim import rows. "Not configured" must mean
  // "refuse", never "allow everyone".
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "cron is not configured" }, { status: 503 });
  }
  if (req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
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
