/**
 * Find objects in storage that no photo row points at, and register them.
 *
 * These are uploads that reached the bucket and then lost their registration —
 * the tab was closed, the page navigated, or the register call failed and was
 * swallowed. The bytes are paid for and nobody can see them.
 *
 * Only rescues keys shaped "<eventId>/<file>" where that event still exists, so
 * a stray object can never be attached to the wrong gallery. Skips "web/" keys:
 * those are derived copies, not uploads.
 *
 * Usage (from web/):
 *   node --env-file=.env.local scripts/rescue-orphans.mjs [--apply]
 * Without --apply it only reports.
 */
import pg from "pg";
import { S3Client, ListObjectsV2Command } from "@aws-sdk/client-s3";

const APPLY = process.argv.includes("--apply");

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
const s3 = new S3Client({
  region: process.env.B2_REGION ?? process.env.AWS_REGION,
  endpoint: process.env.B2_ENDPOINT ?? process.env.S3_ENDPOINT,
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.B2_KEY_ID ?? process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.B2_APP_KEY ?? process.env.AWS_SECRET_ACCESS_KEY,
  },
});
const BUCKET = process.env.B2_BUCKET ?? process.env.AWS_S3_BUCKET;

/* Everything currently in the bucket. */
const objects = [];
let token;
do {
  const r = await s3.send(
    new ListObjectsV2Command({ Bucket: BUCKET, MaxKeys: 1000, ContinuationToken: token }),
  );
  for (const o of r.Contents ?? []) {
    if (!o.Key.startsWith("web/")) objects.push({ key: o.Key, size: o.Size });
  }
  token = r.NextContinuationToken;
} while (token);
console.log(`storage holds ${objects.length} original objects`);

/* Everything the database knows about — including trashed rows, so a photo the
   photographer deleted is never resurrected. */
const known = new Set(
  (await pool.query(`SELECT storage_key FROM photos`)).rows.map((r) => r.storage_key),
);
const events = new Set(
  (await pool.query(`SELECT id FROM events`)).rows.map((r) => r.id),
);

const orphans = objects.filter((o) => {
  if (known.has(o.key)) return false;
  const eventId = o.key.split("/")[0];
  return events.has(eventId);
});

const bytes = orphans.reduce((s, o) => s + (o.size ?? 0), 0);
console.log(`orphaned objects: ${orphans.length} (${(bytes / 1048576).toFixed(1)} MB paid for but invisible)`);

const byEvent = new Map();
for (const o of orphans) {
  const e = o.key.split("/")[0];
  byEvent.set(e, (byEvent.get(e) ?? 0) + 1);
}
for (const [ev, n] of byEvent) {
  const [row] = (await pool.query(`SELECT name FROM events WHERE id = $1`, [ev])).rows;
  console.log(`  ${String(n).padStart(4)}  ${row?.name ?? ev}`);
}

if (!APPLY) {
  console.log("\nreport only — re-run with --apply to register them");
  await pool.end();
  process.exit(0);
}

let added = 0;
for (const o of orphans) {
  const eventId = o.key.split("/")[0];
  // makeKey() builds "<eventId>/<uuid>-<original name>", so the original
  // filename is everything after the first hyphen that follows the uuid.
  const tail = o.key.slice(eventId.length + 1);
  const name = tail.replace(/^[0-9a-f-]{36}-/i, "") || tail;
  const [row] = (
    await pool.query(
      `INSERT INTO photos (event_id, original_filename, storage_key, status, bytes)
       VALUES ($1, $2, $3, 'pending', $4)
       RETURNING id`,
      [eventId, name, o.key, o.size ?? null],
    )
  ).rows;
  if (row) added++;
}
console.log(`\nregistered ${added} photos — they will process on the next drain`);
await pool.end();
