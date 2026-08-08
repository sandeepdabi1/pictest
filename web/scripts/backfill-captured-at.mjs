/**
 * Backfill photos.captured_at from EXIF for rows uploaded before capture time
 * was recorded — and before the client stopped stripping it.
 *
 * Two things make this cheap and safe to run against production:
 *
 *   Ranged reads. Capture time sits in the APP1 segment near the front of a
 *   JPEG, so this pulls a 64KB prefix rather than the whole original. Across
 *   700 camera frames that is tens of megabytes instead of several gigabytes.
 *   If a prefix turns out to be inconclusive — a big embedded thumbnail can
 *   push the marker chain past the window — it retries that one file with a
 *   larger range rather than recording a wrong answer.
 *
 *   A real resume cursor. exif_scanned_at is stamped on every row that reaches
 *   a verdict, including "this file genuinely has no EXIF". Without it the only
 *   available predicate is captured_at IS NULL, which conflates "no EXIF" with
 *   "not looked at yet" — so every re-run would re-download the EXIF-less
 *   majority forever and the job would never converge.
 *
 * Usage (from web/):
 *   node --env-file=.env.local scripts/backfill-captured-at.mjs [--dry] [--limit N]
 */
import pg from "pg";
import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";

const DRY = process.argv.includes("--dry");
const limitArg = process.argv.indexOf("--limit");
const LIMIT = limitArg > -1 ? Number(process.argv[limitArg + 1]) : Infinity;

const HEAD_BYTES = 64 * 1024; // first attempt
const WIDE_BYTES = 1024 * 1024; // retry when the prefix was inconclusive
const CONCURRENCY = 6; // polite to B2, still finishes 700 rows in seconds

/* ---- EXIF: marker walk + TIFF parse -------------------------------------
   Deliberately self-contained. Importing lib/exif.ts would drag in sharp and
   the "@/..." alias, neither of which a plain node script has. The logic is the
   same walk, and the parser is small enough that a copy is honest.          */

const EXIF_ID = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00];

function findExifApp1(b) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xff) { i++; continue; }
    if (marker === 0xda || marker === 0xd9) return null; // scan started
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2) return null;
    const end = i + 2 + len;
    if (marker === 0xe1 && EXIF_ID.every((x, k) => b[i + 4 + k] === x)) {
      return end > b.length ? null : b.subarray(i + 4 + 6, end);
    }
    i = end;
  }
  return null;
}

/** Did we see enough of the header for "no EXIF" to be a real answer? */
function headerComplete(b) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return false;
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return false;
    const marker = b[i + 1];
    if (marker === 0xff) { i++; continue; }
    if (marker === 0xda || marker === 0xd9) return true;
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2) return false;
    i = i + 2 + len;
  }
  return false;
}

