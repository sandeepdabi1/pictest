/**
 * One-time migration: copy everything under ./.storage to S3 with identical keys,
 * so photos uploaded before STORAGE_DRIVER=s3 keep loading. Additive — it never
 * deletes the local files. Safe to re-run (objects are simply overwritten).
 *
 *   node --env-file=.env.local scripts/migrate-local-to-s3.mjs
 */
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { promises as fs } from "fs";
import path from "path";

const Bucket = process.env.AWS_S3_BUCKET;
const ROOT = path.resolve(process.cwd(), process.env.STORAGE_LOCAL_DIR ?? "./.storage");
const s3 = new S3Client({ region: process.env.AWS_REGION });

const MIME = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" };
const ctype = (k) => MIME[k.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";

async function walk(dir) {
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else out.push(p);
  }
  return out;
}

const files = await walk(ROOT);
console.log(`Uploading ${files.length} file(s) from ${ROOT} to s3://${Bucket} …`);

let done = 0, failed = 0;
const CONCURRENCY = 8;
let cursor = 0;
async function worker() {
  while (cursor < files.length) {
    const file = files[cursor++];
    const key = path.relative(ROOT, file).split(path.sep).join("/");
    try {
      await s3.send(new PutObjectCommand({ Bucket, Key: key, Body: await fs.readFile(file), ContentType: ctype(key) }));
    } catch (e) {
      failed++;
      console.error(`  ✗ ${key}: ${e.name}`);
    }
    if (++done % 25 === 0 || done === files.length) console.log(`  ${done}/${files.length}`);
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, worker));
console.log(`\nDone — ${done - failed} uploaded, ${failed} failed.`);
