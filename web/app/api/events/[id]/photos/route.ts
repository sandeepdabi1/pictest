import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { listPhotos } from "@/lib/gallery-query";
import { normalizeSort, DEFAULT_SORT } from "@/lib/gallery";

export const runtime = "nodejs";

/** Photos per page on the owner gallery — larger than the guest page because
 *  the photographer is scanning a whole take, not browsing. */
const PAGE = 120;

/**
 * Subsequent pages of the owner's gallery. Page one ships with GET
 * /api/events/[id]; the grid calls this as it scrolls.
 *
 * Query: ?sort=<strategy>&folder=<id|unsorted>&cursor=<opaque>
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "not found" }, { status: 404 });

  const [event] = await query<{ photographer_id: string; sort_strategy: string }>(
    `SELECT photographer_id, sort_strategy FROM events WHERE id = $1`,
    [id],
  );
  // Same shape as the parent route: non-owners get 404, not 403, so the
  // existence of an event id isn't confirmed to someone probing.
  if (!event || event.photographer_id !== user.id) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  const strategy = normalizeSort(
    req.nextUrl.searchParams.get("sort") ?? event.sort_strategy,
    DEFAULT_SORT,
  );

  const page = await listPhotos({
    eventId: id,
    strategy,
    limit: PAGE,
    cursor: req.nextUrl.searchParams.get("cursor"),
    folderId: req.nextUrl.searchParams.get("folder"),
  });

  return NextResponse.json({ photos: page.photos, nextCursor: page.nextCursor });
}
