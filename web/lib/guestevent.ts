/**
 * Resolving a guest share link to an event, and working out what that guest is
 * allowed to see.
 *
 * An event can be reached by two slugs:
 *   share_slug     — the main link. Subject to the gallery password.
 *   anonymous_slug — the "anonymous viewing" link. Deliberately skips the
 *                    password so it can be dropped into a group chat without
 *                    also handing over the credential; revoked on its own by
 *                    nulling the column, leaving the main link untouched.
 */
import { query } from "./db";
import { readJoinedAt, hasPass } from "./guestpass";
import { normalizeSort, normalizeTheme, type SortStrategy, type ThemeName } from "./gallery";
import type { GalleryPhoto } from "./gallery-query";
import { signedFileUrl } from "./mediasign";

export type GuestEvent = {
  id: string;
  name: string;
  allow_downloads: boolean;
  allow_guest_uploads: boolean;
  privacy_type: string;
  share_slug: string;
  see_previous_photos: boolean;
  has_gallery_password: boolean;
  has_download_pin: boolean;
  allow_delete_requests: boolean;
  allow_comments: boolean;
  /** Bumped to kill every outstanding signed image URL for this event. */
  media_key_version: number;
  link_joins_directly: boolean;
  invite_only: boolean;
  guest_folder_only: boolean;
  cover_photo_id: string | null;
  cover_focal_x: number;
  cover_focal_y: number;
  sort_strategy: SortStrategy;
  theme: ThemeName;
  /** Reached via the anonymous link, so the password gate does not apply. */
  viaAnonymous: boolean;
};

type Row = Omit<GuestEvent, "viaAnonymous" | "sort_strategy" | "theme"> & {
  anonymous_slug: string | null;
  sort_strategy: string;
  theme: string;
};

/**
 * Look up an event by either of its guest slugs.
 *
 * Both slugs are checked in one query so a wrong guess costs the same round
 * trip whichever column it missed.
 */
export async function resolveGuestEvent(slug: string): Promise<GuestEvent | null> {
  if (!slug || slug.length > 64) return null;

  const [row] = await query<Row>(
    `SELECT id, name, allow_downloads, allow_guest_uploads, privacy_type,
            share_slug, anonymous_slug, see_previous_photos,
            sort_strategy, theme, allow_delete_requests, allow_comments,
            media_key_version, link_joins_directly, invite_only, guest_folder_only,
            cover_photo_id, cover_focal_x, cover_focal_y,
            gallery_password_hash IS NOT NULL AS has_gallery_password,
            download_pin_hash     IS NOT NULL AS has_download_pin
       FROM events
      WHERE share_slug = $1 OR anonymous_slug = $1`,
    [slug],
  );
  if (!row) return null;

  const { anonymous_slug, ...rest } = row;
  return {
    ...rest,
    sort_strategy: normalizeSort(row.sort_strategy),
    theme: normalizeTheme(row.theme),
    viaAnonymous: anonymous_slug !== null && anonymous_slug === slug,
  };
}

/** Is the gallery password standing between this guest and the photos? */
export async function isLocked(event: GuestEvent): Promise<boolean> {
  if (!event.has_gallery_password) return false;
  if (event.viaAnonymous) return false; // that's the point of the anonymous link
  return !(await hasPass("view", event.id));
}

/* ---- guest wire shape ---------------------------------------------------- */

/**
 * What a guest is allowed to know about a photo.
 *
 * Everything else on the row is internal: processing state and error text are
 * operational detail, `is_guest_upload` says who contributed what, and
 * `folder_id`/`sort_value` are plumbing. One mapper, used by both the
 * server-rendered page and the paginated route, so the two can't drift into
 * disagreeing about what leaves the building.
 */
export type GuestPhoto = {
  id: string;
  original_filename: string;
  storage_key: string;
  web_key: string | null;
  width: number | null;
  height: number | null;
  captured_at: string | null;
  face_count: number;
  favorite_count: number;
  /**
   * Pre-signed URL for the web copy. Minted here rather than in the browser
   * because signing in the browser would mean shipping the signing key there,
   * which is not signing.
   */
  url: string;
};

export function toGuestPhoto(p: GalleryPhoto, mediaVersion = 1): GuestPhoto {
  return {
    id: p.id,
    original_filename: p.original_filename,
    storage_key: p.storage_key,
    web_key: p.web_key,
    width: p.width,
    height: p.height,
    captured_at: p.captured_at,
    face_count: p.face_count,
    favorite_count: p.favorite_count,
    url: signedFileUrl(p.web_key ?? p.storage_key, mediaVersion),
  };
}

/**
 * The "see previous photos" cutoff: photos uploaded before this instant are
 * hidden from this guest. Null means no cutoff (the normal case).
 *
 * When the setting is off and the guest has no pinned arrival time yet, we use
 * "now" — the route handler pins it on the same request, so the value only
 * floats for the milliseconds before the first fetch lands.
 */
export async function uploadedSinceFor(event: GuestEvent): Promise<Date | null> {
  if (event.see_previous_photos) return null;
  return (await readJoinedAt(event.id)) ?? new Date();
}
