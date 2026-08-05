import { NextRequest, NextResponse } from "next/server";
import { query, withTransaction } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Move a folder and everything in it to another of the photographer's events.
 * Owner-only on *both* ends. Body: { targetEventId }
 *
 * Three tables carry event_id and all three have to move together, which is why
 * this runs in a transaction:
 *
 *   folders  — the folder itself.
 *   photos   — its contents.
 *   faces    — the embeddings. Miss these and selfie search breaks in both
 *              directions at once: the destination gallery can't find the
 *              transferred faces, and the source gallery still matches them,
 *              handing a guest photos from an event they were never in.
 *
 * Storage keys are deliberately NOT rewritten. They embed the original event id
 * (`<eventId>/<uuid>-<name>`), but nothing reads that prefix as authority —
 * /api/file resolves a photo's permissions by joining to its *current* event
 * row, so the gate follows the photo. Rewriting them would mean copying every
 * object in the bucket for a metadata change.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; folderId: string }> },
) {
  const { id, folderId } = await params;
  const user = await getCurrentUser();
  if (!user || user.role !== "photographer") {
    return NextResponse.json({ error: "photographer login required" }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  const targetEventId = body.targetEventId ? String(body.targetEventId) : "";
  if (!targetEventId) {
    return NextResponse.json({ error: "targetEventId is required" }, { status: 400 });
  }
  if (targetEventId === id) {
    return NextResponse.json({ error: "that's the same event" }, { status: 400 });
  }

  // Both events must belong to the caller. Checked in one query so a
  // photographer can't move a folder into someone else's gallery — or, worse,
  // pull one out of it.
  const owned = await query<{ id: string }>(
    `SELECT id FROM events WHERE id = ANY($1::uuid[]) AND photographer_id = $2`,
    [[id, targetEventId], user.id],
  );
  if (owned.length !== 2) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  try {
    const result = await withTransaction(async (tx) => {
      // Lock the folder row first: two concurrent transfers of the same folder
      // would otherwise both pass the checks and race on the photo updates.
      const [folder] = await tx<{ id: string; name: string }>(
        `SELECT id, name FROM folders
          WHERE id = $1 AND event_id = $2
          FOR UPDATE`,
        [folderId, id],
      );
      if (!folder) return null;

      // Photos move first, while folder_id still points at the source event's
      // folder. (Order matters only for readability — it's one transaction.)
      const movedPhotos = await tx<{ id: string }>(
        `UPDATE photos SET event_id = $1
          WHERE folder_id = $2 AND event_id = $3
          RETURNING id`,
        [targetEventId, folderId, id],
      );

      // Face embeddings follow their photos.
      const movedFaces = await tx<{ id: string }>(
        `UPDATE faces SET event_id = $1
          WHERE photo_id = ANY($2::uuid[])
          RETURNING id`,
        [targetEventId, movedPhotos.map((p) => p.id)],
      );

      await tx(
        `UPDATE folders SET event_id = $1,
                position = COALESCE((SELECT MAX(position) + 1 FROM folders WHERE event_id = $1), 0)
          WHERE id = $2`,
        [targetEventId, folderId],
      );

      // If the source event's cover was one of the photos that just left, clear
      // it — otherwise the dashboard card would keep rendering a photo that now
      // belongs to a different gallery.
      await tx(
        `UPDATE events SET cover_photo_id = NULL
          WHERE id = $1
            AND cover_photo_id IS NOT NULL
            AND cover_photo_id = ANY($2::uuid[])`,
        [id, movedPhotos.map((p) => p.id)],
      );

      return { name: folder.name, photos: movedPhotos.length, faces: movedFaces.length };
    });

    if (!result) return NextResponse.json({ error: "not found" }, { status: 404 });
    return NextResponse.json({ transferred: true, ...result });
  } catch (err) {
    console.error("folder transfer failed:", err);
    return NextResponse.json({ error: "transfer failed" }, { status: 500 });
  }
}
