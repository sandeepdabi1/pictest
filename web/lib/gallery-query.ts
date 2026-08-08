/**
 * Server-only photo queries: keyset ("cursor") pagination over each of the six
 * sort strategies defined in lib/gallery.ts.
 *
 * Why keyset and not OFFSET: a 5,000-photo wedding paged with LIMIT/OFFSET makes
 * Postgres walk and discard every earlier row on each page, so page 40 costs
 * forty times page 1 — and any upload landing mid-scroll shifts every subsequent
 * page, duplicating or skipping photos. Keyset carries the last row's
 * (sort_value, id) forward and asks for "strictly after this", which is one
 * index seek regardless of depth and is stable under concurrent uploads.
 *
 * Split from lib/gallery.ts so the client bundle never reaches `pg`.
 */
import { query } from "./db";
import type { SortStrategy } from "./gallery";

/**
 * SQL fragment for a strategy's sort key.
 *
 * CAPTURED_AT coalesces to uploaded_at deliberately: a gallery mixes DSLR files
 * (which carry EXIF) with WhatsApp forwards and screenshots (which don't), and
 * a NULL sort key would both bunch those at one end and break the row
 * comparison below — `(NULL, id) < (x, y)` is NULL, not false, so those rows
 * would silently vanish from every page after the first.
 */
function sortKey(strategy: SortStrategy): { expr: string; dir: "ASC" | "DESC" } {
  switch (strategy) {
    case "UPLOADED_AT_ASC":
      return { expr: "p.uploaded_at", dir: "ASC" };
    case "CAPTURED_AT_DESC":
      return { expr: "COALESCE(p.captured_at, p.uploaded_at)", dir: "DESC" };
    case "CAPTURED_AT_ASC":
      return { expr: "COALESCE(p.captured_at, p.uploaded_at)", dir: "ASC" };
    case "NAME_ASC":
      return { expr: "p.original_filename", dir: "ASC" };
    case "NAME_DESC":
      return { expr: "p.original_filename", dir: "DESC" };
    case "UPLOADED_AT_DESC":
    default:
      return { expr: "p.uploaded_at", dir: "DESC" };
  }
}

/** Is this strategy's key a timestamp (vs. a filename)? Drives cursor casting. */
function isTimeSort(strategy: SortStrategy): boolean {
  return strategy.startsWith("UPLOADED_AT") || strategy.startsWith("CAPTURED_AT");
}

/* ---- cursors ------------------------------------------------------------- */

type Cursor = { v: string; id: string };

/**
 * Cursors are opaque base64url — not because the contents are secret (they're
 * a timestamp and a photo id the caller already has), but so the wire format
 * stays ours to change without breaking clients that stored one.
 */
export function encodeCursor(value: string | Date, id: string): string {
  const v = value instanceof Date ? value.toISOString() : String(value);
  return Buffer.from(JSON.stringify({ v, id }), "utf8").toString("base64url");
}

export function decodeCursor(raw: unknown): Cursor | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 512) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (typeof parsed?.v !== "string" || typeof parsed?.id !== "string") return null;
    return { v: parsed.v, id: parsed.id };
  } catch {
    return null;
  }
}

/* ---- paged photo query --------------------------------------------------- */

export type GalleryPhoto = {
  id: string;
  original_filename: string;
  storage_key: string;
  web_key: string | null;
  width: number | null;
  height: number | null;
  folder_id: string | null;
  status: string;
  indexed: boolean;
  error: string | null;
  is_guest_upload: boolean;
  captured_at: string | null;
  uploaded_at: string;
  face_count: number;
  favorite_count: number;
  high_res: boolean;
  deleted_at: string | null;
  delete_reason: string | null;
  /** The value this row sorted on — the client hands it back as the cursor. */
  sort_value: string;
};

/**
 * Which faces filter a gallery is showing.
 * "group" is >1 face — the shots worth printing large; "none" surfaces the
 * detail and scenery frames, which is what a photographer culls first.
 */
