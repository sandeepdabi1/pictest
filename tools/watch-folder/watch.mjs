#!/usr/bin/env node
/**
 * Desktop watch folder — photos appear in the gallery as they are shot.
 *
 * Tether the camera (or point Lightroom's auto-import here), run this against
 * the capture folder, and every new frame is uploaded within seconds. Guests at
 * the reception can find themselves before the cake is cut, which is the whole
 * reason this is worth building: it turns the gallery from something delivered
 * days later into something happening now.
 *
 * Deliberately dependency-free — plain Node, no npm install. A photographer at
 * a venue on a hotel wifi should be able to run one file, and anything that
 * needs a package tree is something that can fail at the worst moment.
 *
 * Usage:
 *   node watch.mjs --dir ~/Capture --event <eventId> --token wsp_… \
 *                  [--url https://www.wesharephotos.com] [--once]
 *
 * Config can also come from env: WSP_DIR, WSP_EVENT, WSP_TOKEN, WSP_URL.
 */
import { readdir, stat, readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import os from "node:os";

/* ---- configuration ------------------------------------------------------- */

const args = new Map();
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith("--")) {
    const key = a.slice(2);
    const next = process.argv[i + 1];
    if (next && !next.startsWith("--")) {
      args.set(key, next);
      i++;
    } else {
      args.set(key, "true");
    }
  }
}

const DIR = args.get("dir") ?? process.env.WSP_DIR;
const EVENT = args.get("event") ?? process.env.WSP_EVENT;
const TOKEN = args.get("token") ?? process.env.WSP_TOKEN;
const BASE = (args.get("url") ?? process.env.WSP_URL ?? "https://www.wesharephotos.com").replace(
  /\/+$/,
  "",
);
const ONCE = args.has("once");
const FOLDER_ID = args.get("folder") ?? process.env.WSP_FOLDER ?? null;

if (!DIR || !EVENT || !TOKEN) {
  console.error(`
wesharephotos watch folder

  --dir    <path>      folder to watch          (or WSP_DIR)
  --event  <uuid>      event to upload into     (or WSP_EVENT)
  --token  <wsp_…>     API token                (or WSP_TOKEN)
  --url    <origin>    site origin              (default ${BASE})
  --folder <uuid>      gallery folder to file into
  --once               scan once and exit, instead of watching

Create a token at ${BASE}/settings/tokens
`);
  process.exit(1);
}

/** Extensions worth uploading. RAW is skipped — the gallery serves JPEGs. */
const EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".heic", ".mp4", ".mov", ".m4v"]);

/** How often to re-scan. Cameras write in bursts; this is comfortably faster than a photographer notices. */
const SCAN_MS = 4000;

/**
 * A file must stop growing before it is uploaded.
 *
 * Tethered capture writes a 30MB raw JPEG over a second or more, and a folder
 * scan will happily catch it at 4MB. Uploading that gives a truncated image
 * that decodes far enough to make a thumbnail and fails on full view — the
 * worst kind of failure, because it looks like it worked.
 */
const SETTLE_MS = 2500;

/** Concurrent uploads. Venue wifi is the constraint, not our server. */
const CONCURRENCY = 2;

/* ---- state that survives a restart --------------------------------------- */

// Keyed by absolute path → { size, mtime, hash }. Kept so restarting the
// watcher mid-reception does not re-hash and re-offer two thousand files.
const stateDir = path.join(os.homedir(), ".wesharephotos");
const stateFile = path.join(stateDir, `watch-${EVENT}.json`);

let sent = new Map();
try {
  const raw = JSON.parse(await readFile(stateFile, "utf8"));
  sent = new Map(Object.entries(raw));
} catch {
  /* first run */
}

let dirty = false;
async function persist() {
  if (!dirty) return;
  dirty = false;
  try {
    await mkdir(stateDir, { recursive: true });
    await writeFile(stateFile, JSON.stringify(Object.fromEntries(sent)), "utf8");
  } catch (err) {
    // Not fatal: the server rejects duplicates by content hash anyway, so a
    // lost cache costs re-uploading, not double photos.
    console.warn(`  (couldn't save state: ${err.message})`);
  }
}

/* ---- scanning ------------------------------------------------------------ */

