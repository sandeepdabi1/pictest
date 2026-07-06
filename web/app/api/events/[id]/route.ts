import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const [event] = await query(
    `SELECT id, name, privacy_type, allow_downloads, allow_guest_uploads,
            watermark_url, share_slug, created_at
       FROM events WHERE id = $1`,
    [id],
  );
  if (!event) return NextResponse.json({ error: "not found" }, { status: 404 });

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
 * Update event settings. Owner-only. Currently the toggles surfaced in the UI:
 * `allow_downloads` and `allow_guest_uploads`. Only the fields present in the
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

  const [event] = await query(
    `UPDATE events
        SET allow_downloads     = COALESCE($3, allow_downloads),
            allow_guest_uploads = COALESCE($4, allow_guest_uploads)
      WHERE id = $1 AND photographer_id = $2
      RETURNING id, name, privacy_type, allow_downloads, allow_guest_uploads,
                watermark_url, share_slug, created_at`,
    [id, user.id, allowDownloads, allowGuestUploads],
  );
  if (!event) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json(event);
}
