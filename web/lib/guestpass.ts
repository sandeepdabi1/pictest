/**
 * Signed, per-event cookies for the guest-side gates.
 *
 * Three separate passes, deliberately not one:
 *   view     — cleared the gallery password, may browse.
 *   download — cleared the 4-digit download PIN, may pull originals/ZIPs.
 *              Separate so a client can browse a locked gallery all evening
 *              without ever holding the credential that lets them take the files.
 *   join     — when this guest first arrived, for the "see previous photos"
 *              setting. Signed so nobody can back-date themselves into frames
 *              the photographer meant to withhold.
 *
 * All three are HS256 JWTs over AUTH_SECRET (same key as the login session, but
 * a disjoint scope claim, so a guest pass can never be replayed as a session).
 * They are httpOnly: only our own routes ever read them.
 */
import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";

const secret = new TextEncoder().encode(
  process.env.AUTH_SECRET ?? "dev-insecure-secret-change-me",
);

export type PassScope = "view" | "download" | "join";

const TTL_SECONDS: Record<PassScope, number> = {
  view: 60 * 60 * 24 * 7, // a week — long enough for a wedding weekend
  download: 60 * 60 * 24, // a day — re-ask for the PIN more often than the password
  join: 60 * 60 * 24 * 365, // the arrival marker must outlive the event itself
};

/** UUIDs are hex-and-dashes, so they compose into valid cookie names as-is. */
function cookieName(scope: PassScope, eventId: string): string {
  return `wsp_${scope}_${eventId}`;
}

async function sign(
  scope: PassScope,
  eventId: string,
  extra: Record<string, string> = {},
): Promise<string> {
  return new SignJWT({ scope, ...extra })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(eventId)
    .setIssuedAt()
    .setExpirationTime(`${TTL_SECONDS[scope]}s`)
    .sign(secret);
}

async function verify(
  token: string,
  scope: PassScope,
  eventId: string,
): Promise<Record<string, unknown> | null> {
  try {
    const { payload } = await jwtVerify(token, secret);
    // Both checks matter: scope stops a view pass being replayed as a download
    // pass, and subject stops one event's pass unlocking another.
    if (payload.scope !== scope || payload.sub !== eventId) return null;
    return payload as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Grant a pass by setting its cookie. Route handlers only (not RSC). */
export async function grantPass(scope: PassScope, eventId: string): Promise<void> {
  const jar = await cookies();
  jar.set(cookieName(scope, eventId), await sign(scope, eventId), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: TTL_SECONDS[scope],
  });
}

/** Does the caller hold a valid pass of this scope for this event? */
export async function hasPass(scope: PassScope, eventId: string): Promise<boolean> {
  const jar = await cookies();
  const token = jar.get(cookieName(scope, eventId))?.value;
  if (!token) return false;
  return (await verify(token, scope, eventId)) !== null;
}

/* ---- join time ("see previous photos") ---------------------------------- */

/**
 * When this guest first opened the gallery, or null if they never have.
 *
 * Read-only: Server Components can't set cookies, so the *minting* happens in
 * the photos route handler (see markJoined) on the first data fetch. A page
 * rendering before that treats "now" as the cutoff, and the pinned value
 * arrives milliseconds later — close enough that no frame slips through.
 */
export async function readJoinedAt(eventId: string): Promise<Date | null> {
  const jar = await cookies();
  const token = jar.get(cookieName("join", eventId))?.value;
  if (!token) return null;
  const payload = await verify(token, "join", eventId);
  const at = payload?.at;
  if (typeof at !== "string") return null;
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Pin this guest's arrival time if it isn't already pinned, and return it.
 * Idempotent — an existing marker is never moved forward, or a guest would lose
 * access to photos they could already see simply by reloading.
 */
export async function markJoined(eventId: string): Promise<Date> {
  const existing = await readJoinedAt(eventId);
  if (existing) return existing;

  const now = new Date();
  const jar = await cookies();
  jar.set(cookieName("join", eventId), await sign("join", eventId, { at: now.toISOString() }), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: TTL_SECONDS.join,
  });
  return now;
}

/* ---- anonymous identity -------------------------------------------------- */

/**
 * A stable, opaque key for a visitor who has no account.
 *
 * Guests browse without signing in — that is the product — but favourites,
 * comments and delete requests all need to know "is this the same person as
 * before?" so they can be edited, counted once, and rate-limited. This mints a
 * random id on first use and keeps it in a signed cookie.
 *
 * It deliberately identifies a *browser*, not a person: clearing cookies gives
 * you a new one, and that is the right trade for something no one signs up for.
 * Signed so it cannot be forged to impersonate another visitor's favourites.
 *
 * Route handlers only — Server Components cannot set cookies.
 */
const GUEST_KEY_COOKIE = "wsp_guest";
const GUEST_KEY_TTL = 60 * 60 * 24 * 365;

export async function guestKey(): Promise<string> {
  const jar = await cookies();
  const existing = jar.get(GUEST_KEY_COOKIE)?.value;
  if (existing) {
    try {
      const { payload } = await jwtVerify(existing, secret);
      if (typeof payload.gk === "string") return payload.gk;
    } catch {
      // Forged or expired — fall through and mint a fresh one.
    }
  }

  const gk = crypto.randomUUID();
  const token = await new SignJWT({ gk })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${GUEST_KEY_TTL}s`)
    .sign(secret);
  jar.set(GUEST_KEY_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: GUEST_KEY_TTL,
  });
  return gk;
}

/** Read-only variant for Server Components, which cannot mint one. */
export async function readGuestKey(): Promise<string | null> {
  const jar = await cookies();
  const token = jar.get(GUEST_KEY_COOKIE)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret);
    return typeof payload.gk === "string" ? payload.gk : null;
  } catch {
    return null;
  }
}

/* ---- PIN helpers --------------------------------------------------------- */

/** Exactly four digits — the format the download gate accepts. */
export function isValidPin(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}$/.test(value);
}
