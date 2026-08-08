import { NextRequest, NextResponse } from "next/server";
import { query, withTransaction } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { guestKey } from "@/lib/guestpass";
import { resolveGuestEvent, isLocked } from "@/lib/guestevent";
import { rateLimit, clientIp } from "@/lib/ratelimit";

export const runtime = "nodejs";

/**
 * Favourites and comments for one photo, from the guest side.
 *
 * Both live here because they answer the same question — "what did people think
 * of this frame?" — and both need the same three checks first: the gallery is
 * open to this visitor, the photo is really in it, and who is asking.
 *
 * Identity is the interesting part. Guests do not sign up, so a favourite is
 * attributed to either a users row (when they happen to have one) or the signed
 * anonymous guest key. That is what makes a favourite editable and countable
 * once, instead of every tap adding another star.
 */

/** Resolve the event + photo, or an error response. Shared by GET and POST. */
async function resolve(slug: string, photoId: string) {
  const event = await resolveGuestEvent(slug);
  if (!event) return { error: NextResponse.json({ error: "not found" }, { status: 404 }) };
  if (await isLocked(event)) {
    return { error: NextResponse.json({ error: "locked" }, { status: 401 }) };
  }
  const [photo] = await query<{ id: string }>(
    `SELECT id FROM photos WHERE id = $1 AND event_id = $2 AND deleted_at IS NULL`,
    [photoId, event.id],
  );
  if (!photo) {
    return { error: NextResponse.json({ error: "photo not found" }, { status: 404 }) };
  }
  return { event, photo };
}

/** Current state for this visitor: their own star, the count, and the thread. */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ slug: string; photoId: string }> },
) {
  const { slug, photoId } = await params;
  const r = await resolve(slug, photoId);
  if (r.error) return r.error;

  const user = await getCurrentUser();
  const key = await guestKey();

  const [mine] = await query<{ is_favorite: boolean }>(
    `SELECT is_favorite FROM user_selections
      WHERE photo_id = $1 AND (($2::uuid IS NOT NULL AND user_id = $2) OR guest_key = $3)
      LIMIT 1`,
    [photoId, user?.id ?? null, key],
  );

  const [{ count }] = await query<{ count: number }>(
    `SELECT COUNT(*)::int AS count FROM user_selections
      WHERE photo_id = $1 AND is_favorite = true`,
    [photoId],
  );

  const comments = r.event!.allow_comments
    ? await query(
        `SELECT id, author_label, body, created_at
           FROM photo_comments
          WHERE photo_id = $1 AND is_hidden = false
          ORDER BY created_at
          LIMIT 200`,
        [photoId],
      )
    : [];

  return NextResponse.json({
    isFavorite: mine?.is_favorite ?? false,
    favoriteCount: count,
    comments,
    commentsEnabled: r.event!.allow_comments,
  });
}

/**
 * Body: { favorite?: boolean, comment?: string, name?: string }
 * Either or both. `favorite` toggles this visitor's own star; `comment` appends
 * to the thread.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string; photoId: string }> },
) {
  const { slug, photoId } = await params;
  const r = await resolve(slug, photoId);
  if (r.error) return r.error;
  const event = r.event!;

  const within = await rateLimit(`engage:${event.id}:${clientIp(req)}`, 120, 600);
  if (!within) {
    return NextResponse.json({ error: "Slow down a moment." }, { status: 429 });
  }

  const body = await req.json().catch(() => ({}));
  const user = await getCurrentUser();
  const key = await guestKey();
  const label =
    user?.name || (typeof body.name === "string" && body.name.trim()
      ? body.name.trim().slice(0, 80)
      : "Guest");

  await withTransaction(async (tx) => {
    if (typeof body.favorite === "boolean") {
      // user_selections predates anonymous guests and is UNIQUE(user_id,
      // photo_id), so an anonymous row cannot rely on that constraint. Update
      // first, insert only if nothing matched — same effect, no dependency on a
      // constraint that doesn't cover this case.
      const updated = await tx<{ id: string }>(
        `UPDATE user_selections
            SET is_favorite = $3, updated_at = now(), event_id = COALESCE(event_id, $4)
          WHERE photo_id = $1
            AND (($2::uuid IS NOT NULL AND user_id = $2) OR guest_key = $5)
          RETURNING id`,
        [photoId, user?.id ?? null, body.favorite, event.id, key],
      );
      if (updated.length === 0 && body.favorite) {
        await tx(
          `INSERT INTO user_selections
             (user_id, guest_key, photo_id, event_id, is_favorite, updated_at)
           VALUES ($1, $2, $3, $4, true, now())
           ON CONFLICT (user_id, photo_id) DO UPDATE
             SET is_favorite = true, updated_at = now()`,
          [user?.id ?? null, user ? null : key, photoId, event.id],
        );
      }
      // Recount rather than increment: a double-tap, a retry, or two tabs would
      // otherwise leave the denormalised counter permanently wrong.
      await tx(
        `UPDATE photos
            SET favorite_count = (SELECT COUNT(*)::int FROM user_selections
                                   WHERE photo_id = $1 AND is_favorite = true)
          WHERE id = $1`,
        [photoId],
      );
    }

    const text = typeof body.comment === "string" ? body.comment.trim().slice(0, 2000) : "";
    if (text && event.allow_comments) {
      await tx(
        `INSERT INTO photo_comments (photo_id, event_id, author_id, author_label, body)
         VALUES ($1, $2, $3, $4, $5)`,
        [photoId, event.id, user?.id ?? null, label, text],
      );
    }
  });

  const [{ count }] = await query<{ count: number }>(
    `SELECT COUNT(*)::int AS count FROM user_selections
      WHERE photo_id = $1 AND is_favorite = true`,
    [photoId],
  );
  const comments = event.allow_comments
    ? await query(
        `SELECT id, author_label, body, created_at
           FROM photo_comments
          WHERE photo_id = $1 AND is_hidden = false
          ORDER BY created_at LIMIT 200`,
        [photoId],
      )
    : [];

  return NextResponse.json({
    ok: true,
    isFavorite: body.favorite === true,
    favoriteCount: count,
    comments,
  });
}
