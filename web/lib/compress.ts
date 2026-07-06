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
export async function compressImage(
  file: File,
  maxEdge = 3000,
  quality = 0.85,
): Promise<File> {
  if (!file.type.startsWith("image/")) return file;
  try {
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
    if (!blob || blob.size >= file.size) return file; // no win — keep the original

    const name = file.name.replace(/\.[^.]+$/, "") + ".jpg";
    return new File([blob], name, { type: "image/jpeg", lastModified: file.lastModified });
  } catch {
    return file; // couldn't decode — upload as-is
  }
}
