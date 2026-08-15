/**
 * Storage abstraction with two drivers, selected by STORAGE_DRIVER:
 *   - "local" (default): writes under ./.storage — zero-setup dev.
 *   - "s3": Amazon S3 or any S3-compatible service (Backblaze B2, MinIO…) —
 *     set AWS_REGION, AWS_S3_BUCKET, and credentials
 *     (AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY) in .env.
 *     For non-AWS providers also set S3_ENDPOINT, e.g.
 *     https://s3.eu-central-003.backblazeb2.com (B2 keyID/appKey go in the
 *     same AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY vars).
 *
 * key format: "<eventId>/<uuid>-<filename>" (web copies live under "web/").
 * The same keys work for both drivers, so switching is just an env change.
 */
import { promises as fs } from "fs";
import path from "path";
import crypto from "crypto";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  ListPartsCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const DRIVER = process.env.STORAGE_DRIVER ?? "local";
const LOCAL_DIR = path.resolve(
  process.cwd(),
  process.env.STORAGE_LOCAL_DIR ?? "./.storage",
);

const S3_BUCKET = process.env.AWS_S3_BUCKET ?? "";
const S3_REGION = process.env.AWS_REGION ?? "ap-south-1";
// Optional: S3-compatible endpoint (Backblaze B2, MinIO…). Empty → real AWS.
const S3_ENDPOINT = process.env.S3_ENDPOINT ?? "";

/**
 * Resolve a storage key to an absolute path under LOCAL_DIR, rejecting any key
 * that escapes the folder. Without this, a key like "x/../../../.env" would let
 * a crafted /api/file request read arbitrary files off the server (path
 * traversal). path.join alone does NOT stop "../" — path.resolve + this prefix
 * check does.
 */
function localPath(key: string): string {
  const dest = path.resolve(LOCAL_DIR, key);
  if (dest !== LOCAL_DIR && !dest.startsWith(LOCAL_DIR + path.sep)) {
    throw new Error("invalid storage key");
  }
  return dest;
}

// Lazy singleton: only constructed (and only validates config) when S3 is used.
// Credentials come from the standard AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY
// env vars via the SDK's default provider chain.
let _s3: S3Client | null = null;
function s3(): S3Client {
  if (!_s3) {
    if (!S3_BUCKET) {
      throw new Error("STORAGE_DRIVER=s3 but AWS_S3_BUCKET is not set");
    }
    // forcePathStyle: bucket in the URL path, not the hostname — required by
    // most S3-compatible providers and avoids per-bucket DNS quirks.
    _s3 = new S3Client({
      region: S3_REGION,
      ...(S3_ENDPOINT ? { endpoint: S3_ENDPOINT, forcePathStyle: true } : {}),
    });
  }
  return _s3;
}

const MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
};
function contentType(key: string): string {
  return MIME[key.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";
}

// Canonical definition lives in lib/media.ts (client-safe); re-exported here so
// server code that already talks to storage gets it from one place.
export { isVideoFile } from "@/lib/media";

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
    await s3().send(
      new PutObjectCommand({
        Bucket: S3_BUCKET,
        Key: key,
        Body: data,
        ContentType: contentType(key),
      }),
    );
    return;
  }
  const dest = localPath(key);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.writeFile(dest, data);
}

export async function getObject(key: string): Promise<Buffer> {
  if (DRIVER === "s3") {
    const res = await s3().send(
      new GetObjectCommand({ Bucket: S3_BUCKET, Key: key }),
    );
    // SDK v3 stream → bytes (Node runtime).
    const bytes = await res.Body!.transformToByteArray();
    return Buffer.from(bytes);
  }
  return fs.readFile(localPath(key));
}

/**
 * The first `bytes` of an object.
 *
 * For the EXIF backfill: capture time lives in the APP1 segment near the front
 * of a JPEG, so re-reading 700 whole originals out of B2 to find it would move
 * gigabytes to extract a few hundred timestamps. B2's S3-compatible API honours
 * Range, and the marker walk in lib/jpeg.ts is happy with a prefix — unlike
 * sharp, which needs the file to be complete enough to reach the scan header.
 *
 * Falls back to a full read on the local driver, where there is nothing to save.
 */
