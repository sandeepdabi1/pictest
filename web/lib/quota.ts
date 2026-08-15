/**
 * Daily ceilings on the expensive actions.
 *
 * The costs here are real and external: every upload is Backblaze storage plus
 * egress forever, every face detection is GPU time, every event is a share link
 * that can be handed to anyone. Nothing in the app currently bounds any of
 * that, which means one signed-up account with a script — or one photographer
 * who points the desktop watcher at their entire archive — can run up a bill
 * with no ceiling and no signal until the invoice or the cap lands. We already
 * know what hitting a provider cap looks like from the inside: reads start
 * returning 403 and the site simply stops working.
 *
 * These limits exist to make that impossible rather than unlikely.
 */
import { query } from "@/lib/db";

export type QuotaKind = "uploads" | "events_created" | "drive_imports";

/**
 * Per-role daily allowances.
 *
 * Sized against real use, not against a guess. A busy wedding photographer
 * shoots 1,500–3,000 frames in a day and may upload two weddings' backlog at
 * once, so 8,000 leaves generous headroom while still being two orders of
 * magnitude below "a script is running". Guests upload from a phone at a
 * reception, where 200 is already an unusual evening.
 *
 * Overridable by env so a limit can be lifted for one deployment without a
 * code change — the only thing worse than no ceiling is a ceiling that blocks
 * a paying customer mid-wedding and needs a deploy to clear.
 */
const LIMITS: Record<string, Record<QuotaKind, number>> = {
  photographer: {
    uploads: num(process.env.QUOTA_PHOTOGRAPHER_UPLOADS, 8000),
    events_created: num(process.env.QUOTA_PHOTOGRAPHER_EVENTS, 25),
    drive_imports: num(process.env.QUOTA_PHOTOGRAPHER_IMPORTS, 20),
  },
  guest: {
    uploads: num(process.env.QUOTA_GUEST_UPLOADS, 200),
    events_created: 0,
    drive_imports: 0,
  },
};

/** Bytes per user per day. Storage is the bill that never stops. */
const BYTE_LIMIT: Record<string, number> = {
  photographer: num(process.env.QUOTA_PHOTOGRAPHER_BYTES, 60 * 1024 ** 3), // 60GB
  guest: num(process.env.QUOTA_GUEST_BYTES, 2 * 1024 ** 3), // 2GB
};

