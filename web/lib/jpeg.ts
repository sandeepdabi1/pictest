/**
 * JPEG segment surgery: find the EXIF block, and put it back after a re-encode.
 *
 * Client-safe on purpose — no Node imports — because the problem it solves is a
 * browser one. compressImage() draws to a canvas and calls toBlob(), and a
 * canvas knows nothing about metadata, so the JPEG that comes out has no EXIF
 * at all. Every photo uploaded on the default path therefore reached the server
 * stripped, and lib/process.ts found no capture time to record: the whole
 * CAPTURED_AT_* sort silently degraded to upload order.
 *
 * The fix is to lift the APP1/Exif segment off the original file and splice it
 * back into the re-encoded one. The pixels are the browser's business; the
 * label on the back is ours to carry across.
 *
 * The same reader is used server-side (lib/exif.ts) to parse EXIF out of a
 * partial download, which sharp cannot do — libvips needs the JPEG to be
 * complete enough to reach the start-of-scan marker, long past where the
 * metadata actually sits.
 */

const SOI = 0xd8; // start of image
const SOS = 0xda; // start of scan — pixel data begins, no metadata beyond here
const EOI = 0xd9;
const APP1 = 0xe1;

/** "Exif\0\0" — the introducer that distinguishes EXIF from XMP inside APP1. */
const EXIF_ID = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00];

function isExifApp1(bytes: Uint8Array, payloadStart: number): boolean {
  if (payloadStart + EXIF_ID.length > bytes.length) return false;
  return EXIF_ID.every((b, i) => bytes[payloadStart + i] === b);
}

/**
 * The complete APP1/Exif segment (marker, length and payload), or null.
 *
 * Walks the marker chain rather than scanning for a byte pattern: `FF E1` can
 * occur inside compressed pixel data by chance, and a naive search would find
 * garbage. Stops at SOS because nothing after it is metadata.
 *
 * A truncated buffer is fine — that is the point. A segment whose declared
 * length runs past the end of what we have is reported as absent rather than
 * returned half-read.
 */
export function findExifApp1(bytes: Uint8Array): Uint8Array | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== SOI) return null;

  let i = 2;
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff) return null; // out of sync — not a marker boundary
    const marker = bytes[i + 1];

    // Padding: runs of 0xFF are legal between segments.
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (marker === SOS || marker === EOI) return null; // metadata region is over

    // Every remaining marker of interest carries a 2-byte big-endian length
    // that includes the length bytes themselves.
    const length = (bytes[i + 2] << 8) | bytes[i + 3];
    if (length < 2) return null;

    const segmentEnd = i + 2 + length;
    if (marker === APP1 && isExifApp1(bytes, i + 4)) {
      // Declared longer than the bytes we hold: the caller downloaded too small
      // a prefix. Say "not found" rather than hand back a truncated block that
      // would parse into nonsense.
      if (segmentEnd > bytes.length) return null;
      return bytes.subarray(i, segmentEnd);
    }
    i = segmentEnd;
  }
  return null;
}

/**
 * The TIFF payload inside an APP1 segment — what the EXIF parser wants.
 * Strips the 2-byte marker, the 2-byte length, and the "Exif\0\0" introducer.
 */
export function tiffFromApp1(app1: Uint8Array): Uint8Array | null {
  const start = 4 + EXIF_ID.length;
  return app1.length > start ? app1.subarray(start) : null;
}

/**
 * Whether a prefix is long enough to answer the EXIF question definitively.
 *
 * Distinguishes "this file genuinely has no EXIF" from "we did not download
 * enough to tell" — the difference between recording a real result and
 * recording a lie. True once we have seen SOS (metadata region complete) or
 * found the EXIF block.
 */
export function exifRegionComplete(bytes: Uint8Array): boolean {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== SOI) return false;
  if (findExifApp1(bytes) !== null) return true;

  let i = 2;
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff) return false;
    const marker = bytes[i + 1];
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (marker === SOS || marker === EOI) return true; // walked the whole header
    const length = (bytes[i + 2] << 8) | bytes[i + 3];
    if (length < 2) return false;
    i = i + 2 + length;
  }
  return false; // ran out of bytes mid-header — inconclusive
}

/**
 * Insert an APP1 segment into a JPEG immediately after the SOI marker.
 *
 * Position matters: APP1 must come before the frame header, and putting it
 * first is what every encoder does. Any APP1 the re-encoder happened to emit
 * itself is dropped, so this can't produce a file with two EXIF blocks.
 */
export function insertExifApp1(jpeg: Uint8Array, app1: Uint8Array): Uint8Array {
  if (jpeg.length < 2 || jpeg[0] !== 0xff || jpeg[1] !== SOI) return jpeg;

  // Skip over an existing APP1/Exif so we replace rather than duplicate.
  let insertAt = 2;
  const existing = findExifApp1(jpeg);
  if (existing) {
    const offset = existing.byteOffset - jpeg.byteOffset;
    const out = new Uint8Array(jpeg.length - existing.length + app1.length);
    out.set(jpeg.subarray(0, offset), 0);
    out.set(app1, offset);
    out.set(jpeg.subarray(offset + existing.length), offset + app1.length);
    return out;
  }

  const out = new Uint8Array(jpeg.length + app1.length);
  out.set(jpeg.subarray(0, insertAt), 0);
  out.set(app1, insertAt);
  out.set(jpeg.subarray(insertAt), insertAt + app1.length);
  return out;
}
