import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";

export async function GET() {
  const events = await query(
    `SELECT e.id, e.name, e.privacy_type, e.allow_downloads, e.created_at,
            COUNT(p.id)::int AS photo_count
       FROM events e
       LEFT JOIN photos p ON p.event_id = e.id
      GROUP BY e.id
      ORDER BY e.created_at DESC`,
  );
  return NextResponse.json(events);
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const name = (body.name ?? "").toString().trim();
  if (!name) {
    return NextResponse.json({ error: "name is required" }, { status: 400 });
  }
  const privacy = body.privacy_type === "personal_group" ? "personal_group" : "big_public";
  const allowDownloads = Boolean(body.allow_downloads);
  const [event] = await query(
    `INSERT INTO events (name, privacy_type, allow_downloads)
     VALUES ($1, $2, $3)
     RETURNING id, name, privacy_type, allow_downloads, created_at`,
    [name, privacy, allowDownloads],
  );
  return NextResponse.json(event, { status: 201 });
}
