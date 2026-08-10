import { query, withTransaction, type Tx } from "./db";
import { toVectorLiteral } from "./ai";

/**
 * How far apart two embeddings may be and still count as the same person.
 *
 * InsightFace buffalo_l embeddings are L2-normalised, so cosine distance runs
 * 0 (identical) to 2 (opposite). Empirically the same face across lighting and
 * angle lands under ~0.5; different people sit above ~0.7. 0.55 is deliberately
 * inside that gap and slightly generous — a guest would rather scroll past one
 * stranger than miss a photo of themselves, and the grid makes a wrong match
 * obvious at a glance in a way a missing photo never is.
 *
 * Run `npm run tune-faces` against a real event to see the actual distance
 * distribution before moving this.
 */
const MAX_DISTANCE = Number(process.env.FACE_MATCH_MAX_DISTANCE ?? 0.55);

/**
 * Tighter than MAX_DISTANCE. Clustering asks a harder question than search:
 * a false positive here silently merges two guests into one person and is
 * tedious to unpick, whereas a false negative just shows the photographer two
 * groups to merge. So it errs toward splitting.
 */
const CLUSTER_DISTANCE = Number(process.env.FACE_CLUSTER_DISTANCE ?? 0.42);

/**
 * HNSW's recall/latency dial, set per connection.
 *
 * The index stores a navigable graph; ef_search is how many candidates the walk
 * keeps in flight. Higher finds more true neighbours and costs more time. 100 is
 * well above the default 40 because a guest searching their own face would much
 * rather wait another few milliseconds than be told they aren't in any photos.
 */
const EF_SEARCH = Number(process.env.FACE_EF_SEARCH ?? 100);

export type FaceMatch = {
  photo_id: string;
  original_filename: string;
  web_key: string | null;
  storage_key: string;
  distance: number;
};

/** Raise recall for the current connection. Cheap, and scoped to this session. */
async function tuneRecall(run: Tx | typeof query = query): Promise<void> {
  await run(`SET LOCAL hnsw.ef_search = ${EF_SEARCH}`);
}

/**
 * Cosine-distance vector search scoped to one event.
 *
 * `<=>` is pgvector's cosine distance operator. Returns the closest face per
 * photo so a group shot containing one person twice isn't listed twice.
 * Soft-deleted photos are excluded: face rows outlive a soft delete, so without
 * that filter the photo a guest asked to have removed is exactly the one their
 * next selfie hands back to them.
 */
export async function matchSelfie(
  eventId: string,
  embedding: number[],
  maxDistance = MAX_DISTANCE,
): Promise<FaceMatch[]> {
  const vec = toVectorLiteral(embedding);
  // SET LOCAL needs a transaction to be scoped to; outside one it would either
  // error or leak the setting to whatever else reuses this pooled connection.
  return withTransaction(async (tx) => {
    await tuneRecall(tx);
    const rows = await tx<FaceMatch>(
      `
      SELECT DISTINCT ON (p.id)
        p.id                AS photo_id,
        p.original_filename AS original_filename,
        p.web_key           AS web_key,
        p.storage_key       AS storage_key,
        (f.embedding <=> $1::vector) AS distance
      FROM faces f
      JOIN photos p ON p.id = f.photo_id
      WHERE f.event_id = $2
        AND (f.embedding <=> $1::vector) <= $3
        AND p.deleted_at IS NULL
        AND p.status = 'ready'
      ORDER BY p.id, distance ASC
      `,
      [vec, eventId, maxDistance],
    );
    return rows.sort((a, b) => a.distance - b.distance);
  });
}

/* ---- person clustering --------------------------------------------------- */

export type PersonCluster = {
  id: string;
  label: string | null;
  face_count: number;
  photo_count: number;
  cover_face_id: string | null;
};

/**
 * Group an event's faces into people.
 *
 * Single-link agglomerative clustering via union-find: every face is joined to
 * every other face within CLUSTER_DISTANCE, and the connected components are the
 * people. Single-link is the right choice for faces — the same person across a
 * wedding day forms a chain (ceremony lighting → dancefloor → group photo) that
 * centroid methods break apart, because no single centre is close to all of it.
 *
 * Its known weakness is chaining: one bad link can fuse two people. That is why
 * CLUSTER_DISTANCE is tighter than the search threshold, and why the
 * photographer can split and merge afterwards.
 *
 * Neighbours come from the HNSW index rather than a full pairwise scan, so this
 * is roughly O(n log n) instead of O(n²) — the difference between seconds and
 * minutes on a large wedding.
 */
