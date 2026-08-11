import { NextRequest, NextResponse } from "next/server";
import { listPhotos, countPhotos } from "@/lib/gallery-query";
import { normalizeSort } from "@/lib/gallery";
import { resolveGuestEvent, isLocked, uploadedSinceFor, toGuestPhoto } from "@/lib/guestevent";
import { markJoined } from "@/lib/guestpass";

export const runtime = "nodejs";

/** Photos per page on the guest gallery. */
const PAGE = 60;

/**
 * One page of a guest gallery, keyset-paginated.
 *
 * Three gates run before any row is read:
 *   - selfie_only events never expose a browsable list at all (guests get their
 *     own matches from /api/match instead);
 *   - a gallery password must already have been cleared;
 *   - "see previous photos" clips the window to the guest's arrival time.
 *
 * Guests do not get to choose the sort — they get the photographer's setting.
 * The order a gallery is presented in is part of how the work is presented.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const event = await resolveGuestEvent(slug);
  if (!event) return NextResponse.json({ error: "not found" }, { status: 404 });

  if (event.privacy_type === "selfie_only") {
    return NextResponse.json({ photos: [], nextCursor: null, total: 0 });
  }
  if (await isLocked(event)) {
    return NextResponse.json({ error: "locked" }, { status: 401 });
  }

  // Pin the arrival time on first contact. Idempotent, and a no-op when the
  // event lets everyone see everything.
  if (!event.see_previous_photos) await markJoined(event.id);
  const uploadedSince = await uploadedSinceFor(event);

  const strategy = normalizeSort(event.sort_strategy);
  const folderId = req.nextUrl.searchParams.get("folder");
  const cursor = req.nextUrl.searchParams.get("cursor");

  const page = await listPhotos({
    eventId: event.id,
    strategy,
    limit: PAGE,
    cursor,
    folderId,
    readyOnly: true,
    uploadedSince,
  });
  const total = await countPhotos({
    eventId: event.id,
    folderId,
    readyOnly: true,
    uploadedSince,
  });

  return NextResponse.json({
    photos: page.photos.map((x) => toGuestPhoto(x, event.media_key_version)),
    nextCursor: page.nextCursor,
    total,
  });
}
