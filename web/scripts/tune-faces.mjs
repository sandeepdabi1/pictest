/**
 * Measure the face-distance distribution on real data, so FACE_MATCH_MAX_DISTANCE
 * and FACE_CLUSTER_DISTANCE are chosen rather than guessed.
 *
 * There is no labelled ground truth here — nobody has told us which faces are
 * the same person. So instead of inventing an accuracy number, this reports the
 * two distributions that actually determine where the threshold belongs:
 *
 *   same-photo pairs      Two faces in ONE photo are, with very few exceptions,
 *                         different people — nobody appears twice in a frame.
 *                         This is a free, unlabelled proxy for "different
 *                         person", and its lower tail is the ceiling: any
 *                         threshold above it starts merging strangers.
 *
 *   nearest-neighbour     For each face, the distance to its closest neighbour
 *                         in a DIFFERENT photo. For a guest photographed all
 *                         evening this is the same person; the mode of this
 *                         distribution is where "same person" lives.
 *
 * A good threshold sits in the gap between them. If the two overlap heavily,
 * that is worth knowing too — it means the embeddings can't separate this
 * event's guests and no threshold will rescue it.
 *
 * Usage (from web/):
 *   node --env-file=.env.local scripts/tune-faces.mjs [--event <uuid>]
 */
import pg from "pg";

const evArg = process.argv.indexOf("--event");
const EVENT = evArg > -1 ? process.argv[evArg + 1] : null;

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
const q = async (t, p = []) => (await pool.query(t, p)).rows;

const [target] = EVENT
  ? await q(`SELECT id, name FROM events WHERE id = $1`, [EVENT])
  : await q(
      `SELECT e.id, e.name FROM events e JOIN faces f ON f.event_id = e.id
        GROUP BY e.id, e.name ORDER BY COUNT(*) DESC LIMIT 1`,
    );
if (!target) {
  console.log("No event with faces found.");
  await pool.end();
  process.exit(0);
}

const [{ n: faceCount }] = await q(`SELECT COUNT(*)::int AS n FROM faces WHERE event_id = $1`, [target.id]);
console.log(`event "${target.name}" — ${faceCount} faces\n`);
if (faceCount < 20) {
  console.log("Too few faces to say anything useful. Come back with a real event.");
  await pool.end();
  process.exit(0);
}

const pct = (rows, key) => {
  const v = rows.map((r) => Number(r[key])).sort((a, b) => a - b);
  const at = (p) => v[Math.min(v.length - 1, Math.floor((p / 100) * v.length))];
  return { p1: at(1), p5: at(5), p25: at(25), p50: at(50), p75: at(75), p95: at(95), n: v.length };
};
const fmt = (d) =>
  `n=${String(d.n).padStart(5)}  p1 ${d.p1.toFixed(3)}  p5 ${d.p5.toFixed(3)}  ` +
  `median ${d.p50.toFixed(3)}  p95 ${d.p95.toFixed(3)}`;

/* Different people: two faces sharing a photo. */
const diff = await q(
  `SELECT (a.embedding <=> b.embedding) AS d
     FROM faces a JOIN faces b ON a.photo_id = b.photo_id AND a.id < b.id
    WHERE a.event_id = $1`,
  [target.id],
);

/* Likely same person: closest face in another photo. */
const same = await q(
  `SELECT MIN(a.embedding <=> b.embedding) AS d
     FROM faces a JOIN faces b
       ON b.event_id = a.event_id AND b.photo_id <> a.photo_id
    WHERE a.event_id = $1
    GROUP BY a.id`,
  [target.id],
);

console.log("DIFFERENT people (two faces in the same photo)");
console.log("  " + (diff.length ? fmt(pct(diff, "d")) : "no multi-face photos — cannot calibrate"));
console.log("\nLIKELY SAME person (nearest face in another photo)");
console.log("  " + fmt(pct(same, "d")));

if (diff.length) {
  const dp = pct(diff, "d");
  const sp = pct(same, "d");
  console.log("\nthe gap");
  console.log(`  same-person p95      ${sp.p95.toFixed(3)}`);
  console.log(`  different-person p1  ${dp.p1.toFixed(3)}`);
  const gap = dp.p1 - sp.p75;
  console.log(
    gap > 0.05
      ? `  clean separation — anything between ${sp.p75.toFixed(2)} and ${dp.p1.toFixed(2)} is defensible`
      : `  OVERLAPPING — the embeddings do not cleanly separate this event's guests`,
  );
}

/* What each candidate threshold would actually do. */
console.log("\nthreshold sweep (matches returned for an average face)");
for (const t of [0.35, 0.42, 0.5, 0.55, 0.6, 0.7]) {
  const [{ avg, merged }] = await q(
    `SELECT ROUND(AVG(c)::numeric, 1) AS avg,
            (SELECT COUNT(*)::int FROM faces a JOIN faces b
               ON a.photo_id = b.photo_id AND a.id < b.id
              WHERE a.event_id = $1 AND (a.embedding <=> b.embedding) <= $2) AS merged
       FROM (SELECT COUNT(*) AS c FROM faces a JOIN faces b
               ON b.event_id = a.event_id AND (a.embedding <=> b.embedding) <= $2
              WHERE a.event_id = $1 GROUP BY a.id) x`,
    [target.id, t],
  );
  const flag = t === Number(process.env.FACE_MATCH_MAX_DISTANCE ?? 0.55) ? "  <- current search" : "";
  console.log(
    `  ${t.toFixed(2)}  ${String(avg).padStart(6)} faces matched  ` +
      `${String(merged).padStart(4)} same-photo pairs merged (should stay near 0)${flag}`,
  );
}

console.log(
  "\nRead it this way: the last column is strangers being called the same person.\n" +
    "Pick the largest threshold that keeps it at or near zero.",
);
await pool.end();
