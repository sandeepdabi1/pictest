import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { makeKey, presignUpload, storageDriver } from "@/lib/storage";

export const runtime = "nodejs";

const MAX_FILES_PER_REQUEST = 100;

/**
 * Step 1 of direct-to-S3 upload: hand the browser a presigned PUT URL per file so
 * it can upload straight to S3 (bypassing this server — the path that scales to
 * 20–100GB albums). On the local-disk driver there's no S3 to target, so we reply
 * { direct: false } and the client falls back to the classic /api/upload route.
 *
 * Body: { eventId, files: [{ name }] }
 * Reply: { direct: true, uploads: [{ name, key, url }] }  (same order as input)
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || user.role !== "photographer") {
    return NextResponse.json({ error: "photographer login required" }, { status: 401 });
  }
  const body = await req.json().catch(() => ({}));
  const eventId = body.eventId?.toString();
  if (!eventId) {
    return NextResponse.json({ error: "eventId is required" }, { status: 400 });
  }
  const [event] = await query<{ id: string; photographer_id: string }>(
    `SELECT id, photographer_id FROM events WHERE id = $1`,
    [eventId],
  );
  if (!event) return NextResponse.json({ error: "event not found" }, { status: 404 });
  if (event.photographer_id !== user.id) {
    return NextResponse.json({ error: "not your event" }, { status: 403 });
  }

  if (storageDriver() !== "s3") {
    return NextResponse.json({ direct: false });
  }

  const files = Array.isArray(body.files) ? body.files : [];
  if (files.length === 0) {
    return NextResponse.json({ error: "no files" }, { status: 400 });
  }
  if (files.length > MAX_FILES_PER_REQUEST) {
    return NextResponse.json(
      { error: `max ${MAX_FILES_PER_REQUEST} files per request` },
      { status: 400 },
    );
  }

  const uploads = await Promise.all(
    files.map(async (f: { name?: string }) => {
      const name = (f?.name ?? "file").toString();
      const key = makeKey(eventId, name); // always under "<eventId>/", verified on complete
      const url = await presignUpload(key);
      return { name, key, url };
    }),
  );

  return NextResponse.json({ direct: true, uploads });
}
