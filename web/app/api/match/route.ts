import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { embedSelfie } from "@/lib/ai";
import { matchSelfie } from "@/lib/faces";

export const runtime = "nodejs";
export const maxDuration = 60;

/** Multipart: eventId + selfie -> matching photos for that guest. */
export async function POST(req: NextRequest) {
  const form = await req.formData();
  const eventId = form.get("eventId")?.toString();
  const selfie = form.get("selfie");

  if (!eventId || !(selfie instanceof File)) {
    return NextResponse.json({ error: "eventId and selfie are required" }, { status: 400 });
  }
  const [event] = await query<{
    id: string;
    name: string;
    share_slug: string;
    allow_downloads: boolean;
  }>(
    `SELECT id, name, share_slug, allow_downloads FROM events WHERE id = $1`,
    [eventId],
  );
  if (!event) return NextResponse.json({ error: "event not found" }, { status: 404 });

  let embedding: number[];
  try {
    const face = await embedSelfie(Buffer.from(await selfie.arrayBuffer()), selfie.name);
    embedding = face.embedding;
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "selfie embedding failed" },
      { status: 422 },
    );
  }

  const matches = await matchSelfie(eventId, embedding);
  return NextResponse.json({
    allow_downloads: event.allow_downloads,
    // For the results screen's share/download actions.
    event: { name: event.name, share_slug: event.share_slug },
    matches,
  });
}
