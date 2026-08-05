import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";

export const runtime = "nodejs";

/**
 * Set the tab order of an event's folders. Owner-only.
 * Body: { order: string[] } — folder ids, first to last.
 *
 * The whole ordering is sent rather than a "move this one to index N" delta:
 * the client already knows the full list, and sending it entire makes the write
 * a single idempotent statement with no read-modify-write race between two
 * browser tabs reordering at once.
 *
 * Folder ids that don't belong to this event are ignored by the join rather
 * than rejected, so a stale tab that still lists a since-deleted folder
 * reorders the rest instead of failing outright.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user || user.role !== "photographer") {
    return NextResponse.json({ error: "photographer login required" }, { status: 401 });
  }

  const [event] = await query<{ id: string }>(
    `SELECT id FROM events WHERE id = $1 AND photographer_id = $2`,
    [id, user.id],
  );
  if (!event) return NextResponse.json({ error: "not found" }, { status: 404 });

  const body = await req.json().catch(() => ({}));
  const order: string[] = Array.isArray(body.order) ? body.order.map(String) : [];
  if (order.length === 0) {
    return NextResponse.json({ error: "order is required" }, { status: 400 });
  }
  // Duplicate ids would give two folders the same position and make the order
  // ambiguous — a sign the client's list is corrupt, so refuse rather than
  // write something arbitrary.
  if (new Set(order).size !== order.length) {
    return NextResponse.json({ error: "order contains duplicates" }, { status: 400 });
  }

  // WITH ORDINALITY turns the array into (id, 1..n) pairs, so the new positions
  // are assigned in one pass. event_id in the WHERE keeps a crafted body from
  // reordering another event's folders.
  const updated = await query<{ id: string; position: number }>(
    `UPDATE folders f
        SET position = o.ord - 1
       FROM unnest($2::uuid[]) WITH ORDINALITY AS o(id, ord)
      WHERE f.id = o.id AND f.event_id = $1
      RETURNING f.id, f.position`,
    [id, order],
  );

  return NextResponse.json({ reordered: updated.length });
}
