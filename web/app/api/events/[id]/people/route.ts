import { NextRequest, NextResponse } from "next/server";
import { query, withTransaction } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { clusterEvent, listPeople } from "@/lib/faces";

export const runtime = "nodejs";
export const maxDuration = 60;

async function ownedEvent(eventId: string, userId: string) {
  const [row] = await query<{ id: string }>(
    `SELECT id FROM events WHERE id = $1 AND photographer_id = $2`,
    [eventId, userId],
  );
  return row ?? null;
}

/**
 * The people in this event. Owner-only.
 *
 * Each person is a cluster of faces plus a cover thumbnail, so the photographer
 * sees "42 guests" rather than 685 anonymous vectors — and can name them, which
 * turns face search into something they can hand a client ("here's everything
 * with Priya in it").
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user || !(await ownedEvent(id, user.id))) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  const people = await listPeople(id);

  // The cover thumbnail is a photo, reached through the face that represents
  // the cluster. Resolved here so the client gets a key it can render directly.
  const covers = await query<{
    cluster_id: string;
    web_key: string | null;
    storage_key: string;
    bbox: number[] | null;
  }>(
    `SELECT f.cluster_id, p.web_key, p.storage_key, f.bbox
       FROM person_clusters c
       JOIN faces f  ON f.id = c.cover_face_id
       JOIN photos p ON p.id = f.photo_id
      WHERE c.event_id = $1 AND p.deleted_at IS NULL`,
    [id],
  );
  const coverBy = new Map(covers.map((c) => [c.cluster_id, c]));

  const [{ count: unclustered }] = await query<{ count: number }>(
    `SELECT COUNT(*)::int AS count FROM faces f
       JOIN photos p ON p.id = f.photo_id
      WHERE f.event_id = $1 AND f.cluster_id IS NULL AND p.deleted_at IS NULL`,
    [id],
  );

  return NextResponse.json({
    people: people.map((p, i) => ({
      ...p,
      // Unnamed clusters are numbered by size, so the list is stable between
      // loads and the biggest guest is always "Person 1".
      display: p.label ?? `Person ${i + 1}`,
      cover: coverBy.get(p.id) ?? null,
    })),
    unclustered,
  });
}

/**
 * Run (or re-run) clustering. Owner-only.
 *
 * Rebuilds every cluster rather than adding to them. Faces arrive throughout an
 * event, and a person seen once early looks like a different person from the
 * same face seen ten more times later — recomputing from the whole set is what
 * lets those merge. Names already assigned are carried across.
 */
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user || !(await ownedEvent(id, user.id))) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  try {
    const result = await clusterEvent(id);
    return NextResponse.json(result);
  } catch (err) {
    console.error("clustering failed:", err);
    return NextResponse.json({ error: "clustering failed" }, { status: 500 });
  }
}

/**
 * Name a person, or merge two of them. Owner-only.
 * Body: { id, label }  |  { id, mergeInto }
 *
 * Merge exists because single-link clustering errs toward splitting: it is far
 * better to hand the photographer two halves of one guest to join than to fuse
 * two guests and make them tease it apart.
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user || !(await ownedEvent(id, user.id))) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  const body = await req.json().catch(() => ({}));
  const clusterId = body.id ? String(body.id) : "";
  if (!clusterId) {
    return NextResponse.json({ error: "id is required" }, { status: 400 });
  }

  if (typeof body.mergeInto === "string") {
    const target = body.mergeInto;
    if (target === clusterId) {
      return NextResponse.json({ error: "that's the same person" }, { status: 400 });
    }
    const merged = await withTransaction(async (tx) => {
      // event_id in both lookups: a crafted body must not be able to reach a
      // cluster belonging to somebody else's event.
      const rows = await tx<{ id: string }>(
        `SELECT id FROM person_clusters WHERE event_id = $1 AND id = ANY($2::uuid[])`,
        [id, [clusterId, target]],
      );
      if (rows.length !== 2) return null;

      await tx(`UPDATE faces SET cluster_id = $1 WHERE cluster_id = $2`, [target, clusterId]);
      await tx(`DELETE FROM person_clusters WHERE id = $1`, [clusterId]);
      // Recompute rather than add the two counts: faces may overlap on photos,
      // so photo_count is not additive.
      await tx(
        `UPDATE person_clusters c
            SET face_count  = s.faces,
                photo_count = s.photos,
                centroid    = s.centroid,
                updated_at  = now()
           FROM (SELECT COUNT(*)::int AS faces,
                        COUNT(DISTINCT photo_id)::int AS photos,
                        AVG(embedding) AS centroid
                   FROM faces WHERE cluster_id = $1) s
          WHERE c.id = $1`,
        [target],
      );
      return target;
    });
    if (!merged) return NextResponse.json({ error: "not found" }, { status: 404 });
    return NextResponse.json({ merged: true, into: merged });
  }

  // Empty string clears the name and returns the cluster to "Person N".
  const label =
    typeof body.label === "string" && body.label.trim()
      ? body.label.trim().slice(0, 80)
      : null;

  const [row] = await query<{ id: string; label: string | null }>(
    `UPDATE person_clusters SET label = $3, updated_at = now()
      WHERE id = $2 AND event_id = $1
      RETURNING id, label`,
    [id, clusterId, label],
  );
  if (!row) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json(row);
}
