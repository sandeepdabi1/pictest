/**
 * Google Drive folder import.
 *
 * The pitch is that a photographer whose wedding is already sitting in a Drive
 * folder should not have to download 40GB to their laptop in order to upload it
 * again. They paste a link; the bytes go Drive → us → B2 and never touch their
 * machine or their connection.
 *
 * Uses an API key against public ("anyone with the link") folders rather than
 * OAuth. That is a deliberate limit: reading a user's private Drive needs the
 * drive.readonly scope, which Google classes as sensitive and gates behind an
 * annual security review of the whole app. A share link is one click for the
 * photographer and costs us nothing, and it is what they already have — the
 * folder is usually shared with the couple anyway.
 */

const API = "https://www.googleapis.com/drive/v3";

export type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  size: number | null;
};

export class DriveError extends Error {
  constructor(
    message: string,
    readonly code:
      | "no_api_key"
      | "bad_link"
      | "not_found"
      | "not_shared"
      | "not_a_folder"
      | "rate_limited"
      | "unknown",
  ) {
    super(message);
    this.name = "DriveError";
  }
}

function apiKey(): string {
  const k = process.env.GOOGLE_DRIVE_API_KEY;
  if (!k) {
    throw new DriveError(
      "Google Drive import isn't configured on this server (GOOGLE_DRIVE_API_KEY)",
      "no_api_key",
    );
  }
  return k;
}

/**
 * Pull the folder id out of whatever the photographer pasted.
 *
 * They paste what the Drive UI gave them, which is one of several shapes and
 * usually carries a `?usp=sharing` tail. Accepting a bare id too means the
 * field also works for someone who knows what they are doing.
 */
export function parseFolderId(input: string): string | null {
  const s = input.trim();
  if (!s) return null;

  // A bare id: Drive ids are 25–44 chars of URL-safe base64-ish text.
  if (/^[A-Za-z0-9_-]{25,60}$/.test(s)) return s;

  const patterns = [
    /\/folders\/([A-Za-z0-9_-]+)/, // .../drive/folders/<id>
    /\/drive\/u\/\d+\/folders\/([A-Za-z0-9_-]+)/, // multi-account URLs
    /[?&]id=([A-Za-z0-9_-]+)/, // ...open?id=<id>
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m) return m[1];
  }
  return null;
}

async function driveFetch(path: string, params: Record<string, string>) {
  const url = new URL(`${API}${path}`);
  url.searchParams.set("key", apiKey());
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

  const res = await fetch(url, { cache: "no-store" });
  if (res.ok) return res.json();

  // Drive says 404 both for "no such folder" and for "exists but you can't see
  // it", because revealing the difference would leak the existence of private
  // files. For our purposes the actionable advice is the same and specific:
  // change the sharing setting.
  if (res.status === 404 || res.status === 403) {
    throw new DriveError(
      "Drive won't let us read that folder. Open it in Drive → Share → General access → " +
        "\"Anyone with the link\" (Viewer is enough), then paste the link again.",
      "not_shared",
    );
  }
  if (res.status === 429) {
    throw new DriveError("Google is rate-limiting us — try again in a minute.", "rate_limited");
  }
  throw new DriveError(`Drive returned HTTP ${res.status}`, "unknown");
}

/** Confirm the link points at a readable folder, and name it. */
export async function inspectFolder(folderId: string): Promise<{ id: string; name: string }> {
  const meta = (await driveFetch(`/files/${folderId}`, {
    fields: "id,name,mimeType",
    supportsAllDrives: "true",
  })) as { id: string; name: string; mimeType: string };

  if (meta.mimeType !== "application/vnd.google-apps.folder") {
    throw new DriveError("That link points at a single file, not a folder.", "not_a_folder");
  }
  return { id: meta.id, name: meta.name };
}

/** Media types worth importing. Docs, sheets and shortcuts are silently ignored. */
function isImportable(mimeType: string): boolean {
  return mimeType.startsWith("image/") || mimeType.startsWith("video/");
}

/**
 * Every photo and video in the folder, following sub-folders.
 *
 * Photographers organise by ceremony, so a one-level listing would miss most of
 * a real wedding. Depth is bounded because a Drive folder can contain a
 * shortcut cycle, and an unbounded walk would follow it until the function
 * times out.
 */
export async function listFolderFiles(
  folderId: string,
  opts: { maxFiles?: number; maxDepth?: number } = {},
): Promise<DriveFile[]> {
  const maxFiles = opts.maxFiles ?? 5000;
  const maxDepth = opts.maxDepth ?? 5;

  const out: DriveFile[] = [];
  const seen = new Set<string>([folderId]);
  let frontier: { id: string; depth: number }[] = [{ id: folderId, depth: 0 }];

  while (frontier.length > 0 && out.length < maxFiles) {
    const next: { id: string; depth: number }[] = [];
    for (const { id, depth } of frontier) {
      let pageToken: string | undefined;
      do {
        const page = (await driveFetch("/files", {
          q: `'${id}' in parents and trashed = false`,
          fields: "nextPageToken, files(id,name,mimeType,size)",
          pageSize: "1000",
          supportsAllDrives: "true",
          includeItemsFromAllDrives: "true",
          ...(pageToken ? { pageToken } : {}),
        })) as {
          nextPageToken?: string;
          files: { id: string; name: string; mimeType: string; size?: string }[];
        };

        for (const f of page.files ?? []) {
          if (f.mimeType === "application/vnd.google-apps.folder") {
            if (depth + 1 <= maxDepth && !seen.has(f.id)) {
              seen.add(f.id);
              next.push({ id: f.id, depth: depth + 1 });
            }
            continue;
          }
          if (!isImportable(f.mimeType)) continue;
          if (out.length >= maxFiles) break;
          out.push({
            id: f.id,
            name: f.name,
            mimeType: f.mimeType,
            // Drive returns size as a string, and omits it entirely for Google-
            // native formats — which isImportable has already excluded.
            size: f.size ? Number(f.size) : null,
          });
        }
        pageToken = page.nextPageToken;
      } while (pageToken && out.length < maxFiles);
    }
    frontier = next;
  }
  return out;
}

/**
 * Download one file's bytes.
 *
 * Buffered rather than streamed to storage because putObject takes a Buffer and
 * because a single photo is tens of megabytes — well within a function's
 * memory. A 2GB video would not be, hence the explicit ceiling: better a clear
 * per-file failure than an out-of-memory kill that takes the whole import slice
 * down with it.
 */
export async function downloadFile(fileId: string, maxBytes = 512 * 1024 * 1024): Promise<Buffer> {
  const url = new URL(`${API}/files/${fileId}`);
  url.searchParams.set("alt", "media");
  url.searchParams.set("key", apiKey());
  url.searchParams.set("supportsAllDrives", "true");

  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) {
    throw new DriveError(`couldn't download from Drive (HTTP ${res.status})`, "unknown");
  }
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > maxBytes) {
    throw new DriveError(
      `file is ${(len / 1024 ** 2).toFixed(0)}MB — too large to import`,
      "unknown",
    );
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength > maxBytes) {
    throw new DriveError("file is too large to import", "unknown");
  }
  return buf;
}

/** Is Drive import available on this deployment at all? */
export function driveConfigured(): boolean {
  return Boolean(process.env.GOOGLE_DRIVE_API_KEY);
}
