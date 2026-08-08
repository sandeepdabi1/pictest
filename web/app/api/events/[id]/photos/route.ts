import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { listPhotos, countPhotos, normalizeFaceFilter } from "@/lib/gallery-query";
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

  const sp = req.nextUrl.searchParams;
  // "deleted" is the trash screen. Anything else resolves to live photos, so a
  // malformed value can never widen what comes back.
  const scope = sp.get("scope") === "deleted" ? "deleted" : "live";
  const filters = {
    eventId: id,
    folderId: sp.get("folder"),
    faces: normalizeFaceFilter(sp.get("faces")),
    favoritesOnly: sp.get("favorites") === "1",
    scope,
  } as const;

  const page = await listPhotos({
    ...filters,
    strategy,
    limit: PAGE,
    cursor: sp.get("cursor"),
  });

  // The count is only asked for on a first page — paging doesn't change it, and
  // it costs a second scan.
  const total = sp.get("cursor") ? undefined : await countPhotos(filters);

  return NextResponse.json({ photos: page.photos, nextCursor: page.nextCursor, total });
}
