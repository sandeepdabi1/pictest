import { NextRequest, NextResponse, after } from "next/server";
import crypto from "crypto";
import { query } from "@/lib/db";
import { identifyToken } from "@/lib/apitoken";
import { makeKey, putObject } from "@/lib/storage";
import { consumeQuota, consumeBytes, QuotaExceeded } from "@/lib/quota";
import { processPendingForEvent } from "@/lib/process";

export const runtime = "nodejs";
export const maxDuration = 300;

/** One frame per request. A tethered camera produces them one at a time anyway. */
export const dynamic = "force-dynamic";

/**
 * Upload one file with a bearer token instead of a session.
 *
 * This is what the desktop watch folder posts to: a photographer tethers the
 * camera at the reception, points the watcher at the capture folder, and frames
 * appear in the gallery within seconds of being shot. Guests at the party can
 * find themselves before the cake is cut.
 *
 * A single multipart POST rather than the presign dance, because the watcher is
 * a trusted process on a real machine with a real connection — it does not need
 * bytes to bypass us, and one round trip is simpler to make reliable in a
 * script that has to survive a laptop lid closing.
 *
 * Auth: Authorization: Bearer wsp_…
 * Body: multipart/form-data with `file`, `eventId`, optional `relativePath`.
 */
export async function POST(req: NextRequest) {
  const identity = await identifyToken(req.headers.get("authorization"));
  if (!identity) {
    return NextResponse.json({ error: "invalid or missing API token" }, { status: 401 });
  }

  const form = await req.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: "expected multipart form data" }, { status: 400 });

  const file = form.get("file");
  const eventId = (form.get("eventId") ?? "").toString();
  if (!(file instanceof File) || !eventId) {
    return NextResponse.json({ error: "file and eventId are required" }, { status: 400 });
  }

  // A token scoped to one event may not write to another, even one the same
  // account owns. That scoping is the reason it is safe to leave the token on
  // a laptop at a venue.
  if (identity.eventId && identity.eventId !== eventId) {
    return NextResponse.json({ error: "this token is scoped to another event" }, { status: 403 });
  }

  const [event] = await query<{ id: string; photographer_id: string }>(
    `SELECT id, photographer_id FROM events WHERE id = $1`,
    [eventId],
  );
  if (!event) return NextResponse.json({ error: "event not found" }, { status: 404 });
  if (event.photographer_id !== identity.userId) {
    return NextResponse.json({ error: "not your event" }, { status: 403 });
  }

  const buf = Buffer.from(await file.arrayBuffer());
  // Hashed server-side from the real bytes. The watcher sends a hash too, for
  // its own cheap "have you got this?" check, but nothing here trusts it.
  const hash = crypto.createHash("sha256").update(buf).digest("hex");

  // The watcher re-scans its folder every few seconds and will re-offer files
  // it has already sent. This is the check that makes that harmless.
  const [dupe] = await query<{ id: string }>(
    `SELECT id FROM photos
      WHERE event_id = $1 AND content_hash = $2 AND deleted_at IS NULL LIMIT 1`,
    [eventId, hash],
  );
  if (dupe) return NextResponse.json({ duplicate: true, photoId: dupe.id });

  try {
    await consumeQuota(identity.userId, identity.role, "uploads", 1);
    await consumeBytes(identity.userId, identity.role, buf.byteLength);
  } catch (err) {
    if (err instanceof QuotaExceeded) {
      return NextResponse.json({ error: err.message }, { status: 429 });
    }
    throw err;
  }

  const key = makeKey(eventId, file.name);
  await putObject(key, buf);

  const relativePath = form.get("relativePath")?.toString() || null;
  const folderId = form.get("folderId")?.toString() || null;

  const [photo] = await query<{ id: string }>(
    `INSERT INTO photos (event_id, folder_id, original_filename, relative_path,
                         storage_key, status, content_hash, bytes, source)
     VALUES ($1,$2,$3,$4,$5,'pending',$6,$7,'watch')
     ON CONFLICT (event_id, content_hash)
       WHERE content_hash IS NOT NULL AND deleted_at IS NULL
       DO NOTHING
     RETURNING id`,
    [eventId, folderId, file.name, relativePath, key, hash, buf.byteLength],
  );

  if (photo) {
    after(async () => {
      try {
        await processPendingForEvent(eventId);
      } catch (err) {
        console.error("watch-folder processing failed:", err);
      }
    });
  }

  return NextResponse.json(
    { ok: true, photoId: photo?.id ?? null, duplicate: !photo },
    { status: 201 },
  );
}
