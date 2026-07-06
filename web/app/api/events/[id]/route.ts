import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const [event] = await query<Record<string, unknown>>(
    `SELECT id, name, photographer_id, privacy_type, allow_downloads, allow_guest_uploads,
            watermark_url, share_slug, created_at
       FROM events WHERE id = $1`,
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

  const photos = await query(
    `SELECT id, original_filename, relative_path, storage_key, web_key,
            width, height, indexed, status, error, uploaded_at, folder_id,
            uploaded_by IS NOT NULL AS is_guest_upload
       FROM photos WHERE event_id = $1 ORDER BY uploaded_at DESC`,
    [id],
  );
  // Folders (albums) with a live photo count each, in tab order.
  const folders = await query(
    `SELECT f.id, f.name, f.position, COUNT(p.id)::int AS photo_count
       FROM folders f
       LEFT JOIN photos p ON p.folder_id = f.id
      WHERE f.event_id = $1
      GROUP BY f.id
      ORDER BY f.position, f.created_at`,
    [id],
  );
  return NextResponse.json({ event, photos, folders });
}

/**
 * Update event settings. Owner-only. Toggles surfaced in the UI:
 * `allow_downloads`, `allow_guest_uploads`, and `privacy_type`
 * ('big_public' = open gallery, 'selfie_only' = each guest must selfie-match;
 * the guest page shows no browsable grid). Only the fields present in the
 * body are changed (COALESCE leaves the rest untouched).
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
  const allowDownloads =
    typeof body.allow_downloads === "boolean" ? body.allow_downloads : null;
  const allowGuestUploads =
    typeof body.allow_guest_uploads === "boolean" ? body.allow_guest_uploads : null;
  const privacyType = ["big_public", "selfie_only"].includes(body.privacy_type)
    ? body.privacy_type
    : null;

  const [event] = await query(
    `UPDATE events
        SET allow_downloads     = COALESCE($3, allow_downloads),
            allow_guest_uploads = COALESCE($4, allow_guest_uploads),
            privacy_type        = COALESCE($5, privacy_type)
      WHERE id = $1 AND photographer_id = $2
      RETURNING id, name, privacy_type, allow_downloads, allow_guest_uploads,
                watermark_url, share_slug, created_at`,
    [id, user.id, allowDownloads, allowGuestUploads, privacyType],
  );
  if (!event) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json(event);
}
