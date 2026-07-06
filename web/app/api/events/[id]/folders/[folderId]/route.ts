import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";

export const runtime = "nodejs";

async function ownedEvent(eventId: string, userId: string) {
  const [row] = await query<{ id: string }>(
    `SELECT id FROM events WHERE id = $1 AND photographer_id = $2`,
    [eventId, userId],
  );
  return row ?? null;
}

/** Rename a folder. Owner-only. Body: { name } */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; folderId: string }> },
) {
  const { id, folderId } = await params;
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
    `UPDATE folders SET name = $3 WHERE id = $2 AND event_id = $1
     RETURNING id, name, position`,
    [id, folderId, name],
  );
  if (!folder) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json(folder);
}

/**
 * Delete a folder. Owner-only. Its photos aren't deleted — the folder_id FK is
 * ON DELETE SET NULL, so they fall back to "Unsorted".
 */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; folderId: string }> },
) {
  const { id, folderId } = await params;
  const user = await getCurrentUser();
  if (!user || user.role !== "photographer") {
    return NextResponse.json({ error: "photographer login required" }, { status: 401 });
  }
  if (!(await ownedEvent(id, user.id))) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  const [row] = await query<{ id: string }>(
    `DELETE FROM folders WHERE id = $2 AND event_id = $1 RETURNING id`,
    [id, folderId],
  );
  if (!row) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ deleted: row.id });
}
