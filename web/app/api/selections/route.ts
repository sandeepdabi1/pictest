import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";

export const runtime = "nodejs";

/** Upsert a favorite/comment for a photo, attributed to the session user. */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  // No session yet — tell the client to collect a guest name first.
  if (!user) {
    return NextResponse.json(
      { error: "sign in to save favorites", needsGuest: true },
      { status: 401 },
    );
  }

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
    [user.id, photoId, isFavorite, comment],
  );
  return NextResponse.json(row);
}

/**
 * Export favorited filenames for an event as a downloadable file
 * (photographer's selection list). Owner-only. ?event_id=...&format=txt|csv
 */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  const eventId = req.nextUrl.searchParams.get("event_id");
  const format = req.nextUrl.searchParams.get("format") ?? "txt";
  if (!eventId) return NextResponse.json({ error: "event_id required" }, { status: 400 });

  const [event] = await query<{ photographer_id: string }>(
    `SELECT photographer_id FROM events WHERE id = $1`,
    [eventId],
  );
  if (!event) return NextResponse.json({ error: "event not found" }, { status: 404 });
  if (!user || user.role !== "photographer" || user.id !== event.photographer_id) {
    return NextResponse.json({ error: "only the event owner can export" }, { status: 403 });
  }

  const rows = await query<{
    original_filename: string;
    guest_name: string | null;
    comment: string | null;
  }>(
    `SELECT p.original_filename, u.name AS guest_name, s.comment
       FROM user_selections s
       JOIN photos p ON p.id = s.photo_id
       LEFT JOIN users u ON u.id = s.user_id
      WHERE p.event_id = $1 AND s.is_favorite = true
      ORDER BY u.name, p.original_filename`,
    [eventId],
  );

  let body: string;
  let contentType: string;
  if (format === "csv") {
    body =
      "guest,filename,comment\n" +
      rows
        .map(
          (r) =>
            `"${(r.guest_name ?? "").replace(/"/g, '""')}",${r.original_filename},` +
            `"${(r.comment ?? "").replace(/"/g, '""')}"`,
        )
        .join("\n");
    contentType = "text/csv";
  } else {
    body = rows
      .map((r) => `${r.guest_name ? `[${r.guest_name}] ` : ""}${r.original_filename}`)
      .join("\n");
    contentType = "text/plain";
  }

  return new NextResponse(body, {
    headers: {
      "Content-Type": contentType,
      "Content-Disposition": `attachment; filename="selections.${format}"`,
    },
  });
}
