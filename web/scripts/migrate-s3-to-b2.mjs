/**
 * One-time copy of every object from the AWS S3 bucket to a Backblaze B2
 * bucket (S3-compatible API). Safe to re-run: objects already present on B2
 * with the same size are skipped, so an interrupted run just resumes.
 * NOTHING is ever deleted from the source bucket.
 *
 * Usage: add B2_ENDPOINT, B2_REGION, B2_BUCKET, B2_KEY_ID, B2_APP_KEY to
 * web/.env.local (AWS_* source values are already there), then from web/:
 *
 *   npm run migrate-b2 -- --dry-run   # preview what would be copied
 *   npm run migrate-b2                # actually copy
 */
import {
  S3Client,
  ListObjectsV2Command,
  GetObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";

const {
  AWS_REGION = "ap-south-1",
  AWS_S3_BUCKET,
  AWS_ACCESS_KEY_ID,
  AWS_SECRET_ACCESS_KEY,
  B2_ENDPOINT,
  B2_REGION,
  B2_BUCKET,
  B2_KEY_ID,
  B2_APP_KEY,
} = process.env;

const DRY_RUN = process.argv.includes("--dry-run");
const CONCURRENCY = 6;

const fail = (msg) => {
  console.error(`\n❌ ${msg}\n`);
  process.exit(1);
};

for (const [name, val] of Object.entries({
  AWS_S3_BUCKET,
  AWS_ACCESS_KEY_ID,
  AWS_SECRET_ACCESS_KEY,
  B2_ENDPOINT,
  B2_REGION,
  B2_BUCKET,
  B2_KEY_ID,
  B2_APP_KEY,
})) {
  if (!val) fail(`${name} is not set`);
}

// SRC_ENDPOINT is only for testing against a fake S3 (MinIO); leave it unset
// so the source is real AWS. (Not S3_ENDPOINT — after the app is switched to
// B2 that var points at B2, and the source here must stay AWS.)
const SRC_ENDPOINT = process.env.SRC_ENDPOINT ?? "";
const src = new S3Client({
  region: AWS_REGION,
  ...(SRC_ENDPOINT ? { endpoint: SRC_ENDPOINT, forcePathStyle: true } : {}),
  credentials: { accessKeyId: AWS_ACCESS_KEY_ID, secretAccessKey: AWS_SECRET_ACCESS_KEY },
});
const dst = new S3Client({
  region: B2_REGION,
  endpoint: B2_ENDPOINT,
  forcePathStyle: true,
  credentials: { accessKeyId: B2_KEY_ID, secretAccessKey: B2_APP_KEY },
});

/** List every object in a bucket as Map<key, size>. */
async function listAll(client, bucket) {
  const out = new Map();
  let token;
  do {
    const page = await client.send(
      new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: token }),
    );
    for (const obj of page.Contents ?? []) out.set(obj.Key, obj.Size);
    token = page.NextContinuationToken;
  } while (token);
  return out;
}

console.log(`Listing source s3://${AWS_S3_BUCKET} (${AWS_REGION})…`);
const sourceObjects = await listAll(src, AWS_S3_BUCKET);
console.log(`Listing destination b2://${B2_BUCKET} (${B2_ENDPOINT})…`);
const destObjects = await listAll(dst, B2_BUCKET);

const toCopy = [...sourceObjects].filter(
  ([key, size]) => destObjects.get(key) !== size,
);
const totalBytes = toCopy.reduce((n, [, size]) => n + size, 0);
console.log(
  `${sourceObjects.size} objects on S3, ${destObjects.size} on B2 → ` +
    `${toCopy.length} to copy (${(totalBytes / 1024 / 1024).toFixed(1)} MB)`,
);
if (DRY_RUN) {
  for (const [key, size] of toCopy.slice(0, 20)) {
    console.log(`  would copy: ${key} (${(size / 1024).toFixed(0)} KB)`);
  }
  if (toCopy.length > 20) console.log(`  … and ${toCopy.length - 20} more`);
  process.exit(0);
}

let done = 0;
let failed = 0;

async function copyOne(key) {
  const got = await src.send(
    new GetObjectCommand({ Bucket: AWS_S3_BUCKET, Key: key }),
  );
  const body = Buffer.from(await got.Body.transformToByteArray());
  await dst.send(
    new PutObjectCommand({
      Bucket: B2_BUCKET,
      Key: key,
      Body: body,
      ContentType: got.ContentType ?? "application/octet-stream",
    }),
  );
}

const queue = toCopy.map(([key]) => key);
await Promise.all(
  Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
    for (let key = queue.shift(); key !== undefined; key = queue.shift()) {
      try {
        await copyOne(key);
        done++;
        if (done % 25 === 0 || done + failed === toCopy.length) {
          console.log(`  copied ${done}/${toCopy.length}…`);
        }
      } catch (err) {
        failed++;
        console.error(`  ⚠️  ${key}: ${err.name}: ${err.message}`);
      }
    }
  }),
);

if (failed > 0) {
  fail(`${failed} objects failed — re-run the script; it will retry only those.`);
}
console.log(
  `\n🎉 Done: ${done} copied, ${sourceObjects.size - toCopy.length} already up to date.` +
    `\nNothing was deleted from S3. Verify the app on B2 before removing the old bucket.\n`,
);
