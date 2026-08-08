import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { guestKey } from "@/lib/guestpass";
import { resolveGuestEvent, isLocked } from "@/lib/guestevent";
import { rateLimit, clientIp } from "@/lib/ratelimit";

export const runtime = "nodejs";

/**
 * A guest asks for a photo of themselves to be taken down.
 *
 * Deliberately a *request*, not a delete. The photographer owns the work and
 * pays for the storage, so the decision stays theirs — but a guest who does not
 * want a photo of themselves published needs a route that does not run through
 * a WhatsApp message the photographer may never read.
 *
 * Body: { photoId, reason? }
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const event = await resolveGuestEvent(slug);
  if (!event) return NextResponse.json({ error: "not found" }, { status: 404 });

  // Someone who cannot see the gallery has no business filing requests against
  // photo ids in it.
  if (await isLocked(event)) {
    return NextResponse.json({ error: "locked" }, { status: 401 });
  }
  if (!event.allow_delete_requests) {
    return NextResponse.json(
      { error: "This gallery isn't accepting removal requests." },
      { status: 403 },
    );
  }

  const within = await rateLimit(`delreq:${event.id}:${clientIp(req)}`, 20, 3600);
  if (!within) {
    return NextResponse.json(
      { error: "Too many requests. Try again later." },
      { status: 429 },
    );
  }

  const body = await req.json().catch(() => ({}));
  const photoId = body.photoId ? String(body.photoId) : "";
  const reason = typeof body.reason === "string" ? body.reason.slice(0, 500) : null;
  if (!photoId) {
    return NextResponse.json({ error: "photoId is required" }, { status: 400 });
  }

  // The photo must be live and in THIS event — otherwise a guest could file
  // requests against another gallery by guessing ids.
  const [photo] = await query<{ id: string }>(
    `SELECT id FROM photos
      WHERE id = $1 AND event_id = $2 AND deleted_at IS NULL`,
    [photoId, event.id],
  );
  if (!photo) return NextResponse.json({ error: "photo not found" }, { status: 404 });

  const user = await getCurrentUser();
  const key = await guestKey();
  const label = user?.name || (typeof body.name === "string" ? body.name.slice(0, 80) : null);

  // Re-asking is a no-op rather than a second row: the partial unique index
  // covers pending requests, so the photographer's queue never fills with
  // duplicates from one impatient guest.
  const [row] = await query<{ id: string }>(
    `INSERT INTO photo_delete_requests
       (photo_id, event_id, requested_by, requester_key, requester_label, reason)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (photo_id, requester_key) WHERE status = 'pending'
       DO NOTHING
     RETURNING id`,
    [photoId, event.id, user?.id ?? null, key, label, reason],
  );

  return NextResponse.json({
    ok: true,
    // Same answer whether this created a row or matched an existing one — the
    // guest's question was "please remove this", and it is now on record.
    already: !row,
  });
}