async function* walk(dir, depth = 0) {
  if (depth > 4) return;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return; // permission, or the folder vanished mid-scan
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name.startsWith(".")) continue;
      yield* walk(full, depth + 1);
    } else if (EXTS.has(path.extname(e.name).toLowerCase())) {
      yield full;
    }
  }
}

/** Files that are new, complete, and not already sent. */
async function candidates() {
  const out = [];
  const now = Date.now();
  for await (const file of walk(DIR)) {
    let s;
    try {
      s = await stat(file);
    } catch {
      continue;
    }
    if (s.size === 0) continue;
    // Still being written — leave it for the next pass.
    if (now - s.mtimeMs < SETTLE_MS) continue;

    const seen = sent.get(file);
    // Same path, same size, same mtime: nothing has changed since we sent it.
    if (seen && seen.size === s.size && seen.mtime === s.mtimeMs) continue;

    out.push({ file, size: s.size, mtime: s.mtimeMs });
  }
  return out;
}

/* ---- uploading ----------------------------------------------------------- */

async function upload({ file, size, mtime }) {
  const bytes = await readFile(file);
  const hash = createHash("sha256").update(bytes).digest("hex");

  const form = new FormData();
  form.append("eventId", EVENT);
  form.append("file", new Blob([bytes]), path.basename(file));
  // Field names match /api/upload's batch form: "file" is accepted alongside
  // "files", and paths/hashes are parallel arrays.
  form.append("paths", path.relative(DIR, file));
  form.append("hashes", hash);
  if (FOLDER_ID) form.append("folderId", FOLDER_ID);

  const res = await fetch(`${BASE}/api/upload`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}` },
    body: form,
  });

  if (res.status === 401) throw new Error("token rejected — create a new one and restart");
  if (res.status === 429) {
    const j = await res.json().catch(() => ({}));
    throw new Error(j.error ?? "daily limit reached");
  }
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error(j.error ?? `HTTP ${res.status}`);
  }

  const j = await res.json();
  // Recorded even for duplicates: the server already holds it, so re-offering
  // it every four seconds for the rest of the evening is pure waste.
  sent.set(file, { size, mtime, hash });
  dirty = true;
  // /api/upload answers for a batch — { uploaded, duplicates } — and we send
  // one file at a time, so "nothing uploaded" here means the server already
  // had this frame.
  return j.uploaded > 0 ? "uploaded" : "duplicate";
}

async function pass() {
  const files = await candidates();
  if (files.length === 0) return { uploaded: 0, duplicate: 0, failed: 0 };

  const tally = { uploaded: 0, duplicate: 0, failed: 0 };
  let cursor = 0;
  const worker = async () => {
    while (cursor < files.length) {
      const item = files[cursor++];
      const name = path.basename(item.file);
      try {
        const result = await upload(item);
        tally[result]++;
        if (result === "uploaded") console.log(`  ↑ ${name}`);
      } catch (err) {
        tally.failed++;
        console.error(`  ✗ ${name} — ${err.message}`);
        // A rejected token or an exhausted quota will fail identically for
        // every remaining file; stop rather than printing it two thousand times.
        if (/token rejected|daily limit/.test(err.message)) {
          cursor = files.length;
          return;
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, files.length) }, worker));
  await persist();
  return tally;
}

/* ---- main ---------------------------------------------------------------- */

console.log(`watching ${DIR}`);
console.log(`  → ${BASE}, event ${EVENT}`);
console.log(`  ${sent.size} file(s) already sent\n`);

if (ONCE) {
  const t = await pass();
  console.log(`\n${t.uploaded} uploaded · ${t.duplicate} already there · ${t.failed} failed`);
  process.exit(t.failed > 0 ? 1 : 0);
}

let stopping = false;
process.on("SIGINT", async () => {
  if (stopping) process.exit(1); // second ctrl-c: go now
  stopping = true;
  console.log("\nfinishing current uploads…");
  await persist();
  process.exit(0);
});

for (;;) {
  if (stopping) break;
  try {
    const t = await pass();
    if (t.uploaded || t.failed) {
      console.log(`  [${new Date().toLocaleTimeString()}] ${t.uploaded} up, ${t.failed} failed`);
    }
  } catch (err) {
    // Venue wifi drops. Keep going — the next pass picks up whatever is there.
    console.error(`  scan failed: ${err.message}`);
  }
  await new Promise((r) => setTimeout(r, SCAN_MS));
}
