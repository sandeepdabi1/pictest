import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const [event] = await query(
    `SELECT id, name, privacy_type, allow_downloads, watermark_url, created_at
       FROM events WHERE id = $1`,
    [id],
  );
  if (!event) return NextResponse.json({ error: "not found" }, { status: 404 });

  const photos = await query(
    `SELECT id, original_filename, relative_path, storage_key, web_key,
            width, height, indexed, uploaded_at
       FROM photos WHERE event_id = $1 ORDER BY uploaded_at DESC`,
    [id],
  );
  return NextResponse.json({ event, photos });
}
