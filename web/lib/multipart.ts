/**
 * Server-side bookkeeping for resumable uploads.
 *
 * The provider owns the bytes and the part list; this owns the answer to "which
 * upload id belongs to the file the photographer just re-dragged?", which the
 * provider cannot answer because storage keys carry a fresh uuid each time.
 * See db/migrations/013 for why that mapping needs a table at all.
 */
import { query } from "@/lib/db";
import { abortMultipart, listParts, PART_SIZE } from "@/lib/storage";

export type UploadSession = {
  id: string;
  event_id: string;
  user_id: string;
  storage_key: string;
  upload_id: string;
  content_hash: string | null;
  original_filename: string;
  relative_path: string | null;
  total_bytes: string | null;
  part_size: number;
  high_res: boolean;
  status: string;
};

/**
 * Load a session and prove the caller owns it.
 *
 * Ownership is checked on the session's own user_id rather than on the event,
 * so one photographer's abort or finish can never touch another's in-flight
 * upload even inside a shared event.
 */
export async function loadSession(
  sessionId: string,
  userId: string,
): Promise<UploadSession | null> {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return null;
  const [s] = await query<UploadSession>(
    `SELECT * FROM upload_sessions WHERE id = $1 AND user_id = $2`,
    [sessionId, userId],
  );
  return s ?? null;
}

/** Mark progress, so the sweeper can tell "slow" from "abandoned". */
export async function touchSession(sessionId: string): Promise<void> {
  await query(`UPDATE upload_sessions SET last_active_at = now() WHERE id = $1`, [
    sessionId,
  ]);
}

/**
 * How many parts a file of this size needs.
 *
 * Uses the session's recorded part_size rather than the current constant: if
 * PART_SIZE is ever tuned, uploads that were already in flight must keep being
 * cut the same way or their existing parts stop lining up.
 */
export function partCount(totalBytes: number, partSize = PART_SIZE): number {
  return Math.max(1, Math.ceil(totalBytes / partSize));
}

/**
 * Discard abandoned multipart uploads.
 *
 * Uncompleted parts are billed as stored data indefinitely and appear in no
 * object listing, which makes them invisible in precisely the way the 1,006
 * orphaned objects were — except worse, because not even a bucket listing
 * reveals them. Anything untouched for `idleHours` is presumed dead.
 *
 * Errors per session are swallowed on purpose: one upload id the provider has
 * already forgotten must not stop the sweep reaching the rest.
 */
export async function sweepStaleSessions(idleHours = 24, limit = 50): Promise<number> {
  const stale = await query<{ id: string; storage_key: string; upload_id: string }>(
    `SELECT id, storage_key, upload_id FROM upload_sessions
      WHERE status = 'active' AND last_active_at < now() - ($1 || ' hours')::interval
      LIMIT $2`,
    [String(idleHours), limit],
  );
  let swept = 0;
  for (const s of stale) {
    try {
      await abortMultipart(s.storage_key, s.upload_id);
    } catch {
      /* already gone provider-side — the row still needs closing */
    }
    await query(`UPDATE upload_sessions SET status = 'aborted' WHERE id = $1`, [s.id]);
    swept++;
  }
  return swept;
}

/**
 * Parts the bucket already holds for a session, as plain part numbers.
 *
 * Returns an empty list if the provider has forgotten the upload — that is not
 * an error, it just means there is nothing to resume and the caller should
 * start fresh.
 */
export async function uploadedPartNumbers(s: {
  storage_key: string;
  upload_id: string;
}): Promise<number[]> {
  try {
    const parts = await listParts(s.storage_key, s.upload_id);
    return parts.map((p) => p.PartNumber);
  } catch {
    return [];
  }
}
