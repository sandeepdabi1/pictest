/**
 * Who is in an event, and what they may do.
 *
 * Before this, holding the share link WAS the permission and everyone holding
 * it was identical. That is fine for "here are the photos" and falls apart the
 * moment two people need to differ — a second shooter who uploads but doesn't
 * own, a guest who should be muted, someone removed without revoking the link
 * for two hundred others.
 *
 * Every permission question in the app should come through `can()` rather than
 * comparing ids inline, so there is one place to read when the answer surprises
 * somebody.
 */
import { query } from "./db";

export type Role = "owner" | "admin" | "guest";

export type Membership = {
  id: string;
  event_id: string;
  user_id: string;
  role: Role;
  can_upload: boolean;
  all_photos: boolean;
  is_muted: boolean;
  blocked_at: string | null;
  display_name: string | null;
  joined_at: string;
};

/** What a caller is allowed to do with one event. */
export type Capabilities = {
  role: Role | null;
  /** Blocked members keep a row but lose everything. */
  blocked: boolean;
  view: boolean;
  upload: boolean;
  /** See every photo, rather than only their own contributions and matches. */
  allPhotos: boolean;
  /** Organise: folders, moving, deleting, answering requests. */
  manage: boolean;
  /** Settings, gates, members. */
  administer: boolean;
  /** Transfer or delete the event. Owner only, never a delegate. */
  own: boolean;
  /** True when the capability came from a studio delegation, not membership. */
  viaDelegate: boolean;
};

const NOBODY: Capabilities = {
  role: null, blocked: false, view: false, upload: false, allPhotos: false,
  manage: false, administer: false, own: false, viaDelegate: false,
};

/**
 * Resolve what `userId` may do with `eventId`.
 *
 * Three sources, in precedence order:
 *   1. blocked  — a blocked row beats everything, including being an admin.
 *   2. delegation — a studio's staff inherit access to all the owner's events.
 *   3. membership — the event's own guest list.
 *
 * Deliberately one query per source rather than one clever join: this is read
 * on nearly every request, and three indexed lookups that are obvious beats one
 * that nobody can debug at 2am.
 */
export async function can(
  eventId: string,
  userId: string | null,
): Promise<Capabilities> {
  if (!userId) return NOBODY;

  const [event] = await query<{ photographer_id: string }>(
    `SELECT photographer_id FROM events WHERE id = $1`,
    [eventId],
  );
  if (!event) return NOBODY;

  const [member] = await query<Membership>(
    `SELECT * FROM event_members WHERE event_id = $1 AND user_id = $2`,
    [eventId, userId],
  );

  // The photographer owns their event unconditionally — checked FIRST, before
  // the block, and deliberately so. events.photographer_id is the authority on
  // ownership; a blocked membership row for that same person can only be a bug
  // or a hand-edit, and honouring it would lock somebody out of their own
  // gallery with no route back except direct database access. The members API
  // already refuses to block an owner, so this is the second lock on that door.
  // It also covers events created before event_members existed, where no
  // membership row exists at all.
  if (event.photographer_id === userId) {
    return {
      role: "owner", blocked: false, view: true, upload: true, allPhotos: true,
      manage: true, administer: true, own: true, viaDelegate: false,
    };
  }

  // For everybody else a block wins outright, including over being an admin.
  if (member?.blocked_at) return { ...NOBODY, role: member.role, blocked: true };

  if (member) {
    const admin = member.role === "admin";
    return {
      role: member.role,
      blocked: false,
      view: true,
      upload: admin || member.can_upload,
      allPhotos: admin || member.all_photos,
      manage: admin,
      administer: admin,
      // Only the photographer owns. An admin runs the gallery; they do not get
      // to give it away or delete it.
      own: false,
      viaDelegate: false,
    };
  }

  // Studio staff: granted across every event their employer owns, rather than
  // one gallery at a time.
  const [delegate] = await query<{ access: string }>(
    `SELECT d.access FROM user_delegates d
      WHERE d.owner_id = $1 AND d.delegate_id = $2`,
    [event.photographer_id, userId],
  );
  if (delegate) {
    const full = delegate.access === "full";
    const manage = full || delegate.access === "manage";
    return {
      role: "admin", blocked: false, view: true, upload: true, allPhotos: true,
      manage, administer: full, own: false, viaDelegate: true,
    };
  }

  return NOBODY;
}

