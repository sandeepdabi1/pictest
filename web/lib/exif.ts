/**
 * Minimal EXIF reader: pulls the capture time out of a photo, and nothing else.
 *
 * Deliberately hand-rolled rather than pulling in a dependency — we need
 * exactly three tags, and the TIFF walk to reach them is short. Every read is
 * bounds-checked and the whole thing is wrapped so that a truncated, hostile,
 * or simply weird file returns null instead of throwing: capture time is a
 * nice-to-have on the upload path and must never fail an upload.
 *
 * Sorting is the main consumer (see CAPTURED_AT_* in lib/gallery.ts), which is
 * why the fallback chain matters more than any single tag.
 */
import sharp from "sharp";
import { findExifApp1, tiffFromApp1, exifRegionComplete } from "./jpeg";

// EXIF tag ids we care about.
const TAG_DATETIME = 0x0132; // IFD0: file modification time (weakest signal)
const TAG_EXIF_IFD = 0x8769; // IFD0: pointer to the EXIF sub-IFD
const TAG_DATETIME_ORIGINAL = 0x9003; // EXIF: shutter time — what we actually want
const TAG_DATETIME_DIGITIZED = 0x9004; // EXIF: digitised time (scans, some phones)
const TAG_OFFSET_TIME_ORIGINAL = 0x9011; // EXIF 2.31: "+05:30" for the above

const TYPE_ASCII = 2;

/** A TIFF byte-order-aware cursor that refuses to read past the buffer. */
class TiffReader {
  constructor(
    private readonly buf: Buffer,
    private readonly le: boolean,
  ) {}

  u16(at: number): number | null {
    if (at < 0 || at + 2 > this.buf.length) return null;
    return this.le ? this.buf.readUInt16LE(at) : this.buf.readUInt16BE(at);
  }

  u32(at: number): number | null {
    if (at < 0 || at + 4 > this.buf.length) return null;
    return this.le ? this.buf.readUInt32LE(at) : this.buf.readUInt32BE(at);
  }

  /** NUL-terminated ASCII, either inline (<= 4 bytes) or at an offset. */
  ascii(valueAt: number, count: number): string | null {
    if (count <= 0 || count > 64) return null;
    // Values of 4 bytes or fewer live in the entry's value field itself; longer
    // ones store an offset from the start of the TIFF header instead.
    const start = count <= 4 ? valueAt : this.u32(valueAt);
    if (start === null || start < 0 || start + count > this.buf.length) return null;
    const raw = this.buf.subarray(start, start + count).toString("latin1");
    const end = raw.indexOf("\0");
    return (end === -1 ? raw : raw.slice(0, end)).trim();
  }
}

type Entry = { tag: number; type: number; count: number; valueAt: number };

/** Read one IFD's entries. Returns [] for anything malformed. */
function readIfd(r: TiffReader, at: number, bufLen: number): Entry[] {
  const count = r.u16(at);
  // A sane IFD has a handful of entries; a huge count means we're not actually
  // pointed at an IFD and should stop rather than scan megabytes of garbage.
  if (count === null || count === 0 || count > 512) return [];
  if (at + 2 + count * 12 > bufLen) return [];

  const entries: Entry[] = [];
  for (let i = 0; i < count; i++) {
    const base = at + 2 + i * 12;
    const tag = r.u16(base);
    const type = r.u16(base + 2);
    const n = r.u32(base + 4);
    if (tag === null || type === null || n === null) continue;
    entries.push({ tag, type, count: n, valueAt: base + 8 });
  }
  return entries;
}

function findAscii(r: TiffReader, entries: Entry[], tag: number): string | null {
  const e = entries.find((x) => x.tag === tag && x.type === TYPE_ASCII);
  return e ? r.ascii(e.valueAt, e.count) : null;
}

/**
 * Turn EXIF's "YYYY:MM:DD HH:MM:SS" into a Date.
 *
 * EXIF stores wall-clock time with no zone (the 2.31 OffsetTime tags are the
 * late fix, and most cameras still omit them). When we have an offset we honour
 * it; when we don't we read the wall time as UTC. That can display a few hours
 * off for a camera whose clock was set to local time — but every photo in an
 * event shifts by the same amount, so the *ordering* that CAPTURED_AT_* sorting
 * depends on is exact either way.
 */
