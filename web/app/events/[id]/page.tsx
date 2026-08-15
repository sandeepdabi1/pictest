"use client";

import { use, useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Share2,
  ScanFace,
  FileDown,
  Upload,
  FolderUp,
  Info,
  SlidersHorizontal,
  Archive,
  Lock,
  KeyRound,
  ChevronLeft,
  ChevronRight,
  Pencil,
  Trash2,
  FolderInput,
  Users,
  Star,
  Inbox,
  HardDriveDownload,
} from "lucide-react";
import ShareModal from "@/components/ShareModal";
import FolderTransfer from "@/components/FolderTransfer";
import UnlockDownloads from "@/components/UnlockDownloads";
import Lightbox from "@/components/Lightbox";
import PhotoGrid, { type GridPhoto } from "@/components/PhotoGrid";
import SortMenu from "@/components/SortMenu";
import BulkBar from "@/components/BulkBar";
import RemovalRequests from "@/components/RemovalRequests";
import People from "@/components/People";
import Members from "@/components/Members";
import DriveImport from "@/components/DriveImport";
import GallerySettings, { type GallerySettingsState } from "@/components/GallerySettings";
import { compressImage } from "@/lib/compress";
import { hashFile } from "@/lib/hash";
import { uploadResumable, RESUMABLE_MIN_BYTES } from "@/lib/resumable";
import { useEventStream } from "@/lib/useEventStream";
import { type SortStrategy } from "@/lib/gallery";

interface Photo extends GridPhoto {
  relative_path?: string | null;
  folder_id: string | null;
  status: "pending" | "processing" | "ready" | "failed";
}
interface Folder {
  id: string;
  name: string;
  position: number;
  photo_count: number;
}
interface EventRow extends GallerySettingsState {
  id: string;
  name: string;
  allow_downloads: boolean;
  allow_guest_uploads: boolean;
  privacy_type: string;
  share_slug: string;
}
interface EventData {
  event: EventRow;
  photos: Photo[];
  nextCursor: string | null;
  total: number;
  allCount: number;
  unsortedCount: number;
  pendingCount: number;
  indexedCount: number;
  failedCount: number;
  /** Cover thumbnail for the settings crop preview; null until a photo lands. */
  coverKey: string | null;
  sort: SortStrategy;
  userSort: SortStrategy | null;
  folders: Folder[];
}

