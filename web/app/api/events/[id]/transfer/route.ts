import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { query, withTransaction } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { requireAccess, AccessError } from "@/lib/membership";
import { sendEmail, emailConfigured } from "@/lib/mailer";
import { getBaseUrl } from "@/lib/share";

export const runtime = "nodejs";

function fail(err: unknown) {
  if (err instanceof AccessError) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  console.error("transfer:", err);
  return NextResponse.json({ error: "something went wrong" }, { status: 500 });
}

/** Any outstanding transfer on this event. */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const user = await getCurrentUser();
  try {
    await requireAccess(id, user?.id ?? null, "administer");
    const [row] = await query(
      `SELECT id, to_email, status, created_at, expires_at
         FROM event_transfers WHERE event_id = $1 AND status = 'pending'`,
      [id],
    );
    return NextResponse.json({ transfer: row ?? null });
  } catch (err) {
    return fail(err);
  }
}

/**
 * Offer the event to somebody else. Owner only. Body: { email }
 *
 * An offer, not a handover. An event carries storage cost and responsibility
 * for other people's photographs, so it cannot be pushed onto someone who has
 * not said yes — hence the token, the email, and the separate accept step.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const user = await getCurrentUser();
  try {
    // "own", not "administer": an admin runs the gallery, they don't get to
    // give it away.
    await requireAccess(id, user?.id ?? null, "own");

    const body = await req.json().catch(() => ({}));
    const email = String(body.email ?? "").trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
    }

    const [me] = await query<{ email: string | null }>(
      `SELECT email FROM users WHERE id = $1`, [user!.id]);
    if (me?.email?.toLowerCase() === email) {
      return NextResponse.json({ error: "That's you." }, { status: 400 });
    }

    // Resolve now if they already have an account; NULL means they'll sign up
    // first and the token still identifies the offer.
    const [recipient] = await query<{ id: string }>(
      `SELECT id FROM users WHERE lower(email) = $1`, [email]);

    const token = randomBytes(24).toString("base64url");
    const [transfer] = await query<{ id: string }>(
      `INSERT INTO event_transfers (event_id, from_user_id, to_user_id, to_email, token)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (event_id) WHERE status = 'pending' DO UPDATE
         SET to_email = EXCLUDED.to_email,
             to_user_id = EXCLUDED.to_user_id,
             token = EXCLUDED.token,
             created_at = now(),
             expires_at = now() + interval '14 days'
       RETURNING id`,
      [id, user!.id, recipient?.id ?? null, email, token],
    );

    const [event] = await query<{ name: string }>(`SELECT name FROM events WHERE id = $1`, [id]);
    const link = `${getBaseUrl(req)}/transfer/${token}`;
    if (emailConfigured()) {
      try {
        await sendEmail(
          email,
          `You've been offered the gallery "${event.name}"`,
          `${user!.name} wants to hand over the WeSharePhotos gallery "${event.name}" to you.\n\n` +
            `Accept or decline: ${link}\n\n` +
            `Accepting makes you the owner: you'll control the settings, the sharing, ` +
            `and the storage it uses. The offer expires in 14 days.\n`,
        );
      } catch (err) {
        console.error("transfer email failed:", err);
      }
    }

    // The link is returned regardless, so the offer still works if mail is down
    // or the address bounces — the owner can pass it on themselves.
    return NextResponse.json({ ok: true, id: transfer.id, link, emailed: emailConfigured() });
  } catch (err) {
    return fail(err);
  }
}

/** Cancel an outstanding offer. Owner only. */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const user = await getCurrentUser();
  try {
    await requireAccess(id, user?.id ?? null, "own");
    await query(
      `UPDATE event_transfers SET status = 'cancelled', resolved_at = now()
        WHERE event_id = $1 AND status = 'pending'`,
      [id],
    );
    return NextResponse.json({ ok: true });
  } catch (err) {
    return fail(err);
  }
}
