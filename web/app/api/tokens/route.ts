import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { issueToken, listTokens, revokeToken } from "@/lib/apitoken";

export const runtime = "nodejs";

/** Tokens this photographer holds. Hints only — never anything usable. */
export async function GET() {
  const user = await getCurrentUser();
  if (!user || user.role !== "photographer") {
    return NextResponse.json({ error: "photographer login required" }, { status: 401 });
  }
  return NextResponse.json({ tokens: await listTokens(user.id) });
}

/**
 * Mint a token for the desktop watcher.
 *
 * Requires a real session, never another token: a token that can mint tokens
 * turns one stolen laptop config into permanent access that revoking the
 * original does not undo.
 *
 * Body: { name, eventId? }
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || user.role !== "photographer") {
    return NextResponse.json({ error: "photographer login required" }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  const name = (body.name ?? "Desktop watcher").toString();
  const eventId = body.eventId ? body.eventId.toString() : null;

  if (eventId) {
    const [event] = await query<{ id: string }>(
      `SELECT id FROM events WHERE id = $1 AND photographer_id = $2`,
      [eventId, user.id],
    );
    if (!event) return NextResponse.json({ error: "event not found" }, { status: 404 });
  }

  const { token, id, hint } = await issueToken(user.id, name, eventId);
  // `token` appears in this response and nowhere else, ever.
  return NextResponse.json({ id, token, hint, eventId }, { status: 201 });
}

/** Revoke. Body: { id } */
export async function DELETE(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || user.role !== "photographer") {
    return NextResponse.json({ error: "photographer login required" }, { status: 401 });
  }
  const body = await req.json().catch(() => ({}));
  const ok = await revokeToken(user.id, (body.id ?? "").toString());
  return NextResponse.json({ ok }, { status: ok ? 200 : 404 });
}