export default function EventPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [data, setData] = useState<EventData | null>(null);
  const [uploading, setUploading] = useState(false);
  const [originalQuality, setOriginalQuality] = useState(false);
  const [progress, setProgress] = useState("");
  const [bigBatchTip, setBigBatchTip] = useState<number | null>(null);
  const [showShare, setShowShare] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showDrive, setShowDrive] = useState(false);
  // Folder view: "all" | "unsorted" | <folderId>.
  const [activeFolder, setActiveFolder] = useState<string>("all");
  // null = "whatever the server resolves" (the photographer's saved preference,
  // else the event's own setting). Only a pick from the menu sets this, so the
  // first load can't stomp a saved preference with a client-side placeholder.
  const [sortOverride, setSortOverride] = useState<SortStrategy | null>(null);
  const [organizing, setOrganizing] = useState(false);
  const [transferFolder, setTransferFolder] = useState<Folder | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  // "live" is the gallery, "deleted" is the trash. A separate view rather than
  // a filter, because the actions available in each are entirely different.
  const [scope, setScope] = useState<"live" | "deleted">("live");
  const [faces, setFaces] = useState<"any" | "group" | "solo" | "none">("any");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  // True when the selection means "everything matching the current filter",
  // which the server resolves — not the ids the browser happens to hold.
  const [allMatching, setAllMatching] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [requests, setRequests] = useState<{ pending: number }>({ pending: 0 });
  const fileRef = useRef<HTMLInputElement>(null);
  const dirRef = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  const seededHighRes = useRef(false);

  /** Folder id in the shape the API wants: omitted for "all". */
  const folderParam = activeFolder === "all" ? null : activeFolder;

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    // Omitted on first load so the server's resolution wins.
    if (sortOverride) params.set("sort", sortOverride);
    if (folderParam) params.set("folder", folderParam);
    const res = await fetch(`/api/events/${id}?${params}`);
    if (!res.ok) return;
    const json: EventData = await res.json();

    // The event route always returns the live first page. When a filter or the
    // trash is showing, replace that page with the filtered one so the grid and
    // the counts agree.
    if (scope !== "live" || faces !== "any" || favoritesOnly) {
      const fp = new URLSearchParams({ sort: json.sort, scope });
      if (folderParam) fp.set("folder", folderParam);
      if (faces !== "any") fp.set("faces", faces);
      if (favoritesOnly) fp.set("favorites", "1");
      const r2 = await fetch(`/api/events/${id}/photos?${fp}`);
      if (r2.ok) {
        const j2 = await r2.json();
        json.photos = j2.photos ?? [];
        json.nextCursor = j2.nextCursor ?? null;
        json.total = j2.total ?? json.total;
      }
    }
    setData(json);
    // Seed the "Original quality" box from the event's own default. Guarded by
    // seededHighRes so it only happens once — otherwise every poll while photos
    // process would yank the box back from under the photographer's finger.
    if (!seededHighRes.current) {
      seededHighRes.current = true;
      setOriginalQuality(Boolean(json.event.high_res_default));
    }
  }, [id, sortOverride, folderParam, scope, faces, favoritesOnly]);

  /**
   * Hold the page while an upload is in flight.
   *
   * Every link out of here is a real navigation, which tears down the
   * JavaScript context and kills the upload mid-flight — files already in
   * storage then never get registered and become invisible orphans. The
   * browser's own "leave site?" prompt is the only thing that can intervene,
   * and it only appears if a handler is registered.
   */
  useEffect(() => {
    if (!uploading) return;
    const hold = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      // Browsers ignore custom text now and show their own wording; returning a
      // value is still what triggers the prompt at all.
      e.returnValue = "";
      return "";
    };
    window.addEventListener("beforeunload", hold);
    return () => window.removeEventListener("beforeunload", hold);
  }, [uploading]);

  /** Pending removal requests — a badge, so the queue isn't invisible. */
  useEffect(() => {
    fetch(`/api/events/${id}/delete-requests?status=pending`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => j && setRequests({ pending: j.pending ?? 0 }))
      .catch(() => {});
  }, [id, data?.allCount]);

  useEffect(() => {
    load();
  }, [load]);

  /**
   * Append the next keyset page. The cursor is only meaningful under the sort
   * it was minted with, so this always sends the sort the loaded page came
   * back with rather than any local state.
   */
  const loadMore = useCallback(async () => {
    if (inFlight.current || !data?.nextCursor) return;
    inFlight.current = true;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams({ cursor: data.nextCursor, sort: data.sort, scope });
      if (folderParam) params.set("folder", folderParam);
      if (faces !== "any") params.set("faces", faces);
      if (favoritesOnly) params.set("favorites", "1");
      const res = await fetch(`/api/events/${id}/photos?${params}`);
      if (res.ok) {
        const json = await res.json();
        setData((d) => {
          if (!d) return d;
          // De-duplicate: an upload landing mid-scroll can put one photo in two
          // pages.
          const seen = new Set(d.photos.map((p) => p.id));
          return {
            ...d,
            photos: [...d.photos, ...(json.photos ?? []).filter((p: Photo) => !seen.has(p.id))],
            nextCursor: json.nextCursor ?? null,
          };
        });
      }
    } catch {
      // Cursor untouched — the sentinel retries on the next scroll.
    } finally {
      inFlight.current = false;
      setLoadingMore(false);
    }
  }, [data?.nextCursor, data?.sort, folderParam, id, scope, faces, favoritesOnly]);

  // While any photo is still being processed, watch the server's live stream
  // rather than re-fetching the whole event on a timer.
  //
  // The old loop refetched photos, folders and every count every three seconds
  // to notice one status change — expensive, and still visibly behind. The
  // stream pushes counts as they change and the gallery is only refetched when
  // there is actually something new to show.
  const pendingCount = data?.pendingCount ?? 0;
  const live = useEventStream(id, {
    // Kept open while work is outstanding, and while an upload is running so
    // the first arrivals appear without waiting for the batch to end.
    active: pendingCount > 0 || uploading,
    onProgress: (p) => {
      // Nudge the worker: on Vercel the drain runs in `after()` and can be cut
      // short when the function is recycled, so a queue can sit at 'pending'
      // with nobody coming back for it.
      if (p.pending > 0) fetch(`/api/process?event_id=${id}`, { method: "POST" }).catch(() => {});
    },
    onSettle: load, // everything finished — one refetch, then the stream closes
  });

  // Ready count climbing means new photos to show. Refetch on the transition
  // only, not on every frame, so a long import doesn't refetch the gallery
  // dozens of times.
  const readyCount = live?.ready ?? null;
  const lastReady = useRef<number | null>(null);
  useEffect(() => {
    if (readyCount === null) return;
    if (lastReady.current !== null && readyCount > lastReady.current) load();
    lastReady.current = readyCount;
  }, [readyCount, load]);

  /** Persist the photographer's cross-event sort preference. */
  async function saveUserSort(next: SortStrategy | null) {
    setData((d) => (d ? { ...d, userSort: next } : d));
    await fetch("/api/user/preferences", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sort_strategy: next }),
    }).catch(() => {});
  }

  /**
   * Change this event's order. Saved to the event so guests get it too, and set
   * as the local override so the reload below doesn't come back with the old
   * order from a PATCH that hasn't landed yet.
   */
  async function changeSort(next: SortStrategy) {
    setSortOverride(next);
    await fetch(`/api/events/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sort_strategy: next }),
    }).catch(() => {});
  }

  // Phone photo pickers (not the folder picker) get unreliable well before
  // this many items — the OS hand-off itself can stall or silently drop the
  // selection. Folder uploads (webkitRelativePath set on every file) aren't
  // subject to that limit, so they're exempt.
  const PICKER_WARN_THRESHOLD = 60;

  async function upload(files: FileList | null) {
    if (!files || files.length === 0) return;

    const originals = Array.from(files);
    const total = originals.length;
    const isFolderUpload = Boolean(
      (originals[0] as File & { webkitRelativePath?: string })?.webkitRelativePath,
    );
    setBigBatchTip(!isFolderUpload && total > PICKER_WARN_THRESHOLD ? total : null);

    setUploading(true);
    // Everything below is guarded by try/finally so the buttons (disabled while
    // `uploading`) always re-enable — a mid-upload throw used to leave them
    // stuck disabled, so the picker wouldn't open until a full page reload.
    try {
    // Captured once so flipping the checkbox mid-upload can't mix modes.
    const keepOriginal = originalQuality;

    const relOf = (f: File) =>
      (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    const pathOf = new Map<File, string>();

    let prepped = 0;
    let done = 0;
    let ok = 0;
    let failed = 0;
    let duplicates = 0;
    let uploadedBytes = 0;
    // The last failure reason, surfaced in the progress line. Without it a
    // failed batch says only "407 failed", which is true and useless.
    let lastUploadError = "";
    // Digest of each SOURCE file, keyed by the (possibly compressed) file that
    // ends up on the wire. Computed before compression so the same original
    // hashes identically whatever the quality setting.
    const hashOf = new Map<File, string | null>();
    const sizeOf = new Map<File, number>();
    const fmtMB = (b: number) => (b / 1048576).toFixed(0);
    const report = () =>
      setProgress(
        `Uploading ${done}/${total} · ${fmtMB(uploadedBytes)} MB sent` +
          (keepOriginal
            ? " · original quality"
            : prepped < total
              ? ` · optimizing ${prepped}/${total}`
              : "") +
          (duplicates ? ` · ${duplicates} already here` : "") +
          (failed ? ` · ${failed} failed` : ""),
      );

    // Prepare one chunk: shrink in the browser (12–25MB → ~1–3MB, 5–10× less to
    // upload), or pass untouched files through in original-quality mode. Runs
    // overlapped with the previous chunk's upload (see the pipeline below), so
    // optimizing no longer delays the first byte onto the wire.
    const COMPRESS_CONCURRENCY = 3;
    const prepareChunk = async (chunk: File[]): Promise<File[]> => {
      if (keepOriginal) {
        for (const f of chunk) {
          pathOf.set(f, relOf(f));
          hashOf.set(f, await hashFile(f));
          sizeOf.set(f, f.size);
          prepped++;
          report();
        }
        return chunk;
      }
      const out: File[] = new Array(chunk.length);
      let c = 0;
      const worker = async () => {
        while (c < chunk.length) {
          const i = c++;
          const source = chunk[i];
          // Hash the source before compressImage touches it.
          const digest = await hashFile(source);
          const small = await compressImage(source);
          out[i] = small;
          pathOf.set(small, relOf(source));
          hashOf.set(small, digest);
          sizeOf.set(small, source.size);
          prepped++;
          report();
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(COMPRESS_CONCURRENCY, chunk.length) }, worker),
      );
      return out;
    };
    const relPath = (f: File) => pathOf.get(f) ?? f.name;

    // PUT one file to S3 via XHR (not fetch) so we get live byte progress and can
    // abort a stalled upload. A hung request used to block the queue — only a few
    // of many files would finish. On stall/error/abort we resolve false → retry.
    //
    // The timeout scales with file size because a fixed one punishes exactly the
    // uploads it should protect. Measured on a real 432-photo batch: ~0.9 MB/s
    // total, split across the concurrency below, so a 10MB original needs
    // minutes of wall-clock. Worse, a browser will hold some queued requests at
    // zero bytes while others transmit, so a flat 30s guard aborts uploads that
    // were merely waiting their turn — then retries them into the same jam. That
    // is how a batch reports "0 uploaded, 407 failed" on a connection that was
    // working fine.
    const stallMsFor = (file: File) =>
      Math.min(300_000, 60_000 + (file.size / 1048576) * 20_000);

    const putToS3 = (url: string, file: File) =>
      new Promise<boolean>((resolve) => {
        const xhr = new XMLHttpRequest();
        const stallMs = stallMsFor(file);
        let last = Date.now();
        let prev = 0;
        const guard = setInterval(() => {
          if (Date.now() - last > stallMs) {
            clearInterval(guard);
            lastUploadError = `stalled after ${Math.round(stallMs / 1000)}s`;
            xhr.abort();
          }
        }, 5000);
        const rollback = () => {
          uploadedBytes -= prev; // undo this attempt's partial bytes before a retry
          report();
        };
        xhr.upload.onprogress = (e) => {
          last = Date.now();
          uploadedBytes += e.loaded - prev;
          prev = e.loaded;
          report();
        };
        xhr.onload = () => {
          clearInterval(guard);
          const okFlag = xhr.status >= 200 && xhr.status < 300;
          if (!okFlag) {
            lastUploadError = `storage rejected it (HTTP ${xhr.status})`;
            rollback();
          }
          resolve(okFlag);
        };
        xhr.onerror = () => {
          clearInterval(guard);
          lastUploadError = "network dropped";
          rollback();
          resolve(false);
        };
        xhr.onabort = () => { clearInterval(guard); rollback(); resolve(false); };
        xhr.open("PUT", url);
        xhr.send(file);
      });

    // Fallback for the local-disk driver: classic multipart POST through the
    // server, in small sub-batches so no single request is large or slow.
    const serverUpload = async (chunk: File[]) => {
      const SUB = 4;
      for (let i = 0; i < chunk.length; i += SUB) {
        const batch = chunk.slice(i, i + SUB);
        const form = new FormData();
        form.append("eventId", id);
        form.append("highRes", String(keepOriginal));
        batch.forEach((f) => {
          form.append("files", f);
          form.append("paths", relPath(f));
          form.append("hashes", hashOf.get(f) ?? "");
        });
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const res = await fetch("/api/upload", { method: "POST", body: form });
            if (res.ok) {
              ok += batch.length;
              uploadedBytes += batch.reduce((s, f) => s + f.size, 0);
            } else failed += batch.length;
            break;
          } catch {
            if (attempt === 1) failed += batch.length;
          }
        }
        done += batch.length;
        report();
      }
    };

    // Direct-to-S3: PUT each file straight to its presigned URL (browser → S3,
    // bypassing our server), then register the landed objects so processing runs.
    // Landed files are registered in small groups so the gallery fills in as the
    // upload runs, rather than all at the end.
    // Fewer parallel uploads for bigger files. Eight concurrent 10MB PUTs on a
    // home connection give each ~1/8th of the uplink, so every single one
    // crawls and the whole batch looks stalled; two or three finish quickly and
    // the queue drains steadily instead.
    const avgMb =
      originals.reduce((s2, f) => s2 + f.size, 0) / Math.max(1, originals.length) / 1048576;
    const PUT_CONCURRENCY = avgMb > 6 ? 2 : avgMb > 3 ? 4 : 8;
    const FLUSH_EVERY = 2;
    const directUpload = async (
      chunk: File[],
      uploads: { name: string; key: string; url: string }[],
    ) => {
      let pending: {
        name: string;
        key: string;
        relativePath: string;
        hash?: string;
        highRes: boolean;
        bytes?: number;
      }[] = [];

      /**
       * Register landed objects as photo rows.
       *
       * A file that reaches storage but never gets registered is invisible
       * forever: it occupies space, appears in no gallery, and the uploader has
       * already counted it as "uploaded". That happened for real — ten files in
       * the bucket, zero rows — because this batched by ten and swallowed its
       * own errors, so navigating away mid-batch stranded them silently.
       *
       * Now: the batch is put back on failure so the next flush retries it, and
       * a genuine failure is surfaced rather than hidden.
       */
      const flush = async () => {
        if (pending.length === 0) return;
        const batch = pending;
        pending = [];
        try {
          const res = await fetch("/api/upload/complete", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ eventId: id, photos: batch }),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const json = await res.json().catch(() => null);
          // The server skips keys whose object it cannot find. Those are lost
          // uploads, not successes — say so instead of counting them.
          if (json && typeof json.skipped === "number" && json.skipped > 0) {
            lastUploadError = `${json.skipped} file(s) landed but couldn't be registered`;
          }
        } catch (err) {
          pending = batch.concat(pending); // retry on the next flush
          lastUploadError = `couldn't register uploads (${String(err).slice(0, 40)})`;
          report();
        }
      };

      let cursor = 0;
      const worker = async () => {
        while (cursor < chunk.length) {
          const i = cursor++;
          const file = chunk[i];
          const u = uploads[i];

          // Big files go the resumable route: parts, not one all-or-nothing
          // PUT. A dropped connection then costs the part in flight rather
          // than everything transferred so far, and re-dragging the same file
          // picks up from what already landed instead of starting over.
          // Registration happens server-side on finish, so these never enter
          // the `pending` flush queue below.
          if (file.size >= RESUMABLE_MIN_BYTES) {
            const big = await uploadResumable(file, {
              eventId: id,
              hash: hashOf.get(file) ?? null,
              relativePath: relPath(file),
              highRes: keepOriginal,
              onProgress: (delta) => {
                uploadedBytes += delta;
                report();
              },
            });
            // Server declined multipart (small file, or local-disk driver) —
            // fall through to the single-PUT path below.
            if (!("multipart" in big)) {
              if (big.ok) {
                if (big.duplicate) duplicates++;
                else ok++;
              } else {
                failed++;
                lastUploadError = big.error;
              }
              done++;
              report();
              continue;
            }
          }

          let success = false;
          for (let attempt = 0; attempt < 4 && !success; attempt++) {
            if (attempt > 0) await new Promise((r) => setTimeout(r, 1000 * attempt)); // backoff
            success = await putToS3(u.url, file);
          }
          if (success) {
            pending.push({
              name: file.name,
              key: u.key,
              relativePath: relPath(file),
              hash: hashOf.get(file) ?? undefined,
              highRes: keepOriginal,
              bytes: sizeOf.get(file),
            });
            ok++;
            if (pending.length >= FLUSH_EVERY) await flush();
          } else {
            failed++;
          }
          done++;
          report();
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(PUT_CONCURRENCY, chunk.length) }, worker),
      );
      await flush();
    };

    // Pipeline: one presign round-trip per chunk; while chunk N is uploading,
    // chunk N+1 is already being optimized in the background.
    const CHUNK = 25;
    const chunks: File[][] = [];
    for (let start = 0; start < originals.length; start += CHUNK) {
      chunks.push(originals.slice(start, start + CHUNK));
    }
    let nextPrepared = prepareChunk(chunks[0]);
    for (let ci = 0; ci < chunks.length; ci++) {
      const chunk = await nextPrepared;
      if (ci + 1 < chunks.length) nextPrepared = prepareChunk(chunks[ci + 1]);
      try {
        const res = await fetch("/api/upload/presign", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            eventId: id,
            files: chunk.map((f) => ({ name: f.name, hash: hashOf.get(f) ?? undefined })),
          }),
        });
        const json = await res.json().catch(() => ({}));
        // Over the daily ceiling. Falling through to serverUpload would just
        // fail the same way one file at a time, so stop and say why — a limit
        // that resets at a known time is actionable, "407 failed" is not.
        if (res.status === 429) {
          lastUploadError = json.error ?? "daily upload limit reached";
          failed += chunk.length;
          done += chunk.length;
          report();
          break;
        }
        if (res.ok && json.direct && Array.isArray(json.uploads)) {
          // Photos the server already holds get no URL back. Drop them here so
          // the bytes never leave the machine — the whole point of hashing
          // before the upload rather than after it.
          const keep: File[] = [];
          const urls: { name: string; key: string; url: string }[] = [];
          chunk.forEach((f, i) => {
            const u = json.uploads[i];
            if (!u || u.duplicate || !u.url) {
              duplicates++;
              done++;
            } else {
              keep.push(f);
              urls.push(u);
            }
          });
          report();
          if (keep.length > 0) await directUpload(keep, urls);
        } else {
          await serverUpload(chunk); // local-disk driver or presign error
        }
      } catch {
        await serverUpload(chunk);
      }
    }

    setProgress(
      `Done — ${ok} uploaded` +
        (duplicates ? ` · ${duplicates} skipped (already in this event)` : "") +
        (failed ? ` · ${failed} failed (retry those)` : "") +
        "." +
        (failed && lastUploadError ? ` Last error: ${lastUploadError}.` : ""),
    );
    } catch (err) {
      console.error("upload failed:", err);
      setProgress("Upload failed — please try again.");
    } finally {
      setUploading(false);
      load();
    }
  }

  async function createFolder() {
    const name = prompt("New folder name (e.g. Ceremony, Reception)")?.trim();
    if (!name) return;
    const res = await fetch(`/api/events/${id}/folders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    const folder = await res.json().catch(() => null);
    await load();
    if (res.ok && folder?.id) setActiveFolder(folder.id);
    return folder?.id as string | undefined;
  }

  async function renameFolder(folderId: string, current: string) {
    const name = prompt("Rename folder", current)?.trim();
    if (!name || name === current) return;
    await fetch(`/api/events/${id}/folders/${folderId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    load();
  }

  async function deleteFolder(folderId: string) {
    if (!confirm("Delete this folder? Its photos move back to Unsorted (not deleted).")) return;
    await fetch(`/api/events/${id}/folders/${folderId}`, { method: "DELETE" });
    if (activeFolder === folderId) setActiveFolder("all");
    load();
  }

  /**
   * Nudge a folder one place along the tab order. Arrows rather than drag: they
   * work on a phone, they're reachable from the keyboard, and reordering four
   * or five folders doesn't need a drag library.
   *
   * The whole new order is sent (see the reorder route) and applied optimistically
   * so the chips move under the finger rather than after a round trip.
   */
  async function moveFolder(folderId: string, delta: -1 | 1) {
    if (!data) return;
    const list = [...data.folders];
    const from = list.findIndex((f) => f.id === folderId);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= list.length) return;
    [list[from], list[to]] = [list[to], list[from]];

    setData((d) => (d ? { ...d, folders: list } : d));
    const res = await fetch(`/api/events/${id}/folders/reorder`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ order: list.map((f) => f.id) }),
    }).catch(() => null);
    if (!res?.ok) load(); // put it back the way the server sees it
  }

  // Move the currently selected photos into a folder (or Unsorted when null).
  async function moveSelected(folderId: string | null) {
    if (selected.size === 0) return;
    await fetch(`/api/events/${id}/photos/move`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ photoIds: [...selected], folderId }),
    });
    setSelected(new Set());
    load();
  }

  /**
   * Run one bulk action. Sends either the ticked ids or — when "select all
   * matching" is on — the filter itself, which the server resolves to ids using
   * the same predicates the list query was built from.
   */
  async function runBulk(action: string, extra: Record<string, unknown> = {}) {
    if (!allMatching && selected.size === 0) return;
    if (action === "purge" && !confirm(
      "Delete these permanently? This cannot be undone.",
    )) return;

    setBulkBusy(true);
    const body: Record<string, unknown> = { action, ...extra };
    if (allMatching) {
      body.selectAll = {
        folder: folderParam,
        faces: faces === "any" ? undefined : faces,
        favoritesOnly: favoritesOnly || undefined,
      };
    } else {
      body.photoIds = [...selected];
    }
    const res = await fetch(`/api/events/${id}/photos/bulk`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
    setBulkBusy(false);

    if (res?.ok) {
      const json = await res.json().catch(() => null);
      if (json?.capped) {
        setProgress(`Applied to the first ${json.affected} — narrow the filter for the rest.`);
      }
    }
    setSelected(new Set());
    setAllMatching(false);
    load();
  }

  function toggleSelect(photoId: string) {
    setAllMatching(false); // a manual tap means "these", not "everything"
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(photoId)) next.delete(photoId);
      else next.add(photoId);
      return next;
    });
  }

  if (!data) return <p className="eyebrow">developing…</p>;
  const { event, photos, folders, allCount, unsortedCount, indexedCount, failedCount } = data;
  // Only "ready" items are previewable; the lightbox navigates within this set.
  const readyItems = photos.filter((p) => p.status === "ready");
  const openIndex = openId ? readyItems.findIndex((p) => p.id === openId) : -1;

  // Folder filter chips — lighter than full buttons.
  const tabCls = (active: boolean) =>
    `rounded-full px-3.5 py-1.5 text-sm font-medium transition ${
      active
        ? "bg-mark text-[#0c0c0f]"
        : "border border-line text-muted hover:border-ink/40 hover:text-ink"
    }`;

  return (
    <div className="space-y-10">
      <div className="flex flex-wrap items-end justify-between gap-5">
        <div className="space-y-3">
          <a
            href="/"
            className="eyebrow inline-flex items-center gap-1.5 transition hover:text-ink"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            All events
          </a>
          <h1 className="font-display text-[clamp(1.9rem,4.5vw,3rem)] font-semibold tracking-tight">
            {event.name}
          </h1>
          <div className="flex flex-wrap items-center gap-2">
            <span className="data rounded-md border border-line px-2 py-1 text-xs text-muted">
              {allCount} {allCount === 1 ? "frame" : "frames"}
            </span>
            <span className="data rounded-md border border-line px-2 py-1 text-xs text-muted">
              {indexedCount} indexed
            </span>
            {/* Prefer the live number when the stream is connected — it is
                seconds fresher than the last full page load. */}
            {(live ? live.pending + live.processing : pendingCount) > 0 && (
              <span className="data inline-flex items-center gap-1.5 rounded-md border border-mark/30 bg-mark/10 px-2 py-1 text-xs text-mark">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-mark" />
                {live ? live.pending + live.processing : pendingCount} processing
              </span>
            )}
            {live?.imports.map((imp) => (
              <span
                key={imp.id}
                className="data inline-flex items-center gap-1.5 rounded-md border border-mark/30 bg-mark/10 px-2 py-1 text-xs text-mark"
              >
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-mark" />
                Drive import {imp.imported}/{imp.total_files || "…"}
                {imp.failed > 0 ? ` · ${imp.failed} failed` : ""}
              </span>
            ))}
            {failedCount > 0 && (
              <span className="data rounded-md border border-mark/30 bg-mark/10 px-2 py-1 text-xs text-mark">
                {failedCount} failed
              </span>
            )}
            <span className="data rounded-md border border-line px-2 py-1 text-xs text-muted">
              downloads {event.allow_downloads ? "on" : "off"}
            </span>
            {/* Gates and archive state, so their effect is visible without
                opening settings to check. */}
            {event.has_gallery_password && (
              <span className="data inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-xs text-muted">
                <Lock className="h-3 w-3" />
                password
              </span>
            )}
            {event.has_download_pin && (
              <span className="data inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-xs text-muted">
                <KeyRound className="h-3 w-3" />
                PIN
              </span>
            )}
            {requests.pending > 0 && (
              <a
                href="#removal-requests"
                className="data inline-flex items-center gap-1 rounded-md border border-mark/30 bg-mark/10 px-2 py-1 text-xs text-mark"
              >
                <Inbox className="h-3 w-3" />
                {requests.pending} removal {requests.pending === 1 ? "request" : "requests"}
              </a>
            )}
            {event.is_archived && (
              <span className="data inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-xs text-muted">
                <Archive className="h-3 w-3" />
                archived
              </span>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={() => setShowShare(true)} className="btn btn-mark">
            <Share2 className="h-4 w-4" />
            Share / QR
          </button>
          <button onClick={() => setShowSettings(true)} className="btn btn-line">
            <SlidersHorizontal className="h-4 w-4" />
            Settings
          </button>
          <a href={`/events/${id}/find`} className="btn btn-line">
            <ScanFace className="h-4 w-4" />
            Find my photos
          </a>
          <a href={`/api/selections?event_id=${id}&format=txt`} className="btn btn-line">
            <FileDown className="h-4 w-4" />
            Export keepers
          </a>
          {!event.allow_downloads && (
            <UnlockDownloads
              eventId={id}
              eventName={event.name}
              onUnlocked={() =>
                setData((d) =>
                  d ? { ...d, event: { ...d.event, allow_downloads: true } } : d,
                )
              }
            />
          )}
        </div>
      </div>

      {showShare && (
        <ShareModal
          eventId={id}
          eventName={event.name}
          slug={event.share_slug}
          allowGuestUploads={event.allow_guest_uploads}
          privacyType={event.privacy_type}
          onGuestUploadsChange={(v) =>
            setData((d) => (d ? { ...d, event: { ...d.event, allow_guest_uploads: v } } : d))
          }
          onPrivacyChange={(v) =>
            setData((d) => (d ? { ...d, event: { ...d.event, privacy_type: v } } : d))
          }
          onClose={() => setShowShare(false)}
        />
      )}

      {showDrive && (
        <DriveImport
          eventId={id}
          // Import straight into the folder being viewed, so a photographer who
          // opened "Ceremony" gets the Drive folder there rather than in the
          // unsorted pile they then have to move it out of.
          targetFolderId={activeFolder === "all" || activeFolder === "unsorted" ? null : activeFolder}
          onImported={load}
          onClose={() => {
            setShowDrive(false);
            load();
          }}
        />
      )}

      {showSettings && (
        <GallerySettings
          eventId={id}
          coverKey={data.coverKey}
          state={event}
          onChange={(patch) =>
            setData((d) => (d ? { ...d, event: { ...d.event, ...patch } } : d))
          }
          onClose={() => setShowSettings(false)}
        />
      )}

      {transferFolder && (
        <FolderTransfer
          eventId={id}
          folderId={transferFolder.id}
          folderName={transferFolder.name}
          photoCount={transferFolder.photo_count}
          onDone={() => {
            // The folder is gone from this event — drop back to All so the view
            // isn't filtered by a folder that no longer lives here.
            if (activeFolder === transferFolder.id) setActiveFolder("all");
            setTransferFolder(null);
            load();
          }}
          onClose={() => setTransferFolder(null)}
        />
      )}

      <div className="panel flex flex-wrap items-center gap-3 p-5">
        {/* accept is image/*,video/* (not specific types/extensions) on purpose:
            it keeps Android on the Photos picker with multi-select instead of the
            Files picker, which on some phones offers no multi-select. */}
        <input
          ref={fileRef}
          type="file"
          multiple
          accept="image/*,video/*"
          className="hidden"
          onChange={(e) => upload(e.target.files)}
        />
        {/* webkitdirectory enables one-shot nested-folder upload */}
        <input
          ref={dirRef}
          type="file"
          multiple
          className="hidden"
          // @ts-expect-error non-standard but widely supported
          webkitdirectory=""
          directory=""
          onChange={(e) => upload(e.target.files)}
        />
        <button onClick={() => fileRef.current?.click()} disabled={uploading} className="btn btn-mark">
          <Upload className="h-4 w-4" />
          Upload photos
        </button>
        <button onClick={() => dirRef.current?.click()} disabled={uploading} className="btn btn-line">
          <FolderUp className="h-4 w-4" />
          Upload a folder
        </button>
        <button
          onClick={() => setShowDrive(true)}
          disabled={uploading}
          className="btn btn-line"
        >
          <HardDriveDownload className="h-4 w-4" />
          Import from Drive
        </button>
        <label className="flex cursor-pointer items-center gap-2 text-sm text-muted">
          <input
            type="checkbox"
            checked={originalQuality}
            onChange={(e) => setOriginalQuality(e.target.checked)}
            disabled={uploading}
            className="h-4 w-4 accent-mark"
          />
          Original quality (bigger files, slower)
        </label>
        <span className="ml-auto inline-flex items-center gap-1.5 text-xs text-muted">
          <Info className="h-3.5 w-3.5" />
          100+ photos? Use “Upload a folder” from a computer.
        </span>
        {progress && (
          <span className="data w-full border-t border-line pt-3 text-sm text-mark">{progress}</span>
        )}
        {uploading && (
          <span className="data w-full text-xs text-muted">
            Keep this tab open and in the foreground. Leaving the page stops the
            upload, and switching apps can slow it right down.
          </span>
        )}
      </div>

      {bigBatchTip !== null && (
        <div className="panel flex flex-wrap items-center justify-between gap-3 p-4">
          <p className="text-sm text-muted">
            <span className="text-mark">{bigBatchTip} photos selected</span> — phone photo pickers
            can struggle with batches this big. It may still work, but for the smoothest
            experience, upload from a computer using &quot;Upload a folder&quot; instead.
          </p>
          <button
            onClick={() => setBigBatchTip(null)}
            className="data shrink-0 text-xs uppercase tracking-wider text-muted hover:text-ink"
          >
            Got it
          </button>
        </div>
      )}

      {requests.pending > 0 && (
        <RemovalRequests
          eventId={id}
          onResolved={() => {
            setRequests({ pending: 0 });
            load();
          }}
        />
      )}

      <Members eventId={id} isOwner />

      {indexedCount > 0 && <People eventId={id} />}

      {/* Folder tabs + organize mode */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <button onClick={() => setActiveFolder("all")} className={tabCls(activeFolder === "all")}>
            All · {allCount}
          </button>
          <button
            onClick={() => setActiveFolder("unsorted")}
            className={tabCls(activeFolder === "unsorted")}
          >
            Unsorted · {unsortedCount}
          </button>
          {folders.map((f, fi) => (
            <span key={f.id} className="inline-flex items-center">
              <button onClick={() => setActiveFolder(f.id)} className={tabCls(activeFolder === f.id)}>
                {f.name} · {f.photo_count}
              </button>
              {organizing && (
                <span className="ml-1 flex items-center gap-0.5">
                  <button
                    onClick={() => moveFolder(f.id, -1)}
                    disabled={fi === 0}
                    className="rounded p-0.5 text-muted transition hover:text-ink disabled:opacity-25 disabled:hover:text-muted"
                    aria-label={`Move ${f.name} earlier`}
                    title="Move earlier"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => moveFolder(f.id, 1)}
                    disabled={fi === folders.length - 1}
                    className="rounded p-0.5 text-muted transition hover:text-ink disabled:opacity-25 disabled:hover:text-muted"
                    aria-label={`Move ${f.name} later`}
                    title="Move later"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => renameFolder(f.id, f.name)}
                    className="rounded p-0.5 text-muted transition hover:text-ink"
                    aria-label={`Rename ${f.name}`}
                    title="Rename"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => setTransferFolder(f)}
                    className="rounded p-0.5 text-muted transition hover:text-ink"
                    aria-label={`Move ${f.name} to another event`}
                    title="Move to another event"
                  >
                    <FolderInput className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => deleteFolder(f.id)}
                    className="rounded p-0.5 text-muted transition hover:text-mark"
                    aria-label={`Delete ${f.name}`}
                    title="Delete folder"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </span>
              )}
            </span>
          ))}
          {organizing && (
            <button onClick={createFolder} className="btn btn-line">
              + New folder
            </button>
          )}
          <button
            onClick={() => {
              setScope((v) => (v === "live" ? "deleted" : "live"));
              setSelected(new Set());
              setAllMatching(false);
            }}
            className={tabCls(scope === "deleted")}
            title="Deleted photos are kept here until you empty the trash"
          >
            <span className="inline-flex items-center gap-1.5">
              <Trash2 className="h-3.5 w-3.5" />
              Trash
            </span>
          </button>

          <div className="ml-auto flex items-center gap-2">
            {scope === "live" && (
              <>
                <button
                  onClick={() => setFavoritesOnly((v) => !v)}
                  className={tabCls(favoritesOnly)}
                  title="Only photos someone starred"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Star className="h-3.5 w-3.5" />
                    Favourites
                  </span>
                </button>
                <select
                  value={faces}
                  onChange={(e) =>
                    setFaces(e.target.value as "any" | "group" | "solo" | "none")
                  }
                  className="field w-auto py-1.5 text-sm"
                  aria-label="Filter by number of faces"
                  title="Filter by how many people are in the frame"
                >
                  <option value="any">All frames</option>
                  <option value="group">Group shots</option>
                  <option value="solo">Solo portraits</option>
                  <option value="none">No faces</option>
                </select>
              </>
            )}
            <SortMenu
              value={data.sort}
              userDefault={data.userSort}
              onChange={changeSort}
              onUserDefaultChange={saveUserSort}
            />
            <button
              onClick={() => {
                setOrganizing((v) => !v);
                setSelected(new Set());
              }}
              className={`btn ${organizing ? "btn-mark" : "btn-line"}`}
            >
              {organizing ? "Done" : "Organize"}
            </button>
          </div>
        </div>

        {(organizing || scope === "deleted") && (
          <BulkBar
            scope={scope}
            selectedCount={selected.size}
            pageCount={photos.length}
            totalCount={data.total}
            allMatching={allMatching}
            folders={folders}
            busy={bulkBusy}
            onSelectPage={() => setSelected(new Set(photos.map((p) => p.id)))}
            onSelectAllMatching={() => setAllMatching(true)}
            onClear={() => {
              setSelected(new Set());
              setAllMatching(false);
            }}
            onDelete={() => runBulk("delete")}
            onRestore={() => runBulk("restore")}
            onPurge={() => runBulk("purge")}
            onFavorite={(on) => runBulk(on ? "favorite" : "unfavorite")}
            onMove={(folderId) => runBulk("move", { folderId })}
          />
        )}
      </div>

      {/* The owner always sees the contact-sheet layout regardless of the guest
          theme — reviewing a take and presenting it are different jobs, and a
          square grid at a fixed density is what you scan fastest. */}
      <PhotoGrid
        photos={photos}
        theme="contact"
        allowDownloads={event.allow_downloads}
        selectable={organizing || scope === "deleted"}
        selected={selected}
        onToggleSelect={toggleSelect}
        onOpen={setOpenId}
        onLoadMore={loadMore}
        hasMore={data.nextCursor !== null}
        loadingMore={loadingMore}
        emptyMessage={
          scope === "deleted"
            ? "Nothing in the trash. Deleted photos land here and can be restored."
            : favoritesOnly
              ? "Nobody has starred a photo in this view yet."
              : faces !== "any"
                ? "No frames match that filter."
                : allCount === 0
                  ? "No frames yet — upload the album above."
                  : "No photos in this folder yet — Organize, select some, and move them here."
        }
      />

      {openIndex >= 0 && (
        <Lightbox
          items={readyItems}
          index={openIndex}
          onIndex={(i) => setOpenId(readyItems[i]?.id ?? null)}
          onClose={() => setOpenId(null)}
          allowDownloads
        />
      )}
    </div>
  );
}
