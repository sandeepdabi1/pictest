import { NextRequest, NextResponse } from "next/server";
import { query, withTransaction } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";

export const runtime = "nodejs";

/** Confirm the caller owns this event. */
async function ownedEvent(eventId: string, userId: string) {
  const [row] = await query<{ id: string }>(
    `SELECT id FROM events WHERE id = $1 AND photographer_id = $2`,
    [eventId, userId],
  );
  return row ?? null;
}

/**
 * The photographer's removal queue. Owner-only.
 * ?status=pending|approved|rejected|all  (default pending)
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user || !(await ownedEvent(id, user.id))) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  const status = req.nextUrl.searchParams.get("status") ?? "pending";
  const filtered = ["pending", "approved", "rejected"].includes(status);

  const rows = await query(
    `SELECT r.id, r.photo_id, r.requester_label, r.reason, r.status,
            r.created_at, r.resolved_at,
            p.original_filename, p.web_key, p.storage_key,
            p.width, p.height, p.deleted_at
       FROM photo_delete_requests r
       JOIN photos p ON p.id = r.photo_id
      WHERE r.event_id = $1 ${filtered ? "AND r.status = $2" : ""}
      ORDER BY r.created_at DESC
      LIMIT 200`,
    filtered ? [id, status] : [id],
  );

  const [{ count: pending }] = await query<{ count: number }>(
    `SELECT COUNT(*)::int AS count FROM photo_delete_requests
      WHERE event_id = $1 AND status = 'pending'`,
    [id],
  );

  return NextResponse.json({ requests: rows, pending });
}

/**
 * Approve or reject removal requests. Owner-only.
 * Body: { ids: string[], decision: "approve" | "reject" }
 *
 * Approving routes into the SAME soft delete the owner's own bulk delete uses —
 * the photo goes to the trash, recoverable, rather than being destroyed on a
 * stranger's say-so. delete_reason records that a guest asked, so the trash can
 * explain why something is in there.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user || !(await ownedEvent(id, user.id))) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  const body = await req.json().catch(() => ({}));
  const ids = Array.isArray(body.ids) ? body.ids.map(String).slice(0, 500) : [];
  const decision = body.decision === "approve" ? "approve" : body.decision === "reject" ? "reject" : null;
  if (ids.length === 0 || !decision) {
    return NextResponse.json({ error: "ids and decision are required" }, { status: 400 });
  }

  const result = await withTransaction(async (tx) => {
    const resolved = await tx<{ id: string; photo_id: string }>(
      `UPDATE photo_delete_requests
          SET status = $3, resolved_at = now(), resolved_by = $4
        WHERE event_id = $1 AND id = ANY($2::uuid[]) AND status = 'pending'
        RETURNING id, photo_id`,
      [id, ids, decision === "approve" ? "approved" : "rejected", user.id],
    );
    if (resolved.length === 0 || decision === "reject") {
      return { resolved: resolved.length, deleted: 0 };
    }

    const photoIds = resolved.map((r) => r.photo_id);
    const deleted = await tx<{ id: string }>(
      `UPDATE photos
          SET deleted_at = now(), deleted_by = $3, delete_reason = 'guest_request'
        WHERE event_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NULL
        RETURNING id`,
      [id, photoIds, user.id],
    );
    // A removed photo cannot stay as the event's cover.
    await tx(
      `UPDATE events SET cover_photo_id = NULL
        WHERE id = $1 AND cover_photo_id = ANY($2::uuid[])`,
      [id, photoIds],
    );
    return { resolved: resolved.length, deleted: deleted.length };
  });

  return NextResponse.json({ decision, ...result });
}
