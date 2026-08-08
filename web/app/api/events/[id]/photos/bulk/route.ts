import { NextRequest, NextResponse } from "next/server";
import { query, withTransaction } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { idsMatching, normalizeFaceFilter } from "@/lib/gallery-query";

export const runtime = "nodejs";
export const maxDuration = 60;

/** Ceiling on one bulk action. Above this the UI is told to narrow the filter. */
const MAX_TARGETS = 5000;

type Action = "delete" | "restore" | "purge" | "favorite" | "unfavorite" | "move";
const ACTIONS: Action[] = ["delete", "restore", "purge", "favorite", "unfavorite", "move"];

/**
 * Act on many photos at once. Owner-only.
 *
 * Body: { action, photoIds?: string[], selectAll?: {...filters}, folderId? }
 *
 * Two ways to say which photos:
 *
 *   photoIds  — the tiles the photographer ticked.
 *   selectAll — the *filter* the gallery is currently showing. The gallery is
 *               keyset-paginated and the browser only ever holds one page, so
 *               "select all 3,000" cannot mean "the ids you have". Sending the
 *               filter instead and resolving it here is what keeps the client's
 *               idea of "all" and the server's from ever disagreeing — and it
 *               reuses the exact predicates the list query was built from.
 *
 * `delete` is a soft delete: the row is stamped, not removed, and the bytes
 * stay in B2. `purge` is the irreversible one and only works on rows already
 * in the trash, so a photo can never go from live to gone in one step.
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
  const action = body.action as Action;
  if (!ACTIONS.includes(action)) {
    return NextResponse.json({ error: "unknown action" }, { status: 400 });
  }

  /* ---- resolve the target set ------------------------------------------- */
  let ids: string[] = [];
  let capped = false;

  if (body.selectAll && typeof body.selectAll === "object") {
    const f = body.selectAll;
    const resolved = await idsMatching(
      {
        eventId: id,
        folderId: typeof f.folder === "string" ? f.folder : null,
        faces: normalizeFaceFilter(f.faces),
        favoritesOnly: f.favoritesOnly === true,
        // Restore and purge operate on the trash; everything else on live rows.
        scope: action === "restore" || action === "purge" ? "deleted" : "live",
      },
      MAX_TARGETS,
    );
    ids = resolved.ids;
    capped = resolved.capped;
  } else if (Array.isArray(body.photoIds)) {
    ids = body.photoIds.map(String).slice(0, MAX_TARGETS);
  }

  if (ids.length === 0) {
    return NextResponse.json({ error: "no photos selected" }, { status: 400 });
  }

  /* ---- act -------------------------------------------------------------- */
  // event_id is in every WHERE below, so a crafted body cannot reach into
  // another event's photos even with valid-looking ids.
  let affected = 0;

  switch (action) {
    case "delete": {
      const rows = await query<{ id: string }>(
        `UPDATE photos
            SET deleted_at = now(), deleted_by = $3, delete_reason = 'owner'
          WHERE event_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NULL
          RETURNING id`,
        [id, ids, user.id],
      );
      affected = rows.length;
      // A deleted photo must not remain the cover, or the dashboard card keeps
      // rendering something the photographer just removed.
      await query(
        `UPDATE events SET cover_photo_id = NULL
          WHERE id = $1 AND cover_photo_id = ANY($2::uuid[])`,
        [id, ids],
      );
      break;
    }

    case "restore": {
      const rows = await query<{ id: string }>(
        `UPDATE photos
            SET deleted_at = NULL, deleted_by = NULL, delete_reason = NULL
          WHERE event_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NOT NULL
          RETURNING id`,
        [id, ids],
      );
      affected = rows.length;
      // Any delete request that put it here has been overruled.
      await query(
        `UPDATE photo_delete_requests
            SET status = 'rejected', resolved_at = now(), resolved_by = $3
          WHERE event_id = $1 AND photo_id = ANY($2::uuid[]) AND status = 'approved'`,
        [id, ids, user.id],
      );
      break;
    }

    case "purge": {
      // Only from the trash, and only rows this event owns. The stored objects
      // are deliberately left in B2: reclaiming them needs a sweep that can
      // tell an orphan from a key another row still points at, and losing the
      // bytes on a mis-click is far worse than paying for them a while longer.
      affected = await withTransaction(async (tx) => {
        const rows = await tx<{ id: string }>(
          `DELETE FROM photos
            WHERE event_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NOT NULL
            RETURNING id`,
          [id, ids],
        );
        return rows.length;
      });
      break;
    }

    case "favorite":
    case "unfavorite": {
      const on = action === "favorite";
      await withTransaction(async (tx) => {
        const rows = await tx<{ id: string }>(
          `SELECT id FROM photos
            WHERE event_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NULL`,
          [id, ids],
        );
        const live = rows.map((r) => r.id);
        if (live.length === 0) return;

        if (on) {
          await tx(
            `INSERT INTO user_selections (user_id, photo_id, event_id, is_favorite, updated_at)
             SELECT $1, unnest($2::uuid[]), $3, true, now()
             ON CONFLICT (user_id, photo_id)
               DO UPDATE SET is_favorite = true, updated_at = now()`,
            [user.id, live, id],
          );
        } else {
          await tx(
            `UPDATE user_selections SET is_favorite = false, updated_at = now()
              WHERE user_id = $1 AND photo_id = ANY($2::uuid[])`,
            [user.id, live],
          );
        }
        // Recount from the source rather than incrementing, so a double-click
        // or a partially-applied earlier run can't leave the counter drifting.
        await tx(
          `UPDATE photos p
              SET favorite_count = COALESCE(c.n, 0)
             FROM (SELECT unnest($1::uuid[]) AS pid) t
             LEFT JOIN LATERAL (
               SELECT COUNT(*)::int AS n FROM user_selections s
                WHERE s.photo_id = t.pid AND s.is_favorite = true
             ) c ON true
            WHERE p.id = t.pid`,
          [live],
        );
        affected = live.length;
      });
      break;
    }

    case "move": {
      const folderId = body.folderId == null ? null : String(body.folderId);
      if (folderId !== null) {
        const [folder] = await query<{ id: string }>(
          `SELECT id FROM folders WHERE id = $1 AND event_id = $2`,
          [folderId, id],
        );
        if (!folder) {
          return NextResponse.json({ error: "folder not found" }, { status: 404 });
        }
      }
      const rows = await query<{ id: string }>(
        `UPDATE photos SET folder_id = $3
          WHERE event_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NULL
          RETURNING id`,
        [id, ids, folderId],
      );
      affected = rows.length;
      break;
    }
  }

  return NextResponse.json({ action, affected, requested: ids.length, capped });
}
