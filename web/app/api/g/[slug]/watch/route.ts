import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { embedSelfie, toVectorLiteral } from "@/lib/ai";
import { guestKey } from "@/lib/guestpass";
import { resolveGuestEvent, isLocked } from "@/lib/guestevent";
import { rateLimit, clientIp } from "@/lib/ratelimit";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * "Tell me when I show up in this gallery."
 *
 * A guest hands over a selfie and an email; we keep the 512-number embedding and
 * the address, and mail them when a photo containing that face lands. The image
 * is still discarded — the embedding is not reversible into a photograph, and
 * it is the minimum that makes the promise keepable.
 *
 * The alternative every competitor ships is a blast to everyone whenever the
 * photographer uploads anything, which trains people to ignore it.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const event = await resolveGuestEvent(slug);
  if (!event) return NextResponse.json({ error: "not found" }, { status: 404 });
  if (await isLocked(event)) {
    return NextResponse.json({ error: "locked" }, { status: 401 });
  }

  const within = await rateLimit(`watch:${event.id}:${clientIp(req)}`, 10, 3600);
  if (!within) {
    return NextResponse.json({ error: "Too many attempts." }, { status: 429 });
  }

  const form = await req.formData().catch(() => null);
  const selfie = form?.get("selfie");
  const email = (form?.get("email") ?? "").toString().trim().toLowerCase();
  const label = (form?.get("name") ?? "").toString().trim().slice(0, 80) || null;

  if (!(selfie instanceof File)) {
    return NextResponse.json({ error: "selfie is required" }, { status: 400 });
  }
  // Deliberately a loose check: the address only has to be good enough to send
  // to, and rejecting valid-but-unusual addresses is worse than a bounce.
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return NextResponse.json({ error: "Enter an email we can reach you at." }, { status: 400 });
  }

  let embedding: number[];
  try {
    const face = await embedSelfie(Buffer.from(await selfie.arrayBuffer()), selfie.name);
    embedding = face.embedding;
  } catch {
    return NextResponse.json(
      { error: "Couldn't find a face in that photo. Try a clearer, front-facing one." },
      { status: 422 },
    );
  }

  const key = await guestKey();
  const [watch] = await query<{ id: string }>(
    `INSERT INTO face_watches (event_id, embedding, label, email, guest_key)
     VALUES ($1, $2::vector, $3, $4, $5)
     ON CONFLICT (event_id, guest_key) DO UPDATE
       SET embedding = EXCLUDED.embedding,
           email     = EXCLUDED.email,
           label     = COALESCE(EXCLUDED.label, face_watches.label),
           unsubscribed_at = NULL
     RETURNING id`,
    [event.id, toVectorLiteral(embedding), label, email, key],
  );

  // Photos already in the gallery are matched immediately and marked as
  // already-notified, so signing up doesn't trigger a mail about the fifty
  // photos the guest can see on screen right now.
  const [{ count: existing }] = await query<{ count: number }>(
    `WITH seeded AS (
       INSERT INTO face_watch_hits (watch_id, photo_id, distance, notified_at)
       SELECT $1, f.photo_id, MIN(f.embedding <=> w.embedding), now()
         FROM face_watches w
         JOIN faces f  ON f.event_id = w.event_id
         JOIN photos p ON p.id = f.photo_id
        WHERE w.id = $1 AND p.deleted_at IS NULL
          AND (f.embedding <=> w.embedding) <= $2
        GROUP BY f.photo_id
       ON CONFLICT (watch_id, photo_id) DO NOTHING
       RETURNING 1)
     SELECT COUNT(*)::int AS count FROM seeded`,
    [watch.id, Number(process.env.FACE_MATCH_MAX_DISTANCE ?? 0.55)],
  );

  return NextResponse.json({ ok: true, watching: true, alreadyIn: existing });
}

/** Stop watching. The guest key is the credential — no account, no login. */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const event = await resolveGuestEvent(slug);
  if (!event) return NextResponse.json({ error: "not found" }, { status: 404 });

  const key = await guestKey();
  await query(
    `UPDATE face_watches SET unsubscribed_at = now()
      WHERE event_id = $1 AND guest_key = $2`,
    [event.id, key],
  );
  return NextResponse.json({ ok: true, watching: false });
}

/** Is this visitor already watching? Drives the button's state on load. */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const event = await resolveGuestEvent(slug);
  if (!event) return NextResponse.json({ error: "not found" }, { status: 404 });

  const key = await guestKey();
  const [row] = await query<{ email: string | null }>(
    `SELECT email FROM face_watches
      WHERE event_id = $1 AND guest_key = $2 AND unsubscribed_at IS NULL`,
    [event.id, key],
  );
  return NextResponse.json({ watching: Boolean(row), email: row?.email ?? null });
}