export async function getObjectRange(key: string, bytes: number): Promise<Buffer> {
  if (DRIVER === "s3") {
    const res = await s3().send(
      new GetObjectCommand({
        Bucket: S3_BUCKET,
        Key: key,
        Range: `bytes=0-${Math.max(0, bytes - 1)}`,
      }),
    );
    return Buffer.from(await res.Body!.transformToByteArray());
  }
  const buf = await fs.readFile(localPath(key));
  return buf.subarray(0, bytes);
}

/** Public URL the browser uses to fetch a stored object. */
export function publicUrl(key: string): string {
  // Proxied through our own route handler for both drivers — keeps high-res
  // originals gated server-side and avoids making the bucket public.
  return `/api/file/${key}`;
}

/** Which driver is active — lets routes decide if direct-to-S3 upload is available. */
export function storageDriver(): string {
  return DRIVER;
}

/**
 * Does the object exist? Used to confirm a direct browser upload actually landed.
 *
 * Throws — rather than returning false — when the bucket refuses to answer.
 * The distinction is not academic. This function gates registration in
 * /api/upload/complete: false means "the upload didn't land, drop it". When a
 * bare `catch { return false }` swallowed a 403, every successfully uploaded
 * file in the batch was silently discarded, and the photographer was told
 * "10 uploaded" while the gallery stayed empty and the bytes sat in the bucket
 * paid-for and unreachable. That is exactly what happened when the Backblaze
 * daily download cap was hit: HeadObject started returning 403, and an entire
 * day's uploads were thrown away by a function that could not tell "missing"
 * from "not allowed to look".
 *
 * 404 / NotFound / NoSuchKey are the only answers that mean the object is not
 * there. Anything else — 403 from a cap or a bad key, 500, a timeout — is us
 * failing to determine the truth, and the caller must treat it as such.
 */
export async function objectExists(key: string): Promise<boolean> {
  if (DRIVER === "s3") {
    try {
      await s3().send(new HeadObjectCommand({ Bucket: S3_BUCKET, Key: key }));
      return true;
    } catch (err) {
      const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
      const status = e.$metadata?.httpStatusCode;
      if (status === 404 || e.name === "NotFound" || e.name === "NoSuchKey") {
        return false;
      }
      throw new StorageUnavailable(
        status === 403
          ? "storage refused the request (HTTP 403) — check bucket credentials and the Backblaze daily caps"
          : `storage could not be reached (${e.name ?? "unknown"}${status ? ` ${status}` : ""})`,
      );
    }
  }
  try {
    await fs.access(localPath(key));
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new StorageUnavailable(`storage unreadable: ${(err as Error).message}`);
  }
}

/**
 * The bucket could not answer, as distinct from answering "no".
 *
 * Callers must not treat this as "the file is missing" — see objectExists.
 */
export class StorageUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorageUnavailable";
  }
}

/**
 * Presigned PUT for direct browser → S3 uploads (the 20–100GB path). The browser
 * PUTs the file straight to S3, bypassing our server. ContentType is intentionally
 * left unsigned so the browser's own Content-Type header can't break the signature;
 * we serve via /api/file which sets the type from the extension anyway.
 * Requires a bucket CORS rule allowing PUT from the site origin.
 */
export async function presignUpload(
  key: string,
  expiresIn = 3600,
): Promise<string> {
  return getSignedUrl(
    s3(),
    new PutObjectCommand({ Bucket: S3_BUCKET, Key: key }),
    { expiresIn },
  );
}

/**
 * Presigned GET for streaming large objects (videos) straight from the bucket.
 * /api/file 302-redirects video requests here so the bucket serves Range
 * requests natively (seek/scrub) instead of buffering the whole file through a
 * serverless function. Only meaningful on the s3 driver.
 */
export async function presignDownload(
  key: string,
  expiresIn = 3600,
): Promise<string> {
  return getSignedUrl(
    s3(),
    new GetObjectCommand({ Bucket: S3_BUCKET, Key: key }),
    { expiresIn },
  );
}

/* ---- multipart (resumable) uploads --------------------------------------- */

