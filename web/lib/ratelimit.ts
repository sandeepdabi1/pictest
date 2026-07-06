/**
 * Fixed-window rate limiting backed by the rate_limits table (see migration
 * 004). DB-backed because Vercel functions don't share memory — an in-process
 * counter would reset on every cold start and never limit anything.
 */
import type { NextRequest } from "next/server";
import { query } from "@/lib/db";

/**
 * Count a hit against `key` and report whether it stays within `max` hits per
 * `windowSec`. One statement: expired windows restart, live ones increment.
 */
export async function rateLimit(key: string, max: number, windowSec: number): Promise<boolean> {
  const [row] = await query<{ count: number }>(
    `INSERT INTO rate_limits (key, window_start, count) VALUES ($1, now(), 1)
     ON CONFLICT (key) DO UPDATE SET
       count        = CASE WHEN rate_limits.window_start < now() - make_interval(secs => $2)
                           THEN 1 ELSE rate_limits.count + 1 END,
       window_start = CASE WHEN rate_limits.window_start < now() - make_interval(secs => $2)
                           THEN now() ELSE rate_limits.window_start END
     RETURNING count`,
    [key, windowSec],
  );
  return row.count <= max;
}

/** Best-effort client IP for keying limits (Vercel sets x-forwarded-for). */
export function clientIp(req: NextRequest): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "unknown"
  );
}
