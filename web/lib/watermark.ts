/**
 * Web-view generation: compress originals down to a fast-loading resolution and
 * burn a watermark onto them. Originals stay pristine (zero-loss); only this
 * derived copy is ever shown to clients, so screenshots leak a watermarked image.
 *
 * Implements "Path B" from the architecture (Sharp compress + watermark). In the
 * S3/Lambda design this same function runs in the ObjectCreated handler.
 */
import sharp from "sharp";

const MAX_EDGE = Number(process.env.WEB_MAX_EDGE ?? 1600);
const QUALITY = Number(process.env.WEB_JPEG_QUALITY ?? 72);

export interface WebVersion {
  buffer: Buffer;
  width: number;
  height: number;
}

function escapeXml(s: string): string {
  return s.replace(/[<>&'"]/g, (c) =>
    ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!,
  );
}

/** A full-canvas SVG of diagonally tiled, semi-transparent repeated text. */
function watermarkSvg(w: number, h: number, label: string): string {
  const text = escapeXml(label).slice(0, 40) || "WeSharePhotos";
  const fontSize = Math.max(16, Math.round(w / 38));
  const step = Math.round(fontSize * 9);
  const tiles: string[] = [];
  for (let y = -step; y < h + step; y += step) {
    for (let x = -step; x < w + step; x += step) {
      tiles.push(
        `<text x="${x}" y="${y}" font-family="Helvetica, Arial, sans-serif" ` +
          `font-size="${fontSize}" font-weight="700" fill="rgba(255,255,255,0.30)" ` +
          `transform="rotate(-30 ${x} ${y})">${text}</text>`,
      );
    }
  }
  return `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">${tiles.join("")}</svg>`;
}

/**
 * Build the compressed, watermarked web copy of an original image.
 * @param original raw bytes of the pristine upload
 * @param label    text watermark (e.g. event/photographer name)
 * @param logo     optional PNG logo bytes, composited bottom-right
 */
export async function makeWebVersion(
  original: Buffer,
  label: string,
  logo?: Buffer | null,
): Promise<WebVersion> {
  // failOn:"none" tolerates slightly truncated JPEGs; rotate() honors EXIF.
  const resized = await sharp(original, { failOn: "none" })
    .rotate()
    .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: "inside", withoutEnlargement: true })
    .toBuffer({ resolveWithObject: true });

  const { width = MAX_EDGE, height = MAX_EDGE } = resized.info;

  const overlays: sharp.OverlayOptions[] = [
    { input: Buffer.from(watermarkSvg(width, height, label)), gravity: "center" },
  ];

  if (logo) {
    try {
      // Scale the logo to ~22% of the image width before compositing.
      const logoPng = await sharp(logo)
        .resize({ width: Math.max(80, Math.round(width * 0.22)), withoutEnlargement: true })
        .png()
        .toBuffer();
      overlays.push({ input: logoPng, gravity: "southeast" });
    } catch {
      // Bad logo bytes: fall back to the text watermark only.
    }
  }

  const buffer = await sharp(resized.data)
    .composite(overlays)
    .jpeg({ quality: QUALITY, progressive: true, mozjpeg: true })
    .toBuffer();

  return { buffer, width, height };
}
