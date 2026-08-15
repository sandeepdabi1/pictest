import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { presignPart } from "@/lib/storage";
import { loadSession, touchSession } from "@/lib/multipart";

export const runtime = "nodejs";

/** Signed in one call rather than per part — a 4GB file is 500 parts. */
const MAX_PARTS_PER_REQUEST = 100;

/**
 * Presigned PUT URLs for a batch of part numbers.
 *
 * Signed in batches as the upload progresses, not all up front: a signature is
 * valid for an hour, and a 40GB album takes longer than that, so URLs minted at
 * the start would expire mid-upload and turn into 403s that look exactly like a
 * network failure.
 *
 * Body:  { sessionId, partNumbers: number[] }
 * Reply: { urls: [{ partNumber, url }] }
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "login required" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const session = await loadSession((body.sessionId ?? "").toString(), user.id);
  if (!session) return NextResponse.json({ error: "session not found" }, { status: 404 });
  if (session.status !== "active") {
    return NextResponse.json({ error: `session is ${session.status}` }, { status: 409 });
  }

  const requested = Array.isArray(body.partNumbers) ? body.partNumbers : [];
  const partNumbers = requested
    .map((n: unknown) => Number(n))
    // S3 part numbers are 1-based and cap at 10,000. Filtering rather than
    // erroring keeps a client bug from failing an otherwise fine upload.
    .filter((n: number) => Number.isInteger(n) && n >= 1 && n <= 10_000)
    .slice(0, MAX_PARTS_PER_REQUEST);

  if (partNumbers.length === 0) {
    return NextResponse.json({ error: "no valid part numbers" }, { status: 400 });
  }

  const urls = await Promise.all(
    partNumbers.map(async (partNumber: number) => ({
      partNumber,
      url: await presignPart(session.storage_key, session.upload_id, partNumber),
    })),
  );

  await touchSession(session.id);
  return NextResponse.json({ urls });
}