export type FaceFilter = "any" | "group" | "solo" | "none";

export function normalizeFaceFilter(value: unknown): FaceFilter {
  return value === "group" || value === "solo" || value === "none" ? value : "any";
}

export type PhotoPage = {
  photos: GalleryPhoto[];
  /** Pass to the next call; null when the last page has been served. */
  nextCursor: string | null;
};

export type ListPhotosOptions = {
  eventId: string;
  strategy: SortStrategy;
  limit: number;
  cursor?: string | null;
  /** Folder id, or "unsorted" for folder_id IS NULL. Omit for everything. */
  folderId?: string | null;
  /** Guest view: hide anything still processing or failed. */
  readyOnly?: boolean;
  /** "See previous photos" off — only frames uploaded at/after this instant. */
  uploadedSince?: Date | null;
  /** How many faces the photo must contain. Default "any". */
  faces?: FaceFilter;
  /** Only photos somebody starred. */
  favoritesOnly?: boolean;
  /**
   * Which side of the trash to read. "live" (default) is what every guest and
   * gallery view wants; "deleted" is the trash screen; "all" exists only for
   * the owner's own bookkeeping.
   */
  scope?: "live" | "deleted" | "all";
};

/**
 * The WHERE fragments shared by listPhotos and countPhotos.
 *
 * Extracted so the two cannot drift: a filter applied to the list but not the
 * count produces a gallery that says "60 of 47" and paginates past its own end.
 * `next` returns the index of the parameter just pushed.
 */
function buildFilters(
  opts: Pick<
    ListPhotosOptions,
    "eventId" | "folderId" | "readyOnly" | "uploadedSince" | "faces" | "favoritesOnly" | "scope"
  >,
  params: unknown[],
  col: (name: string) => string,
): string[] {
  const where: string[] = [`${col("event_id")} = $1`];
  const push = (v: unknown) => params.push(v);

  // Soft delete. Defaulting to "live" is deliberate: a caller that forgets to
  // pass a scope gets the safe answer rather than leaking trashed photos.
  const scope = opts.scope ?? "live";
  if (scope === "live") where.push(`${col("deleted_at")} IS NULL`);
  else if (scope === "deleted") where.push(`${col("deleted_at")} IS NOT NULL`);

  if (opts.folderId === "unsorted") {
    where.push(`${col("folder_id")} IS NULL`);
  } else if (opts.folderId) {
    push(opts.folderId);
    where.push(`${col("folder_id")} = $${params.length}`);
  }

  if (opts.readyOnly) where.push(`${col("status")} = 'ready'`);

  if (opts.uploadedSince) {
    push(opts.uploadedSince);
    where.push(`${col("uploaded_at")} >= $${params.length}`);
  }

  switch (opts.faces) {
    case "group":
      where.push(`${col("face_count")} > 1`);
      break;
    case "solo":
      where.push(`${col("face_count")} = 1`);
      break;
    case "none":
      where.push(`${col("face_count")} = 0`);
      break;
  }

  if (opts.favoritesOnly) where.push(`${col("favorite_count")} > 0`);

  return where;
}

/**
 * One page of an event's photos under a given sort strategy.
 *
 * The WHERE uses a row comparison — `(sort_key, id) < (cursor_v, cursor_id)` —
 * rather than the usual `key < v OR (key = v AND id < id)`. Both are correct,
 * but the row form is what Postgres can satisfy directly from the composite
 * index, and it stays right when many photos share a timestamp (a burst, or a
 * whole batch that landed in the same second).
 */
