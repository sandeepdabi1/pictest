/**
 * Storage abstraction. Local-disk driver for dev; S3 driver is stubbed with the
 * exact presigned-URL flow from the architecture so it can be swapped in.
 *
 * key format: "<eventId>/<uuid>-<filename>"
 */
import { promises as fs } from "fs";
import path from "path";
import crypto from "crypto";

const DRIVER = process.env.STORAGE_DRIVER ?? "local";
const LOCAL_DIR = path.resolve(
  process.cwd(),
  process.env.STORAGE_LOCAL_DIR ?? "./.storage",
);

export function makeKey(eventId: string, filename: string): string {
  const safe = filename.replace(/[^\w.\-]/g, "_");
  return `${eventId}/${crypto.randomUUID()}-${safe}`;
}

/** Derive the web-copy key for an original key (always a .jpg under web/). */
export function webKeyFor(originalKey: string): string {
  return `web/${originalKey.replace(/\.[^./]+$/, "")}.jpg`;
}

export async function putObject(key: string, data: Buffer): Promise<void> {
  if (DRIVER === "s3") {
    throw new Error("S3 driver not configured — see putObjectS3 below");
  }
  const dest = path.join(LOCAL_DIR, key);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.writeFile(dest, data);
}

export async function getObject(key: string): Promise<Buffer> {
  if (DRIVER === "s3") {
    throw new Error("S3 driver not configured");
  }
  return fs.readFile(path.join(LOCAL_DIR, key));
}

/** Public URL the browser uses to fetch a stored object. */
export function publicUrl(key: string): string {
  // Local: proxied through our own route handler (keeps high-res gated server-side).
  return `/api/file/${key}`;
}

/* ---------------------------------------------------------------------------
 * S3 path (production). Documented so the swap is mechanical:
 *
 *   import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
 *   import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
 *
 *   // 1. Client requests a presigned PUT, uploads directly to S3 (bypasses our server).
 *   export async function presignUpload(key: string) {
 *     return getSignedUrl(s3, new PutObjectCommand({ Bucket, Key: key }), { expiresIn: 900 });
 *   }
 *   // 2. An S3 ObjectCreated event triggers a Lambda that: saves the pristine original,
 *   //    then writes a compressed+watermarked copy (Sharp) to the public/CDN bucket.
 * ------------------------------------------------------------------------- */
