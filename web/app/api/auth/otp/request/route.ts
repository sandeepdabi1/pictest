import { NextRequest, NextResponse } from "next/server";
import { issueOtp, normalizeEmail, normalizePhone } from "@/lib/otp";
import { rateLimit, clientIp } from "@/lib/ratelimit";
import { emailConfigured, sendEmail } from "@/lib/mailer";
import { smsConfigured, sendSms } from "@/lib/sms";

export const runtime = "nodejs";

/**
 * Send a one-time login code: { channel: "email"|"phone", to }.
 * Tightly rate-limited — codes are only 6 digits, so request/verify volume is
 * the whole defense. Responses stay generic to avoid leaking who has accounts.
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const channel = body.channel === "phone" ? "phone" : "email";
  const to =
    channel === "email"
      ? normalizeEmail((body.to ?? "").toString())
      : normalizePhone((body.to ?? "").toString());
  if (!to) {
    return NextResponse.json(
      { error: channel === "email" ? "valid email is required" : "valid mobile number is required" },
      { status: 400 },
    );
  }

  const identifier = `${channel}:${to}`;
  const [perDest, perIp] = await Promise.all([
    rateLimit(`otp-req:${identifier}`, 3, 600), // 3 codes per destination / 10 min
    rateLimit(`otp-req-ip:${clientIp(req)}`, 10, 600), // 10 per IP / 10 min
  ]);
  if (!perDest || !perIp) {
    return NextResponse.json(
      { error: "too many code requests — wait a few minutes and try again" },
      { status: 429 },
    );
  }

  const code = await issueOtp(identifier);
  const message = `${code} is your WeSharePhotos login code. It expires in 10 minutes.`;

  const configured = channel === "email" ? emailConfigured() : smsConfigured();
  if (!configured) {
    if (process.env.NODE_ENV !== "production") {
      // Local testing without an SMTP/Twilio account: code goes to the server log.
      console.log(`[otp] DEV ONLY — code for ${identifier}: ${code}`);
      return NextResponse.json({ ok: true, dev: true });
    }
    return NextResponse.json(
      { error: `${channel === "email" ? "email" : "SMS"} login is not enabled yet` },
      { status: 503 },
    );
  }

  try {
    if (channel === "email") await sendEmail(to, "Your WeSharePhotos login code", message);
    else await sendSms(to, message);
  } catch (err) {
    console.error("[otp] send failed:", err);
    return NextResponse.json({ error: "could not send the code — try again" }, { status: 502 });
  }
  return NextResponse.json({ ok: true });
}