/** Throwing variant for route handlers. */
export class AccessError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function requireAccess(
  eventId: string,
  userId: string | null,
  capability: keyof Omit<Capabilities, "role" | "blocked" | "viaDelegate">,
): Promise<Capabilities> {
  const caps = await can(eventId, userId);
  // 404 rather than 403 for a total stranger: confirming an event exists to
  // somebody with no relationship to it is itself a small leak.
  if (!caps.role) throw new AccessError(404, "not found");
  if (caps.blocked) throw new AccessError(403, "Your access to this gallery was removed.");
  if (!caps[capability]) throw new AccessError(403, "You don't have permission to do that.");
  return caps;
}

/* ---- join codes ---------------------------------------------------------- */

/**
 * Six characters from an alphabet with the ambiguous ones removed.
 *
 * No O/0, I/1/L, or U — a code exists to be read aloud across a noisy room and
 * typed by someone who has had a drink, and "was that an oh or a zero" defeats
 * the entire point. 29 usable characters gives ~594 million combinations, which
 * is plenty against the collision retry below but nowhere near enough to be a
 * credential on its own: see the expiry and the rate limit on the join route.
 */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789";

export function makeJoinCode(): string {
  let out = "";
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  for (const b of bytes) out += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return out;
}

/**
 * Give an event a fresh join code, retrying on the (rare) collision.
 * Codes are global, not per-event — a guest saying a code should not also have
 * to say which gallery it belongs to.
 */
export async function issueJoinCode(
  eventId: string,
  ttlHours: number | null = null,
): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = makeJoinCode();
    const rows = await query<{ join_code: string }>(
      `UPDATE events
          SET join_code = $2,
              join_code_expires_at = CASE WHEN $3::int IS NULL THEN NULL
                                          ELSE now() + make_interval(hours => $3::int) END
        WHERE id = $1
          AND NOT EXISTS (SELECT 1 FROM events e2 WHERE e2.join_code = $2)
        RETURNING join_code`,
      [eventId, code, ttlHours],
    );
    if (rows[0]) return rows[0].join_code;
  }
  throw new Error("could not allocate a join code");
}

/* ---- membership mutations ------------------------------------------------ */

/**
 * Add or refresh somebody's membership.
 *
 * Never demotes: rejoining via a link must not strip an admin back to guest,
 * and must not silently unblock somebody who was removed.
 */
export async function joinEvent(
  eventId: string,
  userId: string,
  opts: { role?: Role; canUpload?: boolean; displayName?: string | null } = {},
): Promise<Membership | null> {
  const [row] = await query<Membership>(
    `INSERT INTO event_members (event_id, user_id, role, can_upload, display_name, last_seen_at)
     VALUES ($1, $2, $3, $4, $5, now())
     ON CONFLICT (event_id, user_id) DO UPDATE
       SET last_seen_at = now(),
           display_name = COALESCE(EXCLUDED.display_name, event_members.display_name),
           can_upload   = event_members.can_upload OR EXCLUDED.can_upload
     RETURNING *`,
    [eventId, userId, opts.role ?? "guest", opts.canUpload ?? false, opts.displayName ?? null],
  );
  // A blocked person who follows the link again gets their row refreshed but
  // stays blocked — the ON CONFLICT above deliberately doesn't clear it.
  return row?.blocked_at ? null : row;
}

export async function listMembers(eventId: string): Promise<
  (Membership & { name: string | null; email: string | null })[]
> {
  return query(
    `SELECT m.*, u.name, u.email
       FROM event_members m
       LEFT JOIN users u ON u.id = m.user_id
      WHERE m.event_id = $1
      ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
               m.joined_at`,
    [eventId],
  );
}