function parseTiff(t) {
  if (!t || t.length < 8) return null;
  const order = t.subarray(0, 2).toString("latin1");
  if (order !== "II" && order !== "MM") return null;
  const le = order === "II";
  const u16 = (a) => (a + 2 > t.length ? null : le ? t.readUInt16LE(a) : t.readUInt16BE(a));
  const u32 = (a) => (a + 4 > t.length ? null : le ? t.readUInt32LE(a) : t.readUInt32BE(a));
  const ascii = (at, n) => {
    if (n <= 0 || n > 64) return null;
    const start = n <= 4 ? at : u32(at);
    if (start === null || start < 0 || start + n > t.length) return null;
    const raw = t.subarray(start, start + n).toString("latin1");
    const z = raw.indexOf("\0");
    return (z === -1 ? raw : raw.slice(0, z)).trim();
  };
  const ifd = (at) => {
    const n = u16(at);
    if (!n || n > 512 || at + 2 + n * 12 > t.length) return [];
    return Array.from({ length: n }, (_, i) => {
      const base = at + 2 + i * 12;
      return { tag: u16(base), type: u16(base + 2), count: u32(base + 4), valueAt: base + 8 };
    });
  };
  if (u16(2) !== 42) return null;
  const at0 = u32(4);
  if (at0 === null || at0 < 8) return null;
  const ifd0 = ifd(at0);
  const ptr = ifd0.find((e) => e.tag === 0x8769);
  const subAt = ptr ? u32(ptr.valueAt) : null;
  const sub = subAt !== null && subAt >= 8 ? ifd(subAt) : [];
  const get = (list, tag) => {
    const e = list.find((x) => x.tag === tag && x.type === 2);
    return e ? ascii(e.valueAt, e.count) : null;
  };
  const offset = get(sub, 0x9011);
  for (const v of [get(sub, 0x9003), get(sub, 0x9004), get(ifd0, 0x0132)]) {
    if (!v) continue;
    const m = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(v);
    if (!m) continue;
    const [, y, mo, d, h, mi, s] = m;
    if (Number(y) < 1990 || Number(y) > 2100) continue;
    const zone = offset && /^[+-]\d{2}:\d{2}$/.test(offset) ? offset : "Z";
    const date = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}${zone}`);
    if (!Number.isNaN(date.getTime())) return date;
  }
  return null;
}

/** { capturedAt, status } where status is found | none | indeterminate. */
function verdict(buf) {
  const app1 = findExifApp1(buf);
  if (app1) {
    const d = parseTiff(app1);
    return { capturedAt: d, status: d ? "found" : "none" };
  }
  return { capturedAt: null, status: headerComplete(buf) ? "none" : "indeterminate" };
}

/* ---- run ---------------------------------------------------------------- */

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
const s3 = new S3Client({
  region: process.env.AWS_REGION,
  ...(process.env.S3_ENDPOINT
    ? { endpoint: process.env.S3_ENDPOINT, forcePathStyle: true }
    : {}),
});
const BUCKET = process.env.AWS_S3_BUCKET;

async function head(key, bytes) {
  const res = await s3.send(
    new GetObjectCommand({ Bucket: BUCKET, Key: key, Range: `bytes=0-${bytes - 1}` }),
  );
  return Buffer.from(await res.Body.transformToByteArray());
}

const { rows } = await pool.query(
  `SELECT id, storage_key, original_filename
     FROM photos
    WHERE exif_scanned_at IS NULL
      AND deleted_at IS NULL
      AND storage_key !~* '\\.(mp4|m4v|mov|webm)$'
    ORDER BY uploaded_at DESC`,
);
const work = rows.slice(0, LIMIT === Infinity ? rows.length : LIMIT);
console.log(`${rows.length} unscanned photos; processing ${work.length}${DRY ? " (dry run)" : ""}\n`);

const stat = { found: 0, none: 0, widened: 0, failed: 0, bytes: 0 };
let cursor = 0;

async function worker() {
  while (cursor < work.length) {
    const p = work[cursor++];
    try {
      let buf = await head(p.storage_key, HEAD_BYTES);
      stat.bytes += buf.length;
      let v = verdict(buf);

      // Only pay for more bytes when the prefix genuinely could not answer.
      if (v.status === "indeterminate") {
        buf = await head(p.storage_key, WIDE_BYTES);
        stat.bytes += buf.length;
        v = verdict(buf);
        stat.widened++;
      }

      if (!DRY) {
        await pool.query(
          `UPDATE photos
              SET captured_at = COALESCE($2, captured_at),
                  exif_scanned_at = now()
            WHERE id = $1`,
          [p.id, v.capturedAt],
        );
      }
      if (v.capturedAt) stat.found++;
      else stat.none++;

      const n = stat.found + stat.none;
      if (n % 50 === 0) console.log(`  ${n}/${work.length} …`);
    } catch (err) {
      stat.failed++;
      // Left unstamped on purpose: a transient B2 error should be retried by
      // the next run, not written off as "this file has no EXIF".
      console.error(`  ${p.original_filename}: ${String(err).slice(0, 90)}`);
    }
  }
}

await Promise.all(Array.from({ length: CONCURRENCY }, worker));

console.log(
  `\ncapture time found : ${stat.found}` +
    `\nno EXIF            : ${stat.none}` +
    `\nneeded wider read  : ${stat.widened}` +
    `\nfailed (will retry): ${stat.failed}` +
    `\ndownloaded         : ${(stat.bytes / 1048576).toFixed(1)} MB`,
);
await pool.end();
