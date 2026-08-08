/**
 * Client-side image downscale + re-encode, done before upload to slash upload
 * size (and therefore time). A 12–25MB camera/phone JPEG typically drops to
 * ~1–3MB with little visible loss. This is the single biggest lever on upload
 * speed: less data over the wire.
 *
 * Falls back to the original file if it can't decode (e.g. HEIC on some browsers)
 * or if re-encoding wouldn't actually make it smaller.
 *
 * maxEdge: longest side in px (3000 ≈ 6MP — plenty for web, face match, and
 *          prints up to ~8x10). Raise it for full-quality print delivery.
 */
import { findExifApp1, insertExifApp1 } from "@/lib/jpeg";

export async function compressImage(
  file: File,
  maxEdge = 3000,
  quality = 0.85,
): Promise<File> {
  if (!file.type.startsWith("image/")) return file;
  try {
    // Read the source bytes up front: the canvas is about to throw away
    // everything that isn't a pixel, and the EXIF block has to be rescued
    // before that happens.
    const sourceBytes = new Uint8Array(await file.arrayBuffer());
    const exif = findExifApp1(sourceBytes);

    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close();
      return file;
    }
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();

    const blob = await new Promise<Blob | null>((res) =>
      canvas.toBlob((b) => res(b), "image/jpeg", quality),
    );
    if (!blob) return file;

    // Put the capture time back. A canvas has no concept of metadata, so
    // toBlob() emits a JPEG with no EXIF whatsoever — which is how every
    // default-path upload used to arrive on the server stripped, leaving
    // lib/process.ts nothing to read and silently reducing the CAPTURED_AT_*
    // sort strategies to upload order.
    //
    // Note the orientation subtlety: createImageBitmap already applies the EXIF
    // Orientation tag when it decodes, so the canvas output is upright. Copying
    // the original tag back would tell downstream viewers to rotate it a second
    // time. We keep the segment for its timestamps and drop the rotation, which
    // is now a lie about bytes that have already been rotated.
    let bytes: Uint8Array<ArrayBuffer> = new Uint8Array(await blob.arrayBuffer());
    if (exif) {
      const upright = withoutOrientation(exif);
      bytes = insertExifApp1(bytes, upright) as Uint8Array<ArrayBuffer>;
    }

    // No win — keep the original. Compared after the EXIF splice so the
    // comparison is against what would actually be uploaded.
    if (bytes.byteLength >= file.size) return file;

    const name = file.name.replace(/\.[^.]+$/, "") + ".jpg";
    return new File([bytes as BlobPart], name, {
      type: "image/jpeg",
      lastModified: file.lastModified,
    });
  } catch {
    return file; // couldn't decode — upload as-is
  }
}

/**
 * Neutralise the EXIF Orientation tag (0x0112) to 1 ("as stored").
 *
 * The pixels coming out of the canvas are already rotated, so leaving the tag
 * at, say, 6 would have every viewer rotate them again. Editing the value in
 * place keeps the segment's byte length identical, which means every offset
 * inside the TIFF block stays valid — far safer than rebuilding the IFD.
 */
function withoutOrientation(app1: Uint8Array): Uint8Array {
  const out = new Uint8Array(app1); // copy: never mutate the caller's buffer
  const tiff = 4 + 6; // marker(2) + length(2) + "Exif\0\0"(6)
  if (out.length < tiff + 8) return out;

  const le = out[tiff] === 0x49 && out[tiff + 1] === 0x49; // "II" vs "MM"
  const u16 = (at: number) =>
    le ? out[at] | (out[at + 1] << 8) : (out[at] << 8) | out[at + 1];
  const u32 = (at: number) =>
    le
      ? (out[at] | (out[at + 1] << 8) | (out[at + 2] << 16) | (out[at + 3] << 24)) >>> 0
      : ((out[at] << 24) | (out[at + 1] << 16) | (out[at + 2] << 8) | out[at + 3]) >>> 0;

  if (u16(tiff + 2) !== 42) return out; // not a TIFF header after all
  const ifd0 = tiff + u32(tiff + 4);
  if (ifd0 + 2 > out.length) return out;

  const count = u16(ifd0);
  if (count > 512) return out; // implausible — refuse to walk it
  for (let i = 0; i < count; i++) {
    const entry = ifd0 + 2 + i * 12;
    if (entry + 12 > out.length) break;
    if (u16(entry) === 0x0112) {
      // SHORT value sits in the first 2 bytes of the value field.
      const value = entry + 8;
      out[value] = le ? 1 : 0;
      out[value + 1] = le ? 0 : 1;
      break;
    }
  }
  return out;
}