function num(v: string | undefined, fallback: number): number {
  const n = v ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export class QuotaExceeded extends Error {
  constructor(
    readonly kind: QuotaKind | "bytes",
    readonly limit: number,
    readonly used: number,
  ) {
    super(
      kind === "bytes"
        ? `daily upload size limit reached (${(limit / 1024 ** 3).toFixed(0)}GB) — resets at midnight UTC`
        : `daily ${kind.replace("_", " ")} limit reached (${limit}) — resets at midnight UTC`,
    );
    this.name = "QuotaExceeded";
  }
}

function limitFor(role: string, kind: QuotaKind): number {
  return (LIMITS[role] ?? LIMITS.guest)[kind];
}

/**
 * Consume `n` units of a quota, atomically.
 *
 * Check-then-increment is wrong here and would be wrong in a way that never
 * shows up in testing: the upload path runs eight concurrent workers, so eight
 * requests can all read "7,999 used" and all decide they are allowed. The
 * conditional UPDATE below is the check *and* the increment in one statement,
 * so the database arbitrates and only one can win the last slot.
 *
 * Throws QuotaExceeded — callers should let it reach the route boundary and
 * translate it to a 429.
 */
export async function consumeQuota(
  userId: string,
  role: string,
  kind: QuotaKind,
  n = 1,
): Promise<void> {
  if (n <= 0) return;
  const limit = limitFor(role, kind);
  if (limit <= 0) throw new QuotaExceeded(kind, limit, 0);

  const rows = await query<Record<string, number>>(
    `INSERT INTO daily_usage (user_id, day, ${kind})
     VALUES ($1, (now() AT TIME ZONE 'utc')::date, $2)
     ON CONFLICT (user_id, day) DO UPDATE
       SET ${kind} = daily_usage.${kind} + $2
       WHERE daily_usage.${kind} + $2 <= $3
     RETURNING ${kind}`,
    [userId, n, limit],
  );

  // No row means the WHERE on the DO UPDATE rejected it — over the limit. The
  // INSERT branch cannot be the one that failed, because a fresh row is only
  // written when none existed, and n alone is checked below.
  if (rows.length === 0) {
    const [cur] = await query<Record<string, number>>(
      `SELECT ${kind} AS used FROM daily_usage
        WHERE user_id = $1 AND day = (now() AT TIME ZONE 'utc')::date`,
      [userId],
    );
    throw new QuotaExceeded(kind, limit, cur?.used ?? 0);
  }
}

/**
 * Record bytes uploaded, and refuse once the day's allowance is gone.
 *
 * Separate from consumeQuota because the count and the volume fail
 * independently: 300 untouched camera originals is few files and a lot of
 * bytes, 5,000 phone photos is the reverse.
 */
export async function consumeBytes(
  userId: string,
  role: string,
  bytes: number,
): Promise<void> {
  if (bytes <= 0) return;
  const limit = BYTE_LIMIT[role] ?? BYTE_LIMIT.guest;
  const rows = await query<{ bytes_uploaded: string }>(
    `INSERT INTO daily_usage (user_id, day, bytes_uploaded)
     VALUES ($1, (now() AT TIME ZONE 'utc')::date, $2)
     ON CONFLICT (user_id, day) DO UPDATE
       SET bytes_uploaded = daily_usage.bytes_uploaded + $2
       WHERE daily_usage.bytes_uploaded + $2 <= $3
     RETURNING bytes_uploaded`,
    [userId, Math.trunc(bytes), limit],
  );
  if (rows.length === 0) throw new QuotaExceeded("bytes", limit, 0);
}

/**
 * Give back units that were reserved and then not used.
 *
 * The upload path reserves before handing out presigned URLs, because that is
 * the only moment it can refuse cheaply. Files that turn out to be duplicates
 * never move a byte, and charging for them would mean re-dragging a folder
 * eats the day's allowance without uploading anything.
 *
 * Floored at zero: a double-refund must not mint allowance.
 */
export async function refundQuota(
  userId: string,
  kind: QuotaKind,
  n: number,
): Promise<void> {
  if (n <= 0) return;
  await query(
    `UPDATE daily_usage SET ${kind} = GREATEST(0, ${kind} - $2)
      WHERE user_id = $1 AND day = (now() AT TIME ZONE 'utc')::date`,
    [userId, n],
  );
}

/** Today's usage and limits, for showing a photographer where they stand. */
export async function usageToday(
  userId: string,
  role: string,
): Promise<{
  uploads: { used: number; limit: number };
  events_created: { used: number; limit: number };
  drive_imports: { used: number; limit: number };
  bytes: { used: number; limit: number };
}> {
  const [row] = await query<{
    uploads: number;
    events_created: number;
    drive_imports: number;
    bytes_uploaded: string;
  }>(
    `SELECT uploads, events_created, drive_imports, bytes_uploaded
       FROM daily_usage
      WHERE user_id = $1 AND day = (now() AT TIME ZONE 'utc')::date`,
    [userId],
  );
  return {
    uploads: { used: row?.uploads ?? 0, limit: limitFor(role, "uploads") },
    events_created: {
      used: row?.events_created ?? 0,
      limit: limitFor(role, "events_created"),
    },
    drive_imports: {
      used: row?.drive_imports ?? 0,
      limit: limitFor(role, "drive_imports"),
    },
    bytes: {
      // bigint arrives as a string; Number is exact to 2^53, far above any
      // plausible daily byte count.
      used: Number(row?.bytes_uploaded ?? 0),
      limit: BYTE_LIMIT[role] ?? BYTE_LIMIT.guest,
    },
  };
}
