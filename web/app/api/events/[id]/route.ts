import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { listPhotos, countPhotos } from "@/lib/gallery-query";
import {
  normalizeSort,
  normalizeTheme,
  DEFAULT_SORT,
  type SortStrategy,
} from "@/lib/gallery";

/** Columns the owner is allowed to see and edit. Kept in one place so GET and
 *  PATCH can never drift apart on what they return. */
const EVENT_FIELDS = `id, name, privacy_type, allow_downloads, allow_guest_uploads,
        watermark_url, share_slug, anonymous_slug, sort_strategy, theme,
        is_archived, see_previous_photos, cover_photo_id, cover_focal_x,
        cover_focal_y, high_res_default, allow_delete_requests, allow_comments,
        link_joins_directly, invite_only, guest_folder_only, join_code,
        join_code_expires_at, media_key_version, original_creator,
        gallery_password_hash IS NOT NULL AS has_gallery_password,
        download_pin_hash     IS NOT NULL AS has_download_pin,
        created_at`;

/** First page size for the owner gallery; more arrive from /photos on scroll. */
const FIRST_PAGE = 120;

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const [event] = await query<Record<string, unknown>>(
    `SELECT ${EVENT_FIELDS}, photographer_id FROM events WHERE id = $1`,
    [id],
  );
  if (!event) return NextResponse.json({ error: "not found" }, { status: 404 });

  // Owner-only: guests learn the event id from the find-page URL, and this
  // response lists every photo key — it must never leak to non-owners. Guests
  // get photos through /api/match (selfie) or the /g/<slug> gallery instead.
  const user = await getCurrentUser();
  if (!user || user.id !== event.photographer_id) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  delete event.photographer_id;

  // The photographer's own preference wins over the event default in their
  // dashboard; guests always get the event's setting (see /api/g/[slug]/photos).
  const [me] = await query<{ sort_strategy: string | null }>(
    `SELECT sort_strategy FROM users WHERE id = $1`,
    [user.id],
  );
  const strategy: SortStrategy = normalizeSort(
    req.nextUrl.searchParams.get("sort") ?? me?.sort_strategy ?? event.sort_strategy,
    DEFAULT_SORT,
  );

  const folderId = req.nextUrl.searchParams.get("folder");
  const page = await listPhotos({
    eventId: id,
    strategy,
    limit: FIRST_PAGE,
    folderId,
  });
  const total = await countPhotos({ eventId: id, folderId });

  // Folders (albums) with a live photo count each, in tab order.
  const folders = await query(
    `SELECT f.id, f.name, f.position, COUNT(p.id)::int AS photo_count
       FROM folders f
       LEFT JOIN photos p ON p.folder_id = f.id AND p.deleted_at IS NULL
      WHERE f.event_id = $1
      GROUP BY f.id
      ORDER BY f.position, f.created_at`,
    [id],
  );
  // Counts for the folder tabs the photo query doesn't cover.
  const [{ unsorted_count: unsortedCount }] = await query<{ unsorted_count: number }>(
    `SELECT COUNT(*)::int AS unsorted_count
       FROM photos WHERE event_id = $1 AND folder_id IS NULL AND deleted_at IS NULL`,
    [id],
  );
  const [{ count: allCount }] = await query<{ count: number }>(
    `SELECT COUNT(*)::int AS count FROM photos WHERE event_id = $1 AND deleted_at IS NULL`,
    [id],
  );

  // Cover for the settings preview: the chosen photo, else the newest web copy.
  // Same COALESCE the dashboard list uses, so the two never disagree.
  const [cover] = await query<{ cover_key: string | null }>(
    `SELECT COALESCE(
              (SELECT c.web_key FROM photos c
                WHERE c.id = $2::uuid AND c.web_key LIKE 'web/%' AND c.deleted_at IS NULL),
              (SELECT p.web_key FROM photos p
                WHERE p.event_id = $1 AND p.web_key LIKE 'web/%' AND p.deleted_at IS NULL
                ORDER BY p.uploaded_at DESC LIMIT 1)
            ) AS cover_key`,
    [id, event.cover_photo_id ?? null],
  );
  const coverKey = cover?.cover_key ?? null;
  // Whole-event tallies. These can't be derived from the first page any more,
  // and the badges they feed are about the take as a whole.
  const [tallies] = await query<{
    pending_count: number;
    indexed_count: number;
    failed_count: number;
  }>(
    // Parenthesised before the cast: `count(*) filter (...)::int` leans on
    // grammar precedence that's easy to misread, and this is unambiguous.
    `SELECT (COUNT(*) FILTER (WHERE status IN ('pending','processing')))::int AS pending_count,
            (COUNT(*) FILTER (WHERE indexed))::int                           AS indexed_count,
            (COUNT(*) FILTER (WHERE status = 'failed'))::int                 AS failed_count
       FROM photos WHERE event_id = $1 AND deleted_at IS NULL`,
    [id],
  );

  return NextResponse.json({
    event,
    photos: page.photos,
    nextCursor: page.nextCursor,
    total,
    allCount,
    unsortedCount,
    pendingCount: tallies?.pending_count ?? 0,
    indexedCount: tallies?.indexed_count ?? 0,
    failedCount: tallies?.failed_count ?? 0,
    coverKey: coverKey ?? null,
    sort: strategy,
    userSort: me?.sort_strategy ?? null,
    folders,
  });
}

