import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { joinEvent, can } from "@/lib/membership";
import { guestKey } from "@/lib/guestpass";
import { rateLimit, clientIp } from "@/lib/ratelimit";

export const runtime = "nodejs";

/**
 * Join an event by its spoken six-character code.
 *
 * The code is short enough to read across a noisy reception, which is exactly
 * what makes it weak: six characters from a 30-letter alphabet is ~594 million
 * combinations, guessable by a script in hours if nothing stopped it. Three
 * things do:
 *
 *   - a hard rate limit per IP, so guessing costs real time;
 *   - an optional expiry, so a code stops working after the wedding;
 *   - the code grants MEMBERSHIP, not the photos. An invite-only event still
 *     routes the joiner into the approval queue.
 *
 * Body: { code, name? }
 */
export async function POST(req: NextRequest) {
  const ip = clientIp(req);
  // Deliberately tight. A guest types their code once, maybe twice if they
  // fumble it; anything beyond that is somebody probing the space.
  if (!(await rateLimit(`join:${ip}`, 12, 600))) {
    return NextResponse.json(
      { error: "Too many attempts. Wait a few minutes and try again." },
      { status: 429 },
    );
  }

  const body = await req.json().catch(() => ({}));
  const code = String(body.code ?? "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (code.length !== 6) {
    return NextResponse.json({ error: "That code doesn't look right." }, { status: 400 });
  }

  const [event] = await query<{
    id: string;
    name: string;
    share_slug: string;
    invite_only: boolean;
    link_joins_directly: boolean;
    expired: boolean;
  }>(
    `SELECT id, name, share_slug, invite_only, link_joins_directly,
            (join_code_expires_at IS NOT NULL AND join_code_expires_at < now()) AS expired
       FROM events WHERE join_code = $1`,
    [code],
  );
  // Same answer for "no such code" and "expired code": telling a guesser which
  // codes exist is the one thing that makes the space worth searching.
  if (!event || event.expired) {
    return NextResponse.json({ error: "That code isn't valid." }, { status: 404 });
  }

  const user = await getCurrentUser();
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 80) : null;

  // No account: the guest still gets in, they just do it as a visitor rather
  // than a member. Requiring a signup here would defeat the whole product.
  if (!user) {
    await guestKey(); // mint the anonymous identity now, so favourites work
    return NextResponse.json({
      ok: true,
      requiresApproval: false,
      anonymous: true,
      slug: event.share_slug,
      name: event.name,
    });
  }

  const existing = await can(event.id, user.id);
  if (existing.blocked) {
    return NextResponse.json(
      { error: "Your access to this gallery was removed." },
      { status: 403 },
    );
  }
  if (existing.role) {
    return NextResponse.json({
      ok: true, alreadyMember: true, slug: event.share_slug, name: event.name,
    });
  }

  // Invite-only, or a gallery where the link alone isn't enough: the code gets
  // you into the queue, not into the photos.
  if (event.invite_only || !event.link_joins_directly) {
    const key = await guestKey();
    await query(
      `INSERT INTO event_access_requests
         (event_id, user_id, requester_key, requester_label)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (event_id, requester_key) WHERE status = 'pending' DO NOTHING`,
      [event.id, user.id, key, name ?? user.name],
    );
    return NextResponse.json({
      ok: true, requiresApproval: true, name: event.name,
    });
  }

  await joinEvent(event.id, user.id, { displayName: name });
  return NextResponse.json({
    ok: true, joined: true, slug: event.share_slug, name: event.name,
  });
}

/** Look a code up without joining, so the UI can confirm before committing. */
export async function GET(req: NextRequest) {
  const code = (req.nextUrl.searchParams.get("code") ?? "")
    .trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (code.length !== 6) {
    return NextResponse.json({ error: "invalid code" }, { status: 400 });
  }
  if (!(await rateLimit(`join-peek:${clientIp(req)}`, 20, 600))) {
    return NextResponse.json({ error: "Too many attempts." }, { status: 429 });
  }

  const [event] = await query<{ name: string; invite_only: boolean }>(
    `SELECT name, invite_only FROM events
      WHERE join_code = $1
        AND (join_code_expires_at IS NULL OR join_code_expires_at > now())`,
    [code],
  );
  if (!event) return NextResponse.json({ error: "That code isn't valid." }, { status: 404 });
  return NextResponse.json({ name: event.name, requiresApproval: event.invite_only });
}
