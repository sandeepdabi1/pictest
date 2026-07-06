import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { hashPassword, setSessionCookie } from "@/lib/auth";
import { rateLimit, clientIp } from "@/lib/ratelimit";

export const runtime = "nodejs";

/** Photographer signup: { name, email, password }. */
export async function POST(req: NextRequest) {
  // Keep bots from mass-creating accounts.
  if (!(await rateLimit(`register-ip:${clientIp(req)}`, 5, 900))) {
    return NextResponse.json(
      { error: "too many signups from this network — try again later" },
      { status: 429 },
    );
  }

  const body = await req.json().catch(() => ({}));
  const name = (body.name ?? "").toString().trim();
  const email = (body.email ?? "").toString().trim().toLowerCase();
  const password = (body.password ?? "").toString();

  if (!name) return NextResponse.json({ error: "name is required" }, { status: 400 });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
    return NextResponse.json({ error: "valid email is required" }, { status: 400 });
  if (password.length < 8)
    return NextResponse.json({ error: "password must be at least 8 characters" }, { status: 400 });

  const passwordHash = await hashPassword(password);
  try {
    const [user] = await query<{ id: string; role: string; name: string }>(
      `INSERT INTO users (role, name, email, password_hash, login_type, is_email_verified)
       VALUES ('photographer', $1, $2, $3, 'email', false)
       RETURNING id, role, name`,
      [name, email, passwordHash],
    );
    await setSessionCookie({ id: user.id, role: "photographer", name: user.name });
    return NextResponse.json({ user }, { status: 201 });
  } catch (err: unknown) {
    if (err && typeof err === "object" && "code" in err && err.code === "23505") {
      return NextResponse.json({ error: "email already registered" }, { status: 409 });
    }
    throw err;
  }
}
