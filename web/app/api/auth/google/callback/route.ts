import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { signSession, SESSION_COOKIE, OAUTH_STATE_COOKIE, type Role } from "@/lib/auth";
import { getBaseUrl } from "@/lib/share";

export const runtime = "nodejs";

/**
 * Step 2 of "Continue with Google": Google redirects back here with a one-time
 * `code`. We exchange it (server↔Google, with our client secret) for an
 * id_token, read the verified email/name from it, find-or-create the user, and
 * set the same session cookie password logins use.
 */
export async function GET(req: NextRequest) {
  const base = getBaseUrl(req);
  const fail = (reason: string) =>
    NextResponse.redirect(`${base}/login?error=${encodeURIComponent(reason)}`);

  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state");
  const expected = req.cookies.get(OAUTH_STATE_COOKIE)?.value;
  if (!code || !state || !expected || state !== expected) return fail("google-state");

  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) return fail("google-not-configured");

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: `${base}/api/auth/google/callback`,
      grant_type: "authorization_code",
    }),
  });
  if (!tokenRes.ok) return fail("google-token");
  const { id_token: idToken } = (await tokenRes.json()) as { id_token?: string };
  if (!idToken) return fail("google-token");

  // The id_token arrived directly from Google's token endpoint over TLS, so
  // per OIDC §3.1.3.7 its payload can be trusted without signature checks.
  let profile: { email?: string; email_verified?: boolean; name?: string };
  try {
    profile = JSON.parse(Buffer.from(idToken.split(".")[1], "base64url").toString());
  } catch {
    return fail("google-profile");
  }
  const email = profile.email?.trim().toLowerCase();
  if (!email || profile.email_verified === false) return fail("google-email");
  const name = profile.name?.trim() || email.split("@")[0];

  // Link by verified email: an existing account (password signup) keeps its
  // name/role; a first-time Google user gets a passwordless photographer row.
  const [user] = await query<{ id: string; role: Role; name: string }>(
    `INSERT INTO users (role, name, email, password_hash, login_type, is_email_verified)
     VALUES ('photographer', $1, $2, NULL, 'google', true)
     ON CONFLICT (email) DO UPDATE SET is_email_verified = true
     RETURNING id, role, name`,
    [name, email],
  );

  const token = await signSession({ id: user.id, role: user.role, name: user.name });
  const res = NextResponse.redirect(`${base}/`);
  res.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 7,
  });
  res.cookies.delete(OAUTH_STATE_COOKIE);
  return res;
}
