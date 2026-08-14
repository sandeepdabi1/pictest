/**
 * Content hashing for duplicate detection, computed in the browser.
 *
 * The hash is taken over the file the photographer *chose*, before any
 * compression. That matters: hashing the compressed copy would make the same
 * source file hash differently depending on the quality setting, so
 * re-dragging a folder with the box ticked would look like 400 new photos.
 */

/**
 * Above this, hash from a sample rather than end to end.
 *
 * Deliberately small. A camera JPEG is 7–12MB, and an "Original quality" batch
 * hashes 25 of them per chunk while the *next* chunk is already being read —
 * so a generous limit here quietly buffers hundreds of megabytes in the tab and
 * takes the uploads down with it. 2MB keeps every real photo on the sampled
 * path; only thumbnails and screenshots are small enough to read whole.
 */
const FULL_HASH_LIMIT = 2 * 1024 * 1024;

/** How much of the head and tail the sampled hash reads. */
const SAMPLE_BYTES = 1024 * 1024;

/**
 * SHA-256 of a file as lowercase hex, or null when the browser can't.
 *
 * `crypto.subtle` exists only in a secure context — HTTPS or localhost. Testing
 * the app over a LAN address like http://10.0.0.5:3000 therefore has no digest
 * available, and returning null there is deliberate: duplicate detection
 * quietly switches off, rather than uploads failing on a developer's phone.
 */
export async function hashFile(file: File): Promise<string | null> {
  if (typeof crypto === "undefined" || !crypto.subtle) return null;
  try {
    if (file.size <= FULL_HASH_LIMIT) {
      const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
      return hex(digest);
    }

    // Camera originals and RAW: reading the whole file into memory to hash it
    // can itself be the thing that kills the tab, and on a 400-photo batch it
    // reliably is. Hash the head, the tail and the exact byte length instead —
    // two different photographs agreeing on all three is not a collision worth
    // engineering against, and the alternative is no dedup at all on precisely
    // the files whose storage costs most.
    const head = await file.slice(0, SAMPLE_BYTES).arrayBuffer();
    const tail = await file.slice(Math.max(0, file.size - SAMPLE_BYTES)).arrayBuffer();
    const marker = new TextEncoder().encode(`:${file.size}`);
    const joined = new Uint8Array(head.byteLength + tail.byteLength + marker.byteLength);
    joined.set(new Uint8Array(head), 0);
    joined.set(new Uint8Array(tail), head.byteLength);
    joined.set(marker, head.byteLength + tail.byteLength);
    return hex(await crypto.subtle.digest("SHA-256", joined));
  } catch {
    return null; // out of memory, permission, anything — dedup is optional
  }
}

function hex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
