import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";

export const runtime = "nodejs";

/**
 * Move photos into a folder (or back to Unsorted). Owner-only.
 * Body: { photoIds: string[], folderId: string | null }
 *
 * folderId = null    -> Unsorted.
 * The UPDATE is scoped to this event, and a non-null folderId must belong to it,
 * so a photographer can only reshuffle photos within their own event.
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
  const photoIds = Array.isArray(body.photoIds)
    ? body.photoIds.map((p: unknown) => String(p))
    : [];
  const folderId = body.folderId == null ? null : String(body.folderId);
  if (photoIds.length === 0) {
    return NextResponse.json({ error: "no photos" }, { status: 400 });
  }

  // A target folder must belong to this event (null = Unsorted, always allowed).
  if (folderId !== null) {
    const [folder] = await query<{ id: string }>(
      `SELECT id FROM folders WHERE id = $1 AND event_id = $2`,
      [folderId, id],
    );
    if (!folder) return NextResponse.json({ error: "folder not found" }, { status: 404 });
  }

  const moved = await query<{ id: string }>(
    `UPDATE photos SET folder_id = $1
      WHERE event_id = $2 AND id = ANY($3::uuid[])
      RETURNING id`,
    [folderId, id, photoIds],
  );
  return NextResponse.json({ moved: moved.length });
}
