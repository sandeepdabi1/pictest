import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { guestKey } from "@/lib/guestpass";
import { resolveGuestEvent } from "@/lib/guestevent";
import { rateLimit, clientIp } from "@/lib/ratelimit";

export const runtime = "nodejs";

/**
 * "Can I see this gallery?" — the knock on the door for a private or
 * invite-only event.
 *
 * Deliberately available even to someone with no account: a wedding guest who
 * was sent the link by a cousin should be able to ask without signing up first.
 * They are identified by the signed anonymous key, which is enough to
 * rate-limit them and enough to recognise the same person asking twice.
 *
 * Body: { name?, message? }
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const event = await resolveGuestEvent(slug);
  if (!event) return NextResponse.json({ error: "not found" }, { status: 404 });

  if (!(await rateLimit(`accessreq:${event.id}:${clientIp(req)}`, 5, 3600))) {
    return NextResponse.json({ error: "Too many requests." }, { status: 429 });
  }

  const body = await req.json().catch(() => ({}));
  const user = await getCurrentUser();
  const key = await guestKey();
  const label =
    (typeof body.name === "string" && body.name.trim().slice(0, 80)) || user?.name || null;
  const message =
    typeof body.message === "string" ? body.message.trim().slice(0, 500) : null;

  // Re-asking is a no-op rather than a second row — the partial unique index on
  // pending requests means an impatient guest cannot fill the photographer's
  // queue with copies of themselves.
  const [row] = await query<{ id: string }>(
    `INSERT INTO event_access_requests
       (event_id, user_id, requester_key, requester_label, message)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (event_id, requester_key) WHERE status = 'pending' DO NOTHING
     RETURNING id`,
    [event.id, user?.id ?? null, key, label, message],
  );

  return NextResponse.json({ ok: true, already: !row });
}

/** Has this visitor already asked? Drives the button state. */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const event = await resolveGuestEvent(slug);
  if (!event) return NextResponse.json({ error: "not found" }, { status: 404 });

  const key = await guestKey();
  const [row] = await query<{ status: string }>(
    `SELECT status FROM event_access_requests
      WHERE event_id = $1 AND requester_key = $2
      ORDER BY created_at DESC LIMIT 1`,
    [event.id, key],
  );
  return NextResponse.json({ status: row?.status ?? null });
}
