import { NextRequest, NextResponse } from "next/server";
import { resolveGuestEvent } from "@/lib/guestevent";
import { markJoined } from "@/lib/guestpass";

export const runtime = "nodejs";

/**
 * Pin this guest's arrival time for an event with "see previous photos" off.
 *
 * It needs its own endpoint because Server Components cannot set cookies, so
 * the gallery page can compute the cutoff but cannot persist it. Without a
 * pinned value every visit would recompute the cutoff as "now", and photos
 * uploaded between two visits would fall behind the new cutoff and become
 * permanently invisible — the guest would see less the longer they waited.
 *
 * Idempotent: an existing marker is returned untouched, never moved forward.
 */
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const event = await resolveGuestEvent(slug);
  if (!event) return NextResponse.json({ error: "not found" }, { status: 404 });

  // Nothing to pin when everyone can see everything.
  if (event.see_previous_photos) return NextResponse.json({ joined_at: null });

  const joinedAt = await markJoined(event.id);
  return NextResponse.json({ joined_at: joinedAt.toISOString() });
}
