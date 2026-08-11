import { NextRequest, NextResponse } from "next/server";
import { query, withTransaction } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";

export const runtime = "nodejs";

/**
 * Look up a transfer offer by its token, so the accept page can show what is
 * being offered before anyone commits. No auth: the token is the credential,
 * and the response deliberately reveals only the gallery name and the address
 * it was sent to.
 */
export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get("token") ?? "";
  if (!token) return NextResponse.json({ error: "token is required" }, { status: 400 });

  const [row] = await query<{
    name: string; to_email: string; from_name: string | null; expired: boolean;
  }>(
    `SELECT e.name, t.to_email, u.name AS from_name, (t.expires_at < now()) AS expired
       FROM event_transfers t
       JOIN events e ON e.id = t.event_id
       LEFT JOIN users u ON u.id = t.from_user_id
      WHERE t.token = $1 AND t.status = 'pending'`,
    [token],
  );
  if (!row || row.expired) {
    return NextResponse.json({ error: "That offer is no longer valid." }, { status: 404 });
  }
  return NextResponse.json({
    eventName: row.name, toEmail: row.to_email, fromName: row.from_name,
  });
}

/**
 * Accept or decline, addressed by token. Body: { token, decision }
 *
 * Lives on the collection route rather than under the event id because the
 * recipient does not yet have permission to read that event — the token is the
 * whole credential.
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json(
      { error: "Sign in or create an account to accept.", needsAuth: true },
      { status: 401 },
    );
  }

  const body = await req.json().catch(() => ({}));
  const token = String(body.token ?? "");
  const decision = body.decision === "accept" ? "accept" : "reject";
  if (!token) return NextResponse.json({ error: "token is required" }, { status: 400 });

  const [transfer] = await query<{
    id: string; event_id: string; from_user_id: string; to_email: string; expired: boolean;
  }>(
    `SELECT id, event_id, from_user_id, to_email, (expires_at < now()) AS expired
       FROM event_transfers WHERE token = $1 AND status = 'pending'`,
    [token],
  );
  if (!transfer) return NextResponse.json({ error: "That offer is no longer valid." }, { status: 404 });
  if (transfer.expired) {
    return NextResponse.json({ error: "That offer has expired." }, { status: 410 });
  }

  // The offer is addressed to an email, so the person accepting must actually
  // hold it — otherwise a leaked link hands somebody else's gallery away.
  const [me] = await query<{ email: string | null }>(
    `SELECT email FROM users WHERE id = $1`, [user.id]);
  if (!me?.email || me.email.toLowerCase() !== transfer.to_email.toLowerCase()) {
    return NextResponse.json(
      { error: `This offer was sent to ${transfer.to_email}. Sign in with that account.` },
      { status: 403 },
    );
  }

  if (decision === "reject") {
    await query(
      `UPDATE event_transfers SET status = 'rejected', resolved_at = now() WHERE id = $1`,
      [transfer.id],
    );
    return NextResponse.json({ ok: true, accepted: false });
  }

  await withTransaction(async (tx) => {
    await tx(`UPDATE events SET photographer_id = $2 WHERE id = $1`, [transfer.event_id, user.id]);
    // New owner in, previous owner demoted to admin rather than evicted — they
    // shot it, and they will still be the one the couple asks about it.
    await tx(
      `INSERT INTO event_members (event_id, user_id, role, can_upload, all_photos)
       VALUES ($1, $2, 'owner', true, true)
       ON CONFLICT (event_id, user_id) DO UPDATE
         SET role = 'owner', can_upload = true, all_photos = true,
             blocked_at = NULL, blocked_by = NULL`,
      [transfer.event_id, user.id],
    );
    await tx(
      `UPDATE event_members SET role = 'admin'
        WHERE event_id = $1 AND user_id = $2 AND role = 'owner'`,
      [transfer.event_id, transfer.from_user_id],
    );
    await tx(
      `UPDATE event_transfers SET status = 'accepted', resolved_at = now(), to_user_id = $2
        WHERE id = $1`,
      [transfer.id, user.id],
    );
  });

  return NextResponse.json({ ok: true, accepted: true, eventId: transfer.event_id });
}
