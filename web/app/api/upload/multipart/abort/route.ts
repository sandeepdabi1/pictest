import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { abortMultipart } from "@/lib/storage";
import { loadSession } from "@/lib/multipart";
import { refundQuota } from "@/lib/quota";

export const runtime = "nodejs";

/**
 * Give up on a resumable upload and release its parts.
 *
 * Called when the photographer cancels, and — via sendBeacon — when the tab
 * closes mid-upload. Uncompleted parts are billed as stored data indefinitely
 * and show up in no object listing, so an upload nobody aborts is a cost that
 * is both permanent and invisible.
 *
 * Body: { sessionId }
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "login required" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const session = await loadSession((body.sessionId ?? "").toString(), user.id);
  // Nothing to do, and nothing worth telling the client about — an abort that
  // arrives twice, or after a completion, is a success from its point of view.
  if (!session || session.status !== "active") return NextResponse.json({ ok: true });

  try {
    await abortMultipart(session.storage_key, session.upload_id);
  } catch {
    /* provider already dropped it; the row still needs closing */
  }
  await query(`UPDATE upload_sessions SET status = 'aborted' WHERE id = $1`, [session.id]);

  // The upload slot was reserved at start; a cancelled upload should not spend
  // it, or a flaky connection would eat the day's allowance without uploading.
  await refundQuota(user.id, "uploads", 1);

  return NextResponse.json({ ok: true });
}
