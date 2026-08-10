/**
 * Sending "you appeared in a new photo" emails.
 *
 * Separated from the matching in lib/faces.ts on purpose: recording a hit is
 * idempotent and cheap, sending is neither. Keeping them apart means the
 * notifier can crash mid-batch, be retried, or run twice concurrently without a
 * guest getting the same photo mailed to them again — the notified_at stamp is
 * claimed before the message goes out.
 */
import { query, withTransaction } from "./db";
import { sendEmail, emailConfigured } from "./mailer";

/** Never mail more often than this per watch, however fast photos arrive. */
const QUIET_PERIOD_MINUTES = Number(process.env.FACE_NOTIFY_QUIET_MINUTES ?? 30);

type Pending = {
  watch_id: string;
  email: string;
  label: string | null;
  event_name: string;
  share_slug: string;
  hits: number;
};

/**
 * Send one digest per watch that has unnotified hits and is out of its quiet
 * period. Returns how many messages went out.
 *
 * A digest rather than one mail per photo: a photographer uploading 400 frames
 * would otherwise send a guest 40 emails in a minute, which is indistinguishable
 * from spam and gets the sending domain blocked.
 */
export async function sendWatchNotifications(eventId?: string): Promise<number> {
  // No relay configured (local dev, or a deploy missing SMTP_*). Claiming hits
  // here would mark photos notified that nobody was told about, so leave them
  // queued for a later run that can actually send.
  if (!emailConfigured()) return 0;

  const pending = await query<Pending>(
    `SELECT w.id AS watch_id, w.email, w.label,
            e.name AS event_name, e.share_slug,
            COUNT(h.photo_id)::int AS hits
       FROM face_watches w
       JOIN events e ON e.id = w.event_id
       JOIN face_watch_hits h ON h.watch_id = w.id AND h.notified_at IS NULL
      WHERE w.unsubscribed_at IS NULL
        AND w.email IS NOT NULL
        AND (w.last_notified_at IS NULL
             OR w.last_notified_at < now() - make_interval(mins => $2))
        ${eventId ? "AND w.event_id = $1" : ""}
      GROUP BY w.id, w.email, w.label, e.name, e.share_slug`,
    eventId ? [eventId, QUIET_PERIOD_MINUTES] : [QUIET_PERIOD_MINUTES],
  );

  let sent = 0;
  const base = (process.env.APP_URL ?? "https://www.wesharephotos.com").replace(/\/+$/, "");

  for (const p of pending) {
    // Claim first. If the send then fails we have marked photos as notified
    // that weren't — annoying, but the alternative is mailing them twice, and
    // between those two a missed notification is much the lesser harm.
    const claimed = await withTransaction(async (tx) => {
      const rows = await tx<{ photo_id: string }>(
        `UPDATE face_watch_hits SET notified_at = now()
          WHERE watch_id = $1 AND notified_at IS NULL
          RETURNING photo_id`,
        [p.watch_id],
      );
      await tx(`UPDATE face_watches SET last_notified_at = now() WHERE id = $1`, [
        p.watch_id,
      ]);
      return rows.length;
    });
    if (claimed === 0) continue;

    const link = `${base}/g/${p.share_slug}`;
    const who = p.label ? `${p.label}, you` : "You";
    const n = claimed;
    try {
      await sendEmail(
        p.email,
        n === 1
          ? `A new photo of you from ${p.event_name}`
          : `${n} new photos of you from ${p.event_name}`,
        `${who} appeared in ${n === 1 ? "a new photo" : `${n} new photos`} ` +
          `from ${p.event_name}.\n\n` +
          `See them: ${link}\n\n` +
          `You asked to be told when you show up in this gallery. ` +
          `Open the gallery and choose "Stop notifying me" to turn this off.\n`,
      );
      sent++;
    } catch (err) {
      console.error(`watch notification failed for ${p.watch_id}:`, err);
    }
  }
  return sent;
}