export async function clusterEvent(eventId: string): Promise<{
  people: number;
  faces: number;
  singletons: number;
}> {
  const faces = await query<{ id: string; photo_id: string; det_score: number | null }>(
    `SELECT f.id, f.photo_id, f.det_score
       FROM faces f JOIN photos p ON p.id = f.photo_id
      WHERE f.event_id = $1 AND p.deleted_at IS NULL
      ORDER BY f.id`,
    [eventId],
  );
  if (faces.length === 0) {
    await query(`DELETE FROM person_clusters WHERE event_id = $1`, [eventId]);
    return { people: 0, faces: 0, singletons: 0 };
  }

  /* union-find */
  const parent = new Map<string, string>(faces.map((f) => [f.id, f.id]));
  const find = (x: string): string => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root)!;
    // Path compression — keeps repeated lookups flat on big events.
    let cur = x;
    while (parent.get(cur) !== root) {
      const next = parent.get(cur)!;
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const union = (a: string, b: string) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };

  // Neighbours per face, in one pass, using the index.
  const neighbours = await withTransaction(async (tx) => {
    await tuneRecall(tx);
    return tx<{ a: string; b: string }>(
      `SELECT f.id AS a, n.id AS b
         FROM faces f
         JOIN LATERAL (
           SELECT f2.id
             FROM faces f2
            WHERE f2.event_id = f.event_id AND f2.id <> f.id
            ORDER BY f2.embedding <=> f.embedding
            LIMIT 20
         ) n ON true
         JOIN faces fb ON fb.id = n.id
        WHERE f.event_id = $1
          AND (fb.embedding <=> f.embedding) <= $2`,
      [eventId, CLUSTER_DISTANCE],
    );
  });
  for (const { a, b } of neighbours) union(a, b);

  /* components -> rows */
  const groups = new Map<string, string[]>();
  for (const f of faces) {
    const root = find(f.id);
    (groups.get(root) ?? groups.set(root, []).get(root)!).push(f.id);
  }

  const byId = new Map(faces.map((f) => [f.id, f]));
  let singletons = 0;

  await withTransaction(async (tx) => {
    // Rebuilt from scratch each run. Labels the photographer typed are carried
    // across by matching on the cover face, which survives re-clustering far
    // more reliably than a cluster id does.
    const previous = await tx<{ label: string | null; cover_face_id: string | null }>(
      `SELECT label, cover_face_id FROM person_clusters
        WHERE event_id = $1 AND label IS NOT NULL`,
      [eventId],
    );
    const labelByFace = new Map(
      previous.filter((p) => p.cover_face_id).map((p) => [p.cover_face_id!, p.label]),
    );

    await tx(`UPDATE faces SET cluster_id = NULL WHERE event_id = $1`, [eventId]);
    await tx(`DELETE FROM person_clusters WHERE event_id = $1`, [eventId]);

    for (const members of groups.values()) {
      if (members.length === 1) singletons++;
      // Best-quality face becomes the thumbnail.
      const cover = members.reduce((best, id) =>
        (byId.get(id)?.det_score ?? 0) > (byId.get(best)?.det_score ?? 0) ? id : best,
      );
      const photos = new Set(members.map((id) => byId.get(id)!.photo_id));
      const carried = members.map((id) => labelByFace.get(id)).find(Boolean) ?? null;

      const [cluster] = await tx<{ id: string }>(
        `INSERT INTO person_clusters
           (event_id, label, face_count, photo_count, cover_face_id, centroid, updated_at)
         SELECT $1, $2, $3, $4, $5, AVG(f.embedding), now()
           FROM faces f WHERE f.id = ANY($6::uuid[])
         RETURNING id`,
        [eventId, carried, members.length, photos.size, cover, members],
      );
      await tx(`UPDATE faces SET cluster_id = $1 WHERE id = ANY($2::uuid[])`, [
        cluster.id,
        members,
      ]);
    }
  });

  return { people: groups.size, faces: faces.length, singletons };
}

/** An event's people, biggest first. Unnamed ones are numbered by the caller. */
export async function listPeople(eventId: string): Promise<PersonCluster[]> {
  return query<PersonCluster>(
    `SELECT c.id, c.label, c.face_count, c.photo_count, c.cover_face_id
       FROM person_clusters c
      WHERE c.event_id = $1
      ORDER BY c.face_count DESC, c.created_at`,
    [eventId],
  );
}

/* ---- watches ------------------------------------------------------------- */

/**
 * Record new photos matching any active watch on an event.
 *
 * Called after processing, and deliberately separate from sending: writing the
 * hits is idempotent (the primary key makes a repeat a no-op), so the notifier
 * can crash, retry, or run twice without a guest getting the same photo mailed
 * to them again.
 */
export async function recordWatchHits(
  eventId: string,
  photoIds: string[],
): Promise<number> {
  if (photoIds.length === 0) return 0;
  return withTransaction(async (tx) => {
    await tuneRecall(tx);
    const rows = await tx<{ watch_id: string }>(
      `INSERT INTO face_watch_hits (watch_id, photo_id, distance)
       SELECT w.id, f.photo_id, MIN(f.embedding <=> w.embedding)
         FROM face_watches w
         JOIN faces f ON f.event_id = w.event_id
         JOIN photos p ON p.id = f.photo_id
        WHERE w.event_id = $1
          AND w.unsubscribed_at IS NULL
          AND f.photo_id = ANY($2::uuid[])
          AND p.deleted_at IS NULL
          AND (f.embedding <=> w.embedding) <= $3
        GROUP BY w.id, f.photo_id
       ON CONFLICT (watch_id, photo_id) DO NOTHING
       RETURNING watch_id`,
      [eventId, photoIds, MAX_DISTANCE],
    );
    return rows.length;
  });
}

export const FACE_TUNING = { MAX_DISTANCE, CLUSTER_DISTANCE, EF_SEARCH };