/**
 * Part size for resumable uploads, and the floor below which resumability isn't
 * worth its overhead.
 *
 * S3 requires every part except the last to be at least 5MB, so that is the
 * hard floor. 8MB is chosen above it because a part is the unit of work that
 * gets *redone* when a connection drops: on the ~0.9 MB/s upstream measured
 * from a real 432-photo batch, an 8MB part is about nine seconds of work to
 * lose, which is a hiccup. A 64MB part would be over a minute, which is the
 * problem we are fixing.
 */
export const PART_SIZE = 8 * 1024 * 1024;

/**
 * Below this, upload in one PUT instead.
 *
 * Multipart costs three extra round trips (create, complete, and a list on
 * resume) plus a row in upload_sessions. For a 2MB file that is more overhead
 * than the transfer, and there is nothing meaningful to resume — retrying the
 * whole thing is cheaper than negotiating about it.
 */
export const MULTIPART_THRESHOLD = 16 * 1024 * 1024;

/** S3's hard limit. At PART_SIZE that caps a single file at 80GB. */
export const MAX_PARTS = 10_000;

/** Begin a multipart upload; returns the provider's opaque upload id. */
export async function createMultipart(key: string): Promise<string> {
  const res = await s3().send(
    new CreateMultipartUploadCommand({
      Bucket: S3_BUCKET,
      Key: key,
      ContentType: contentType(key),
    }),
  );
  if (!res.UploadId) throw new Error("storage did not return an upload id");
  return res.UploadId;
}

/**
 * Presigned PUT for one part, so the bytes go browser → bucket and never
 * through us. Short-lived by design: a part is minutes of work, and a signature
 * that outlives the session is a signature that can be replayed.
 */
export async function presignPart(
  key: string,
  uploadId: string,
  partNumber: number,
  expiresIn = 3600,
): Promise<string> {
  return getSignedUrl(
    s3(),
    new UploadPartCommand({
      Bucket: S3_BUCKET,
      Key: key,
      UploadId: uploadId,
      PartNumber: partNumber,
    }),
    { expiresIn },
  );
}

/**
 * Which parts the bucket already holds — the thing that makes resume possible.
 *
 * Deliberately asked of the provider rather than tracked in our own table: the
 * browser can die between "part uploaded" and "we recorded it", and only the
 * bucket knows which side of that line the bytes fell on. A local mirror would
 * be wrong exactly when it matters.
 */
export async function listParts(
  key: string,
  uploadId: string,
): Promise<{ PartNumber: number; ETag: string; Size: number }[]> {
  const out: { PartNumber: number; ETag: string; Size: number }[] = [];
  let marker: number | undefined;
  do {
    const res = await s3().send(
      new ListPartsCommand({
        Bucket: S3_BUCKET,
        Key: key,
        UploadId: uploadId,
        PartNumberMarker: marker !== undefined ? String(marker) : undefined,
      }),
    );
    for (const p of res.Parts ?? []) {
      if (p.PartNumber && p.ETag) {
        out.push({ PartNumber: p.PartNumber, ETag: p.ETag, Size: p.Size ?? 0 });
      }
    }
    marker = res.IsTruncated ? Number(res.NextPartNumberMarker) : undefined;
  } while (marker !== undefined && Number.isFinite(marker));
  return out.sort((a, b) => a.PartNumber - b.PartNumber);
}

/** Assemble the parts into the final object. */
export async function completeMultipart(
  key: string,
  uploadId: string,
  parts: { PartNumber: number; ETag: string }[],
): Promise<void> {
  await s3().send(
    new CompleteMultipartUploadCommand({
      Bucket: S3_BUCKET,
      Key: key,
      UploadId: uploadId,
      // S3 rejects an out-of-order manifest, and the caller assembles this from
      // a map whose iteration order is not guaranteed to be part order.
      MultipartUpload: {
        Parts: [...parts].sort((a, b) => a.PartNumber - b.PartNumber),
      },
    }),
  );
}

/**
 * Discard an abandoned multipart upload.
 *
 * Worth doing eagerly: parts that are never completed or aborted are billed as
 * stored data forever and appear in no listing, so they are invisible in
 * exactly the way the 1,006 orphaned objects were.
 */
export async function abortMultipart(key: string, uploadId: string): Promise<void> {
  await s3().send(
    new AbortMultipartUploadCommand({ Bucket: S3_BUCKET, Key: key, UploadId: uploadId }),
  );
}
