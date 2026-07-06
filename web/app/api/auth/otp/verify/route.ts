import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { setSessionCookie, type Role } from "@/lib/auth";
import { verifyOtp, normalizeEmail, normalizePhone } from "@/lib/otp";
import { rateLimit, clientIp } from "@/lib/ratelimit";

export const runtime = "nodejs";

/**
 * Redeem a one-time code: { channel, to, code } → session cookie.
 * Find-or-create mirrors the Google callback: a code proves control of the
 * destination, so the email/phone counts as verified.
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const channel = body.channel === "phone" ? "phone" : "email";
  const code = (body.code ?? "").toString().trim();
  const to =
    channel === "email"
      ? normalizeEmail((body.to ?? "").toString())
      : normalizePhone((body.to ?? "").toString());
  if (!to || !/^\d{6}$/.test(code)) {
    return NextResponse.json({ error: "destination and 6-digit code are required" }, { status: 400 });
  }

  if (!(await rateLimit(`otp-verify-ip:${clientIp(req)}`, 20, 600))) {
    return NextResponse.json({ error: "too many attempts — wait a few minutes" }, { status: 429 });
  }

  const result = await verifyOtp(`${channel}:${to}`, code);
  if (result !== "ok") {
    const message = {
      invalid: "wrong or already-used code",
      expired: "code expired — request a new one",
      "too-many-attempts": "too many wrong tries — request a new code",
    }[result];
    return NextResponse.json({ error: message }, { status: 401 });
  }

  const [user] =
    channel === "email"
      ? await query<{ id: string; role: Role; name: string }>(
          `INSERT INTO users (role, name, email, password_hash, login_type, is_email_verified)
           VALUES ('photographer', $1, $2, NULL, 'otp-email', true)
           ON CONFLICT (email) DO UPDATE SET is_email_verified = true
           RETURNING id, role, name`,
          [to.split("@")[0], to],
        )
      : await query<{ id: string; role: Role; name: string }>(
          `INSERT INTO users (role, name, phone, password_hash, login_type)
           VALUES ('photographer', $1, $2, NULL, 'otp-phone')
           ON CONFLICT (phone) WHERE phone IS NOT NULL DO UPDATE SET login_type = users.login_type
           RETURNING id, role, name`,
          [to, to],
        );

  await setSessionCookie({ id: user.id, role: user.role, name: user.name });
  return NextResponse.json({ user });
}
