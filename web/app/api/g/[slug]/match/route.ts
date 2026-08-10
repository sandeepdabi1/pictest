import { NextRequest, NextResponse } from "next/server";
import { embedSelfie } from "@/lib/ai";
import { matchSelfie } from "@/lib/faces";
import { resolveGuestEvent, isLocked } from "@/lib/guestevent";
import { rateLimit, clientIp } from "@/lib/ratelimit";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Selfie search, addressed by share slug.
 *
 * The older /api/match takes an event UUID, which meant the guest page had to
 * know and expose it. A slug is the credential a guest already holds, so this
 * keeps internal ids off the guest surface entirely — and it lets the same
 * password/anonymous-link gating that guards the gallery guard the search.
 *
 * The selfie is turned into 512 numbers and dropped. Nothing is written to
 * storage, nothing is written to the database, and no account is required. That
 * is worth stating plainly because it is the thing guests actually worry about,
 * and the UI says so on screen.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const event = await resolveGuestEvent(slug);
  if (!event) return NextResponse.json({ error: "not found" }, { status: 404 });

  // A password-protected gallery must not be searchable without the password —
  // otherwise the face search becomes a way around the lock.
  if (await isLocked(event)) {
    return NextResponse.json({ error: "locked" }, { status: 401 });
  }

  // Face embedding is the most expensive thing this app does per request, and
  // it runs on a single CPU worker. This is the throttle that keeps one visitor
  // from starving everyone else at a reception.
  const within = await rateLimit(`match:${event.id}:${clientIp(req)}`, 30, 600);
  if (!within) {
    return NextResponse.json(
      { error: "Too many searches from here. Try again in a few minutes." },
      { status: 429 },
    );
  }

  const form = await req.formData().catch(() => null);
  const selfie = form?.get("selfie");
  if (!(selfie instanceof File)) {
    return NextResponse.json({ error: "selfie is required" }, { status: 400 });
  }
  if (selfie.size > 12 * 1024 * 1024) {
    return NextResponse.json({ error: "That image is too large." }, { status: 413 });
  }

  let embedding: number[];
  try {
    const face = await embedSelfie(Buffer.from(await selfie.arrayBuffer()), selfie.name);
    embedding = face.embedding;
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    // The worker returns 4xx for "no face here", which is a user-fixable
    // situation and deserves better than a stack trace.
    return NextResponse.json(
      {
        error: /no face|4\d\d/i.test(message)
          ? "Couldn't find a face in that photo. Try a clearer, front-facing one."
          : "Face matching is unavailable right now. Please try again shortly.",
      },
      { status: 422 },
    );
  }

  const matches = await matchSelfie(event.id, embedding);

  return NextResponse.json({
    matches,
    allow_downloads: event.allow_downloads,
    needs_download_pin: event.has_download_pin,
    allow_delete_requests: event.allow_delete_requests,
    event: { name: event.name, share_slug: event.share_slug },
  });
}
