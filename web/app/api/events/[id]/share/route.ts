import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { SHARE_SLUG_SQL } from "@/lib/share";

export const runtime = "nodejs";

/**
 * Rotate an event's share slug. Mints a new token in a single UPDATE, which
 * instantly invalidates every previously shared link and printed QR code.
 * Owner-only.
 */
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user || user.role !== "photographer") {
    return NextResponse.json({ error: "photographer login required" }, { status: 401 });
  }

  const [row] = await query<{ share_slug: string }>(
    `UPDATE events
        SET share_slug = ${SHARE_SLUG_SQL}
      WHERE id = $1 AND photographer_id = $2
      RETURNING share_slug`,
    [id, user.id],
  );
  if (!row) return NextResponse.json({ error: "event not found" }, { status: 404 });

  return NextResponse.json({ share_slug: row.share_slug });
}