/**
 * Update event settings. Owner-only. Only the fields present in the body are
 * changed (COALESCE leaves the rest untouched), so the UI can PATCH one toggle
 * at a time without echoing back the whole event.
 *
 * Credentials (gallery password, download PIN) and the anonymous link are NOT
 * settable here — they live on /api/events/[id]/security, which hashes them and
 * never reflects them back.
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user || user.role !== "photographer") {
    return NextResponse.json({ error: "photographer login required" }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  const bool = (v: unknown) => (typeof v === "boolean" ? v : null);

  const privacyType = ["big_public", "selfie_only"].includes(body.privacy_type)
    ? body.privacy_type
    : null;
  const sortStrategy =
    body.sort_strategy === undefined ? null : normalizeSort(body.sort_strategy);
  const theme = body.theme === undefined ? null : normalizeTheme(body.theme);

  // Focal point is a normalised 0..1 pair; anything outside that is a bug in the
  // caller, so clamp rather than reject and leave the cover subtly wrong.
  const clamp01 = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null;
  const focalX = clamp01(body.cover_focal_x);
  const focalY = clamp01(body.cover_focal_y);

  // Explicit null means "clear the cover and fall back to newest photo".
  const coverProvided = "cover_photo_id" in body;
  const coverPhotoId =
    typeof body.cover_photo_id === "string" ? body.cover_photo_id : null;

  const [event] = await query(
    `UPDATE events e
        SET allow_downloads     = COALESCE($3,  allow_downloads),
            allow_guest_uploads = COALESCE($4,  allow_guest_uploads),
            privacy_type        = COALESCE($5,  privacy_type),
            sort_strategy       = COALESCE($6,  sort_strategy),
            theme               = COALESCE($7,  theme),
            is_archived         = COALESCE($8,  is_archived),
            see_previous_photos = COALESCE($9,  see_previous_photos),
            high_res_default      = COALESCE($14, high_res_default),
            allow_delete_requests = COALESCE($15, allow_delete_requests),
            allow_comments        = COALESCE($16, allow_comments),
            link_joins_directly   = COALESCE($17, link_joins_directly),
            invite_only           = COALESCE($18, invite_only),
            guest_folder_only     = COALESCE($19, guest_folder_only),
            cover_focal_x       = COALESCE($10, cover_focal_x),
            cover_focal_y       = COALESCE($11, cover_focal_y),
            -- Only accept a cover that is actually a photo in THIS event,
            -- otherwise one owner could point their cover at another's frame.
            cover_photo_id      = CASE
              WHEN $12::boolean IS NOT TRUE THEN cover_photo_id
              WHEN $13::uuid IS NULL THEN NULL
              WHEN EXISTS (
                SELECT 1 FROM photos p
                 WHERE p.id = $13::uuid AND p.event_id = e.id AND p.deleted_at IS NULL
              ) THEN $13::uuid
              ELSE cover_photo_id
            END
      WHERE e.id = $1 AND e.photographer_id = $2
      RETURNING ${EVENT_FIELDS}`,
    [
      id,
      user.id,
      bool(body.allow_downloads),
      bool(body.allow_guest_uploads),
      privacyType,
      sortStrategy,
      theme,
      bool(body.is_archived),
      bool(body.see_previous_photos),
      focalX,
      focalY,
      coverProvided,
      coverPhotoId,
      bool(body.high_res_default),
      bool(body.allow_delete_requests),
      bool(body.allow_comments),
      bool(body.link_joins_directly),
      bool(body.invite_only),
      bool(body.guest_folder_only),
    ],
  );
  if (!event) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json(event);
}
