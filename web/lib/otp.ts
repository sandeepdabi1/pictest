/**
 * One-time login codes: 6 digits, 10-minute expiry, 5 verify attempts, one
 * live code per destination. Only an HMAC of the code is stored, so a leaked
 * DB row can't be replayed as a login.
 */
import { createHmac, randomInt, timingSafeEqual } from "crypto";
import { query } from "@/lib/db";

const TTL_MINUTES = 10;
const MAX_ATTEMPTS = 5;

function hashCode(identifier: string, code: string): string {
  const secret = process.env.AUTH_SECRET ?? "dev-insecure-secret-change-me";
  return createHmac("sha256", secret).update(`${identifier}:${code}`).digest("hex");
}

/** Mint (or replace) the live code for a destination and return the plaintext
 *  code exactly once, for the caller to send. */
export async function issueOtp(identifier: string): Promise<string> {
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await query(
    `INSERT INTO otp_codes (identifier, code_hash, attempts, expires_at)
     VALUES ($1, $2, 0, now() + make_interval(mins => ${TTL_MINUTES}))
     ON CONFLICT (identifier) DO UPDATE SET
       code_hash = EXCLUDED.code_hash, attempts = 0,
       expires_at = EXCLUDED.expires_at, created_at = now()`,
    [identifier, hashCode(identifier, code)],
  );
  return code;
}

export type OtpResult = "ok" | "invalid" | "expired" | "too-many-attempts";

/** Check a submitted code. Attempts are counted before comparing, so guessing
 *  burns the budget even when wrong; a correct code consumes the row. */
export async function verifyOtp(identifier: string, code: string): Promise<OtpResult> {
  const [row] = await query<{ code_hash: string; attempts: number; expired: boolean }>(
    `UPDATE otp_codes SET attempts = attempts + 1
     WHERE identifier = $1
     RETURNING code_hash, attempts, expires_at < now() AS expired`,
    [identifier],
  );
  if (!row) return "invalid";
  if (row.expired) return "expired";
  if (row.attempts > MAX_ATTEMPTS) return "too-many-attempts";

  const expected = Buffer.from(row.code_hash, "hex");
  const actual = Buffer.from(hashCode(identifier, code), "hex");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return "invalid";

  await query(`DELETE FROM otp_codes WHERE identifier = $1`, [identifier]);
  return "ok";
}

/* ---- destination normalization ------------------------------------------- */

export function normalizeEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? email : null;
}

/** Accepts "+<countrycode><number>" or bare 10-digit Indian mobiles (→ +91). */
export function normalizePhone(raw: string): string | null {
  const digits = raw.replace(/[\s()-]/g, "");
  if (/^\+[1-9]\d{7,14}$/.test(digits)) return digits;
  if (/^[6-9]\d{9}$/.test(digits)) return `+91${digits}`;
  return null;
}