export async function listPhotos(opts: ListPhotosOptions): Promise<PhotoPage> {
  const { expr, dir } = sortKey(opts.strategy);
  const limit = Math.min(Math.max(1, Math.trunc(opts.limit)), 300);

  const params: unknown[] = [opts.eventId];
  const where = buildFilters(opts, params, (c) => `p.${c}`);

  const cursor = decodeCursor(opts.cursor);
  if (cursor) {
    // Cast the cursor value to the sort key's own type so the comparison is a
    // typed index probe, not a string compare against a timestamp column.
    const cast = isTimeSort(opts.strategy) ? "::timestamptz" : "::text";
    params.push(cursor.v, cursor.id);
    const cmp = dir === "DESC" ? "<" : ">";
    where.push(
      `(${expr}, p.id) ${cmp} ($${params.length - 1}${cast}, $${params.length}::uuid)`,
    );
  }

  // One extra row is fetched purely to answer "is there a next page?" without a
  // second COUNT query; it's sliced off before returning.
  params.push(limit + 1);

  const rows = await query<GalleryPhoto>(
    `SELECT p.id, p.original_filename, p.storage_key, p.web_key,
            p.width, p.height, p.folder_id, p.status, p.indexed, p.error,
            p.uploaded_by IS NOT NULL AS is_guest_upload,
            p.captured_at, p.uploaded_at,
            p.face_count, p.favorite_count, p.high_res,
            p.deleted_at, p.delete_reason,
            -- ::text, not the native type. A timestamptz comes back to node as
            -- a Date, and Date.toISOString() emits milliseconds while Postgres
            -- stores microseconds — so a cursor built from it is rounded down.
            -- Ascending, that re-includes the row it was minted from (duplicates
            -- across pages); descending, it skips every row sharing that
            -- millisecond (silent data loss). Postgres's own text rendering
            -- round-trips through ::timestamptz exactly.
            ${expr}::text AS sort_value
       FROM photos p
      WHERE ${where.join(" AND ")}
      ORDER BY ${expr} ${dir}, p.id ${dir}
      LIMIT $${params.length}`,
    params,
  );

  const hasMore = rows.length > limit;
  const photos = hasMore ? rows.slice(0, limit) : rows;
  const last = photos[photos.length - 1];
  return {
    photos,
    nextCursor: hasMore && last ? encodeCursor(last.sort_value, last.id) : null,
  };
}

/** Total photo count for an event, honouring exactly the same filters as the list. */
export async function countPhotos(
  opts: Pick<
    ListPhotosOptions,
    "eventId" | "folderId" | "readyOnly" | "uploadedSince" | "faces" | "favoritesOnly" | "scope"
  >,
): Promise<number> {
  const params: unknown[] = [opts.eventId];
  const where = buildFilters(opts, params, (c) => c);

  const [row] = await query<{ count: number }>(
    `SELECT COUNT(*)::int AS count FROM photos WHERE ${where.join(" AND ")}`,
    params,
  );
  return row?.count ?? 0;
}

/**
 * Every photo id matching a filter set — the server side of "select all".
 *
 * A keyset-paginated gallery only ever holds one page in the browser, so
 * "select all 3,000" cannot mean "the ids you have". The client sends the same
 * filter parameters the list was built from and the server resolves them to
 * ids, which keeps the two definitions of "all" from ever disagreeing.
 *
 * Capped: a bulk action over an unbounded set is a way to lock a table by
 * accident. The caller is told when the cap bit so it can say so.
 */
export async function idsMatching(
  opts: Pick<
    ListPhotosOptions,
    "eventId" | "folderId" | "readyOnly" | "uploadedSince" | "faces" | "favoritesOnly" | "scope"
  >,
  cap = 5000,
): Promise<{ ids: string[]; capped: boolean }> {
  const params: unknown[] = [opts.eventId];
  const where = buildFilters(opts, params, (c) => c);
  params.push(cap + 1);

  const rows = await query<{ id: string }>(
    `SELECT id FROM photos WHERE ${where.join(" AND ")}
      ORDER BY uploaded_at DESC, id DESC
      LIMIT $${params.length}`,
    params,
  );
  return { ids: rows.slice(0, cap).map((r) => r.id), capped: rows.length > cap };
}
