import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";

export const runtime = "nodejs";

/** List the signed-in photographer's own events. */
export async function GET() {
  const user = await getCurrentUser();
  if (!user || user.role !== "photographer") {
    return NextResponse.json({ error: "photographer login required" }, { status: 401 });
  }
  const events = await query(
    `SELECT e.id, e.name, e.privacy_type, e.allow_downloads, e.share_slug, e.created_at,
            COUNT(p.id)::int AS photo_count,
            -- Newest watermarked web copy = the card cover thumbnail. Only
            -- 'web/' keys are used (safe on the CDN; originals stay gated).
            (SELECT p2.web_key
               FROM photos p2
              WHERE p2.event_id = e.id
                AND p2.web_key LIKE 'web/%'
              ORDER BY p2.uploaded_at DESC
              LIMIT 1) AS cover_key
       FROM events e
       LEFT JOIN photos p ON p.event_id = e.id
      WHERE e.photographer_id = $1
      GROUP BY e.id
      ORDER BY e.created_at DESC`,
    [user.id],
  );
  return NextResponse.json(events);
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
  const [event] = await query(
    `INSERT INTO events (photographer_id, name, privacy_type, allow_downloads, allow_guest_uploads)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, name, privacy_type, allow_downloads, allow_guest_uploads, share_slug, created_at`,
    [user.id, name, privacy, allowDownloads, allowGuestUploads],
  );
  return NextResponse.json(event, { status: 201 });
}