function parseExifDate(value: string, offset: string | null): Date | null {
  const m = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(value);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;

  // A camera with an unset clock reports 1970 or similar; those are noise, not
  // capture times, and would sort a real gallery into nonsense.
  const year = Number(y);
  if (year < 1990 || year > 2100) return null;

  const zone = offset && /^[+-]\d{2}:\d{2}$/.test(offset) ? offset : "Z";
  const date = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}${zone}`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Best-available capture time for an image, or null when the file carries none.
 *
 * Preference order: when the shutter fired (DateTimeOriginal), then when it was
 * digitised, then the file's own DateTime. Videos and screenshots typically
 * yield null — callers fall back to uploaded_at.
 */
export async function readCapturedAt(original: Buffer): Promise<Date | null> {
  return (await readCapturedAtDetailed(original)).capturedAt;
}

/**
 * Capture time plus whether the answer is trustworthy.
 *
 * `found`         — a real timestamp.
 * `none`          — the file definitively carries no usable capture time.
 * `indeterminate` — we were handed too little of the file to say.
 *
 * The third case only arises for partial downloads (see the backfill script),
 * and exists because collapsing it into `none` is how a backfill quietly
 * records "no capture time" for exactly the DSLR files the feature is for.
 */
export type ExifVerdict = {
  capturedAt: Date | null;
  status: "found" | "none" | "indeterminate";
};

export async function readCapturedAtDetailed(bytes: Buffer): Promise<ExifVerdict> {
  // Preferred path: pull the APP1 block straight out of the JPEG marker chain.
  // libvips (via sharp) refuses a JPEG it cannot read as far as the start-of-scan
  // marker, which sits far beyond the metadata — so on a truncated file sharp
  // throws where a plain marker walk succeeds. Measured on a real camera frame:
  // sharp failed at every prefix below ~30KB even though the EXIF block ended
  // at byte 30,270; this path answered from an 8KB prefix.
  const app1 = findExifApp1(new Uint8Array(bytes));
  if (app1) {
    const tiff = tiffFromApp1(app1);
    if (tiff) {
      const parsed = parseTiff(Buffer.from(tiff));
      if (parsed) return { capturedAt: parsed, status: "found" };
      return { capturedAt: null, status: "none" }; // EXIF present, no usable date
    }
  }

  // No EXIF found. Was the header complete enough for that to be the truth?
  const complete = exifRegionComplete(new Uint8Array(bytes));

  // Non-JPEG (PNG/TIFF/HEIC) never matches the marker walk, so fall back to
  // sharp, which understands those containers.
  try {
    const { exif } = await sharp(bytes, { failOn: "none" }).metadata();
    if (exif && exif.length >= 8) {
      const payload = exif.subarray(
        exif.subarray(0, 6).toString("latin1") === "Exif\0\0" ? 6 : 0,
      );
      const parsed = parseTiff(payload);
      if (parsed) return { capturedAt: parsed, status: "found" };
    }
    return { capturedAt: null, status: "none" };
  } catch {
    // sharp couldn't decode. If the marker walk had already seen the whole
    // header, "no EXIF" is a real answer; otherwise we simply don't know.
    return { capturedAt: null, status: complete ? "none" : "indeterminate" };
  }
}

/** Walk a TIFF/EXIF block for the best available capture timestamp. */
function parseTiff(tiff: Buffer): Date | null {
  try {
    if (tiff.length < 8) return null;

    const order = tiff.subarray(0, 2).toString("latin1");
    if (order !== "II" && order !== "MM") return null;
    const r = new TiffReader(tiff, order === "II");

    if (r.u16(2) !== 42) return null; // TIFF magic
    const ifd0At = r.u32(4);
    if (ifd0At === null || ifd0At < 8) return null;

    const ifd0 = readIfd(r, ifd0At, tiff.length);

    // The interesting tags live in the EXIF sub-IFD that IFD0 points at.
    const exifPtr = ifd0.find((e) => e.tag === TAG_EXIF_IFD);
    const exifAt = exifPtr ? r.u32(exifPtr.valueAt) : null;
    const exifIfd = exifAt !== null && exifAt >= 8 ? readIfd(r, exifAt, tiff.length) : [];

    const offset = findAscii(r, exifIfd, TAG_OFFSET_TIME_ORIGINAL);
    const candidates = [
      findAscii(r, exifIfd, TAG_DATETIME_ORIGINAL),
      findAscii(r, exifIfd, TAG_DATETIME_DIGITIZED),
      findAscii(r, ifd0, TAG_DATETIME),
    ];

    for (const value of candidates) {
      if (!value) continue;
      const parsed = parseExifDate(value, offset);
      if (parsed) return parsed;
    }
    return null;
  } catch {
    return null; // unreadable/absent EXIF is normal, not an error
  }
}
