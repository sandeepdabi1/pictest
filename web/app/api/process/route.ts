import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { processPendingForEvent } from "@/lib/process";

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
