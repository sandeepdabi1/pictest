import { query } from "./db";
import { toVectorLiteral } from "./ai";

const MAX_DISTANCE = Number(process.env.FACE_MATCH_MAX_DISTANCE ?? 0.55);

// `type` (not `interface`) so it satisfies the `Record<string, unknown>`
// constraint on `query<T>` — interfaces lack the implicit index signature.
export type FaceMatch = {
  photo_id: string;
  original_filename: string;
  web_key: string | null;
  storage_key: string;
  distance: number;
};

/**
 * Cosine-distance vector search scoped to one event.
 * `<=>` is pgvector's cosine distance operator. We return the closest face per
 * photo so a photo with multiple faces isn't duplicated.
 */
export async function matchSelfie(
  eventId: string,
  embedding: number[],
): Promise<FaceMatch[]> {
  const vec = toVectorLiteral(embedding);
  return query<FaceMatch>(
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
      -- A trashed photo must not come back through selfie search. The faces
      -- rows survive soft delete (they are only cascaded on a hard purge), so
      -- without this the photo a guest asked to have removed is exactly the
      -- one their next selfie hands straight back to them.
      AND p.deleted_at IS NULL
    ORDER BY p.id, distance ASC
    `,
    [vec, eventId, MAX_DISTANCE],
  ).then((rows) => rows.sort((a, b) => a.distance - b.distance));
}
