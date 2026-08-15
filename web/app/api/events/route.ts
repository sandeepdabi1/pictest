import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { consumeQuota, QuotaExceeded } from "@/lib/quota";

export const runtime = "nodejs";

/**
 * List the signed-in photographer's own events.
 *
 * Archived events are hidden by default — a studio accumulates finished
 * weddings faster than live ones, and they'd otherwise bury the current work.
 * `?archived=1` shows them instead; nothing is ever deleted either way.
 */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || user.role !== "photographer") {
    return NextResponse.json({ error: "photographer login required" }, { status: 401 });
  }
  const wantArchived = req.nextUrl.searchParams.get("archived") === "1";

  const events = await query(
    `SELECT e.id, e.name, e.privacy_type, e.allow_downloads, e.share_slug,
            e.created_at, e.is_archived, e.theme,
            e.cover_focal_x, e.cover_focal_y,
            COUNT(p.id)::int AS photo_count,
            -- The chosen cover if there is one, else the newest watermarked web
            -- copy. Only 'web/' keys are eligible: those are safe on the public
            -- CDN, whereas originals stay behind the auth-gated /api/file.
            COALESCE(
              (SELECT c.web_key FROM photos c
                WHERE c.id = e.cover_photo_id AND c.web_key LIKE 'web/%' AND c.deleted_at IS NULL),
              (SELECT p2.web_key FROM photos p2
                WHERE p2.event_id = e.id AND p2.web_key LIKE 'web/%' AND p2.deleted_at IS NULL
                ORDER BY p2.uploaded_at DESC
                LIMIT 1)
            ) AS cover_key
       FROM events e
       LEFT JOIN photos p ON p.event_id = e.id AND p.deleted_at IS NULL
      WHERE e.photographer_id = $1 AND e.is_archived = $2
      GROUP BY e.id
      ORDER BY e.created_at DESC`,
    [user.id, wantArchived],
  );

  // So the dashboard can offer "Archived (N)" without a second round trip.
  const [{ count: archivedCount }] = await query<{ count: number }>(
    `SELECT COUNT(*)::int AS count FROM events
      WHERE photographer_id = $1 AND is_archived = true`,
    [user.id],
  );

  return NextResponse.json({ events, archivedCount });
}

export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || user.role !== "photographer") {
    return NextResponse.json({ error: "photographer login required" }, { status: 401 });
  }
  const body = await req.json().catch(() => ({}));
  const name = (body.name ?? "").toString().trim();
  if (!name) {
    return NextResponse.json({ error: "name is required" }, { status: 400 });
  }
  const privacy = body.privacy_type === "personal_group" ? "personal_group" : "big_public";
  const allowDownloads = Boolean(body.allow_downloads);
  const allowGuestUploads = Boolean(body.allow_guest_uploads);

  // Every event is a public share link. Without a ceiling, one scripted account
  // can mint them without limit — and each one is a URL that gets indexed and
  // has to be moderated.
  try {
    await consumeQuota(user.id, user.role, "events_created", 1);
  } catch (err) {
    if (err instanceof QuotaExceeded) {
      return NextResponse.json({ error: err.message }, { status: 429 });
    }
    throw err;
  }

  const [event] = await query(
    `INSERT INTO events (photographer_id, name, privacy_type, allow_downloads, allow_guest_uploads)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, name, privacy_type, allow_downloads, allow_guest_uploads, share_slug, created_at`,
    [user.id, name, privacy, allowDownloads, allowGuestUploads],
  );
  return NextResponse.json(event, { status: 201 });
}
