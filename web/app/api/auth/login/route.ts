import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { verifyPassword, setSessionCookie, Role } from "@/lib/auth";
import { rateLimit, clientIp } from "@/lib/ratelimit";

export const runtime = "nodejs";

/** Photographer login: { email, password }. */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const email = (body.email ?? "").toString().trim().toLowerCase();
  const password = (body.password ?? "").toString();

  if (!email || !password)
    return NextResponse.json({ error: "email and password are required" }, { status: 400 });

  // Brute-force guard: per-account and per-IP windows.
  const [perAccount, perIp] = await Promise.all([
    rateLimit(`login:${email}`, 5, 300),
    rateLimit(`login-ip:${clientIp(req)}`, 20, 300),
  ]);
  if (!perAccount || !perIp) {
    return NextResponse.json(
      { error: "too many login attempts — wait a few minutes and try again" },
      { status: 429 },
    );
  }

  const [user] = await query<{
    id: string;
    role: Role;
    name: string;
    password_hash: string | null;
  }>(`SELECT id, role, name, password_hash FROM users WHERE email = $1`, [email]);

  // Same response whether the email is unknown or the password is wrong.
  if (!user || !(await verifyPassword(password, user.password_hash))) {
    return NextResponse.json({ error: "invalid email or password" }, { status: 401 });
  }

  await setSessionCookie({ id: user.id, role: user.role, name: user.name });
  return NextResponse.json({ user: { id: user.id, role: user.role, name: user.name } });
}
