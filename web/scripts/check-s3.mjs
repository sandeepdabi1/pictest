/**
 * S3 connectivity check. Run after filling the AWS_* values in web/.env.local:
 *
 *   npm run check-s3
 *
 * It does a real put -> get -> delete of a tiny test object so you know your
 * bucket, region, and credentials all work before switching STORAGE_DRIVER=s3.
 */
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";

const {
  AWS_REGION = "ap-south-1",
  AWS_S3_BUCKET,
  AWS_ACCESS_KEY_ID,
  AWS_SECRET_ACCESS_KEY,
  S3_ENDPOINT = "", // set for S3-compatible providers (Backblaze B2, MinIO…)
} = process.env;

const fail = (msg) => {
  console.error(`\n❌ ${msg}\n`);
  process.exit(1);
};

if (!AWS_S3_BUCKET) fail("AWS_S3_BUCKET is empty in web/.env.local");
if (!AWS_ACCESS_KEY_ID) fail("AWS_ACCESS_KEY_ID is empty in web/.env.local");
if (!AWS_SECRET_ACCESS_KEY) fail("AWS_SECRET_ACCESS_KEY is empty in web/.env.local");

console.log(
  `Testing bucket "${AWS_S3_BUCKET}" in ${AWS_REGION}${S3_ENDPOINT ? ` via ${S3_ENDPOINT}` : ""}…`,
);
const s3 = new S3Client({
  region: AWS_REGION,
  ...(S3_ENDPOINT ? { endpoint: S3_ENDPOINT, forcePathStyle: true } : {}),
});
const key = `healthcheck/${Date.now()}.txt`;
const body = "pictest s3 ok";

try {
  await s3.send(
    new PutObjectCommand({ Bucket: AWS_S3_BUCKET, Key: key, Body: body, ContentType: "text/plain" }),
  );
  console.log("✅ upload (PutObject) ok");

  const got = await s3.send(new GetObjectCommand({ Bucket: AWS_S3_BUCKET, Key: key }));
  if ((await got.Body.transformToString()) !== body) fail("download returned unexpected content");
  console.log("✅ download (GetObject) ok");

  await s3.send(new DeleteObjectCommand({ Bucket: AWS_S3_BUCKET, Key: key }));
  console.log("✅ delete (DeleteObject) ok");

  console.log(
    `\n🎉 S3 works. Now set STORAGE_DRIVER=s3 in web/.env.local and restart the dev server.\n`,
  );
} catch (err) {
  const hints = {
    InvalidAccessKeyId: "Your AWS_ACCESS_KEY_ID is wrong.",
    SignatureDoesNotMatch: "Your AWS_SECRET_ACCESS_KEY is wrong.",
    NoSuchBucket: "That bucket name doesn't exist (check spelling / region).",
    AccessDenied: "The IAM user lacks S3 permissions on this bucket.",
    PermanentRedirect: "Bucket is in a different region than AWS_REGION.",
    AuthorizationHeaderMalformed: "Bucket is in a different region than AWS_REGION.",
  };
  fail(`${err.name}: ${err.message}${hints[err.name] ? `\n   → ${hints[err.name]}` : ""}`);
}
