/**
 * Auth primitives: password hashing (scrypt, no native deps), session JWTs
 * (jose, HS256) carried in an httpOnly cookie, and request-side helpers.
 */
import { cookies } from "next/headers";
import { scrypt, randomBytes, timingSafeEqual } from "crypto";
import { promisify } from "util";
import { SignJWT, jwtVerify } from "jose";

const scryptAsync = promisify(scrypt);

export const SESSION_COOKIE = "pictest_session";
/** CSRF nonce parked between the Google redirect and its callback. */
export const OAUTH_STATE_COOKIE = "pictest_oauth_state";
const SESSION_TTL = "7d";

const secret = new TextEncoder().encode(
  process.env.AUTH_SECRET ?? "dev-insecure-secret-change-me",
);

export type Role = "photographer" | "guest";

export interface SessionUser {
  id: string;
  role: Role;
  name: string;
}

/* ---- password hashing (scrypt: "scrypt:<saltHex>:<hashHex>") ------------- */

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const dk = (await scryptAsync(password, salt, 64)) as Buffer;
  return `scrypt:${salt.toString("hex")}:${dk.toString("hex")}`;
}

export async function verifyPassword(
  password: string,
  stored: string | null,
): Promise<boolean> {
  if (!stored) return false;
  const [scheme, saltHex, hashHex] = stored.split(":");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const dk = (await scryptAsync(password, Buffer.from(saltHex, "hex"), 64)) as Buffer;
  return dk.length === expected.length && timingSafeEqual(dk, expected);
}

/* ---- session JWTs -------------------------------------------------------- */

export async function signSession(user: SessionUser): Promise<string> {
  return new SignJWT({ role: user.role, name: user.name })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime(SESSION_TTL)
    .sign(secret);
}

export async function verifySession(token: string): Promise<SessionUser | null> {
  try {
    const { payload } = await jwtVerify(token, secret);
    if (!payload.sub) return null;
    return { id: payload.sub, role: payload.role as Role, name: String(payload.name ?? "") };
  } catch {
    return null;
  }
}

/* ---- cookie helpers (route handlers / server actions) -------------------- */

export async function setSessionCookie(user: SessionUser): Promise<void> {
  const token = await signSession(user);
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 7,
  });
}

export async function clearSessionCookie(): Promise<void> {
  const jar = await cookies();
  jar.delete(SESSION_COOKIE);
}

/** Current user from the session cookie, or null. */
export async function getCurrentUser(): Promise<SessionUser | null> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return verifySession(token);
}

/** Like getCurrentUser but throws a typed 401 marker if absent / wrong role. */
export class AuthError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function requireUser(role?: Role): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) throw new AuthError(401, "Not authenticated");
  if (role && user.role !== role) throw new AuthError(403, `Requires ${role} account`);
  return user;
}
