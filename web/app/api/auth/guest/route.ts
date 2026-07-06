import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser, setSessionCookie } from "@/lib/auth";

export const runtime = "nodejs";

/**
 * Lightweight guest identity so a visitor can favorite/comment without a full
 * account: { name, phone? }. If already signed in, reuse that session.
 */
export async function POST(req: NextRequest) {
  const existing = await getCurrentUser();
  if (existing) return NextResponse.json({ user: existing });

  const body = await req.json().catch(() => ({}));
  const name = (body.name ?? "").toString().trim();
  const phone = body.phone ? body.phone.toString().trim() : null;
  if (!name) return NextResponse.json({ error: "name is required" }, { status: 400 });

  const [user] = await query<{ id: string; role: string; name: string }>(
    `INSERT INTO users (role, name, phone, login_type)
     VALUES ('guest', $1, $2, 'guest')
     RETURNING id, role, name`,
    [name, phone],
  );
  await setSessionCookie({ id: user.id, role: "guest", name: user.name });
  return NextResponse.json({ user }, { status: 201 });
}
