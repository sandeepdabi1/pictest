import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";

// Demo guest identity. Real app derives user_id from the authenticated session.
const DEMO_USER = "00000000-0000-0000-0000-000000000001";

/** Upsert a favorite/comment for a photo. */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const photoId = body.photo_id?.toString();
  if (!photoId) return NextResponse.json({ error: "photo_id required" }, { status: 400 });

  const isFavorite = Boolean(body.is_favorite);
  const comment = body.comment != null ? body.comment.toString() : null;

  const [row] = await query(
    `INSERT INTO user_selections (user_id, photo_id, is_favorite, comment)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, photo_id)
       DO UPDATE SET is_favorite = EXCLUDED.is_favorite,
                     comment = COALESCE(EXCLUDED.comment, user_selections.comment)
     RETURNING id, photo_id, is_favorite, comment`,
    [DEMO_USER, photoId, isFavorite, comment],
  );
  return NextResponse.json(row);
}

/**
 * Export favorited filenames for an event as a downloadable .txt
 * (photographer's selection list). ?event_id=...&format=txt|csv
 */
export async function GET(req: NextRequest) {
  const eventId = req.nextUrl.searchParams.get("event_id");
  const format = req.nextUrl.searchParams.get("format") ?? "txt";
  if (!eventId) return NextResponse.json({ error: "event_id required" }, { status: 400 });

  const rows = await query<{ original_filename: string; comment: string | null }>(
    `SELECT p.original_filename, s.comment
       FROM user_selections s
       JOIN photos p ON p.id = s.photo_id
      WHERE p.event_id = $1 AND s.is_favorite = true
      ORDER BY p.original_filename`,
    [eventId],
  );

  let body: string;
  let contentType: string;
  if (format === "csv") {
    body =
      "filename,comment\n" +
      rows.map((r) => `${r.original_filename},"${(r.comment ?? "").replace(/"/g, '""')}"`).join("\n");
    contentType = "text/csv";
  } else {
    body = rows.map((r) => r.original_filename).join("\n");
    contentType = "text/plain";
  }

  return new NextResponse(body, {
    headers: {
      "Content-Type": contentType,
      "Content-Disposition": `attachment; filename="selections.${format}"`,
    },
  });
}
