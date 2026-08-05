import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { verifyPassword } from "@/lib/auth";
import { grantPass, hasPass, isValidPin } from "@/lib/guestpass";
import { resolveGuestEvent } from "@/lib/guestevent";
import { rateLimit, clientIp } from "@/lib/ratelimit";

export const runtime = "nodejs";

/**
 * Whether this guest still owes the download PIN.
 *
 * The pass cookie is httpOnly, so the client can't read it directly — without
 * this the gallery would have to discover the gate by firing a download and
 * catching the 428, which on a large original means the server buffers the
 * whole file just to refuse it.
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const event = await resolveGuestEvent(slug);
  if (!event) return NextResponse.json({ error: "not found" }, { status: 404 });

  const required = event.has_download_pin;
  return NextResponse.json({
    required,
    cleared: required ? await hasPass("download", event.id) : true,
  });
}

/**
 * Verify the 4-digit download PIN and, on success, issue the "download" pass.
 *
 * A 4-digit PIN is 10,000 possibilities, so the rate limit is the whole
 * defence, not the hash: five tries per ten minutes puts an exhaustive search
 * out of reach while staying invisible to a guest who simply mistyped.
 *
 * The PIN gates downloads only. It is never checked for viewing — a guest who
 * fails it keeps browsing, they just can't take the files. That separation is
 * the reason this is a distinct route and a distinct cookie from /unlock.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const event = await resolveGuestEvent(slug);
  if (!event) return NextResponse.json({ error: "not found" }, { status: 404 });

  const within = await rateLimit(`pin:${event.id}:${clientIp(req)}`, 5, 600);
  if (!within) {
    return NextResponse.json(
      { error: "Too many attempts. Try again in a few minutes." },
      { status: 429 },
    );
  }

  if (!event.has_download_pin) {
    return NextResponse.json({ ok: true, note: "no PIN set" });
  }

  const body = await req.json().catch(() => ({}));
  const pin = body.pin;
  if (!isValidPin(pin)) {
    return NextResponse.json({ error: "Enter the 4-digit PIN." }, { status: 400 });
  }

  const [row] = await query<{ download_pin_hash: string | null }>(
    `SELECT download_pin_hash FROM events WHERE id = $1`,
    [event.id],
  );
  if (!(await verifyPassword(pin, row?.download_pin_hash ?? null))) {
    return NextResponse.json({ error: "That PIN doesn't match." }, { status: 401 });
  }

  await grantPass("download", event.id);
  return NextResponse.json({ ok: true });
}
