import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";

export const runtime = "nodejs";

/** Confirm the signed-in user is the photographer who owns this event. */
async function ownedEvent(eventId: string, userId: string) {
  const [row] = await query<{ id: string }>(
    `SELECT id FROM events WHERE id = $1 AND photographer_id = $2`,
    [eventId, userId],
  );
  return row ?? null;
}

/**
 * Create a folder (album) in an event. Owner-only. New folders sort after the
 * existing ones (position = current max + 1).
 * Body: { name }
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
  if (!(await ownedEvent(id, user.id))) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  const body = await req.json().catch(() => ({}));
  const name = (body.name ?? "").toString().trim().slice(0, 120);
  if (!name) return NextResponse.json({ error: "name is required" }, { status: 400 });

  const [folder] = await query(
    `INSERT INTO folders (event_id, name, position)
     VALUES ($1, $2, COALESCE((SELECT MAX(position) + 1 FROM folders WHERE event_id = $1), 0))
     RETURNING id, name, position`,
    [id, name],
  );
  return NextResponse.json({ ...folder, photo_count: 0 }, { status: 201 });
}
