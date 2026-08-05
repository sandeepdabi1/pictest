import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { verifyPassword } from "@/lib/auth";
import { grantPass } from "@/lib/guestpass";
import { resolveGuestEvent } from "@/lib/guestevent";
import { rateLimit, clientIp } from "@/lib/ratelimit";

export const runtime = "nodejs";

/**
 * Verify a gallery password and, on success, issue the "view" pass cookie.
 *
 * Rate-limited per IP+event: the password is chosen by a photographer for a
 * wedding, so it is short and shared widely. Guessing is the realistic attack,
 * and a fixed window is what actually blunts it.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const event = await resolveGuestEvent(slug);
  if (!event) return NextResponse.json({ error: "not found" }, { status: 404 });

  const within = await rateLimit(`unlock:${event.id}:${clientIp(req)}`, 10, 600);
  if (!within) {
    return NextResponse.json(
      { error: "Too many attempts. Try again in a few minutes." },
      { status: 429 },
    );
  }

  if (!event.has_gallery_password) {
    return NextResponse.json({ ok: true, note: "no password set" });
  }

  const body = await req.json().catch(() => ({}));
  const password = typeof body.password === "string" ? body.password : "";

  const [row] = await query<{ gallery_password_hash: string | null }>(
    `SELECT gallery_password_hash FROM events WHERE id = $1`,
    [event.id],
  );
  if (!(await verifyPassword(password, row?.gallery_password_hash ?? null))) {
    return NextResponse.json({ error: "That password doesn't match." }, { status: 401 });
  }

  await grantPass("view", event.id);
  return NextResponse.json({ ok: true });
}
