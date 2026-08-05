import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { SORT_STRATEGIES, type SortStrategy } from "@/lib/gallery";

export const runtime = "nodejs";

/**
 * The signed-in photographer's own preferences.
 *
 * Today that is just sort order, stored separately from the per-event setting:
 * an event's sort_strategy is how the gallery is presented to *guests*, while
 * this is how the photographer likes to work. Setting it to null hands control
 * back to each event.
 */
export async function PATCH(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "login required" }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  if (!("sort_strategy" in body)) {
    return NextResponse.json({ error: "nothing to update" }, { status: 400 });
  }

  const value = body.sort_strategy;
  // null is meaningful here ("follow the event"), so it can't go through
  // normalizeSort, which exists to collapse junk onto a default.
  if (value !== null && !SORT_STRATEGIES.includes(value as SortStrategy)) {
    return NextResponse.json({ error: "unknown sort strategy" }, { status: 400 });
  }

  const [row] = await query<{ sort_strategy: string | null }>(
    `UPDATE users SET sort_strategy = $2 WHERE id = $1 RETURNING sort_strategy`,
    [user.id, value],
  );
  return NextResponse.json({ sort_strategy: row?.sort_strategy ?? null });
}
