import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { setSessionCookie, type Role } from "@/lib/auth";
import { verifyFirebaseIdToken, firebaseServerConfigured } from "@/lib/firebase-verify";
import { normalizePhone } from "@/lib/phone";
import { rateLimit, clientIp } from "@/lib/ratelimit";

export const runtime = "nodejs";

/**
 * Phone login via Firebase Phone Auth. The browser completes the SMS OTP with
 * Google (who send the message — no Twilio, no DLT) and posts the resulting
 * ID token here. We verify it server-side, then find-or-create the user by
 * phone and issue our own session cookie — same session model as email OTP, so
 * everything downstream (roles, gating) is unchanged.
 *
 * Body: { idToken }
 */
export async function POST(req: NextRequest) {
  if (!firebaseServerConfigured()) {
    return NextResponse.json({ error: "phone login is not enabled yet" }, { status: 503 });
  }

  // A valid token is Google-issued, but still rate-limit by IP to blunt abuse.
  if (!(await rateLimit(`fbphone-ip:${clientIp(req)}`, 20, 600))) {
    return NextResponse.json({ error: "too many attempts — wait a few minutes" }, { status: 429 });
  }

  const body = await req.json().catch(() => ({}));
  const idToken = (body.idToken ?? "").toString();
  if (!idToken) {
    return NextResponse.json({ error: "idToken is required" }, { status: 400 });
  }

  const identity = await verifyFirebaseIdToken(idToken);
  if (!identity || !identity.phone) {
    return NextResponse.json({ error: "invalid or expired phone verification" }, { status: 401 });
  }

  // Re-normalize defensively; Firebase already returns E.164, but this keeps
  // the stored value byte-identical to the email-OTP path's phone format.
  const phone = normalizePhone(identity.phone) ?? identity.phone;

  const [user] = await query<{ id: string; role: Role; name: string }>(
    `INSERT INTO users (role, name, phone, password_hash, login_type)
     VALUES ('photographer', $1, $2, NULL, 'firebase-phone')
     ON CONFLICT (phone) WHERE phone IS NOT NULL DO UPDATE SET login_type = users.login_type
     RETURNING id, role, name`,
    [phone, phone],
  );

  await setSessionCookie({ id: user.id, role: user.role, name: user.name });
  return NextResponse.json({ user });
}
