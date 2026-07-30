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
  Play,
} from "lucide-react";
import ShareModal from "@/components/ShareModal";
import UnlockDownloads from "@/components/UnlockDownloads";
import Lightbox from "@/components/Lightbox";
import { compressImage } from "@/lib/compress";
import { fileUrl, isVideoFile } from "@/lib/media";

interface Photo {
  id: string;
  original_filename: string;
  relative_path: string | null;
  storage_key: string;
  web_key: string | null;
  indexed: boolean;
  status: "pending" | "processing" | "ready" | "failed";
  error: string | null;
  is_guest_upload: boolean;
  folder_id: string | null;
}
interface Folder {
  id: string;
  name: string;
  position: number;
  photo_count: number;
}
interface EventData {
  event: {
    id: string;
    name: string;
    allow_downloads: boolean;
    allow_guest_uploads: boolean;
    privacy_type: string;
    share_slug: string;
  };
  photos: Photo[];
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
  // Folder view: "all" | "unsorted" | <folderId>.
  const [activeFolder, setActiveFolder] = useState<string>("all");
  const [organizing, setOrganizing] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const dirRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/events/${id}`);
    if (res.ok) setData(await res.json());
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  // While any photo is still being processed, nudge the background worker and
  // refresh so the gallery shows pending -> processing -> ready in real time.
  const pendingCount =
    data?.photos.filter((p) => p.status === "pending" || p.status === "processing").length ?? 0;
  useEffect(() => {
    if (pendingCount === 0) return;
    const tick = setInterval(() => {
      fetch(`/api/process?event_id=${id}`, { method: "POST" }).catch(() => {});
      load();
    }, 3000);
    return () => clearInterval(tick);
  }, [pendingCount, id, load]);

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
    let uploadedBytes = 0;
    const fmtMB = (b: number) => (b / 1048576).toFixed(0);
    const report = () =>
      setProgress(
        `Uploading ${done}/${total} · ${fmtMB(uploadedBytes)} MB sent` +
          (keepOriginal
            ? " · original quality"
            : prepped < total
              ? ` · optimizing ${prepped}/${total}`
              : "") +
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
          prepped++;
        }
        report();
        return chunk;
      }
      const out: File[] = new Array(chunk.length);
      let c = 0;
      const worker = async () => {
        while (c < chunk.length) {
          const i = c++;
          const small = await compressImage(chunk[i]);
          out[i] = small;
          pathOf.set(small, relOf(chunk[i]));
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
    const STALL_MS = 30000; // no progress for 30s → abort this attempt
    const putToS3 = (url: string, file: File) =>
      new Promise<boolean>((resolve) => {
        const xhr = new XMLHttpRequest();
        let last = Date.now();
        let prev = 0;
        const guard = setInterval(() => {
          if (Date.now() - last > STALL_MS) {
            clearInterval(guard);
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
          if (!okFlag) rollback();
          resolve(okFlag);
        };
        xhr.onerror = () => { clearInterval(guard); rollback(); resolve(false); };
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
        batch.forEach((f) => {
          form.append("files", f);
          form.append("paths", relPath(f));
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
    const PUT_CONCURRENCY = 8;
    const FLUSH_EVERY = 10;
    const directUpload = async (
      chunk: File[],
      uploads: { name: string; key: string; url: string }[],
    ) => {
      let pending: { name: string; key: string; relativePath: string }[] = [];
      const flush = async () => {
        if (pending.length === 0) return;
        const batch = pending;
        pending = [];
        await fetch("/api/upload/complete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ eventId: id, photos: batch }),
        }).catch(() => {});
      };

      let cursor = 0;
      const worker = async () => {
        while (cursor < chunk.length) {
          const i = cursor++;
          const file = chunk[i];
          const u = uploads[i];
          let success = false;
          for (let attempt = 0; attempt < 4 && !success; attempt++) {
            if (attempt > 0) await new Promise((r) => setTimeout(r, 1000 * attempt)); // backoff
            success = await putToS3(u.url, file);
          }
          if (success) {
            pending.push({ name: file.name, key: u.key, relativePath: relPath(file) });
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
          body: JSON.stringify({ eventId: id, files: chunk.map((f) => ({ name: f.name })) }),
        });
        const json = await res.json().catch(() => ({}));
        if (res.ok && json.direct && Array.isArray(json.uploads)) {
          await directUpload(chunk, json.uploads);
        } else {
          await serverUpload(chunk); // local-disk driver or presign error
        }
      } catch {
        await serverUpload(chunk);
      }
    }

    setProgress(`Done — ${ok} uploaded${failed ? ` · ${failed} failed (retry those)` : ""}.`);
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

  function toggleSelect(photoId: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(photoId)) next.delete(photoId);
      else next.add(photoId);
      return next;
    });
  }

  if (!data) return <p className="eyebrow">developing…</p>;
  const { event, photos, folders } = data;
  const indexed = photos.filter((p) => p.indexed).length;
  const failedCount = photos.filter((p) => p.status === "failed").length;

  // Photos in the active folder view.
  const visible = photos.filter((p) =>
    activeFolder === "all"
      ? true
      : activeFolder === "unsorted"
        ? p.folder_id === null
        : p.folder_id === activeFolder,
  );
  const unsortedCount = photos.filter((p) => p.folder_id === null).length;
  // Only "ready" items are previewable; the lightbox navigates within this set.
  const readyItems = visible.filter((p) => p.status === "ready");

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
              {photos.length} {photos.length === 1 ? "frame" : "frames"}
            </span>
            <span className="data rounded-md border border-line px-2 py-1 text-xs text-muted">
              {indexed} indexed
            </span>
            {pendingCount > 0 && (
              <span className="data inline-flex items-center gap-1.5 rounded-md border border-mark/30 bg-mark/10 px-2 py-1 text-xs text-mark">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-mark" />
                {pendingCount} processing
              </span>
            )}
            {failedCount > 0 && (
              <span className="data rounded-md border border-mark/30 bg-mark/10 px-2 py-1 text-xs text-mark">
                {failedCount} failed
              </span>
            )}
            <span className="data rounded-md border border-line px-2 py-1 text-xs text-muted">
              downloads {event.allow_downloads ? "on" : "off"}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={() => setShowShare(true)} className="btn btn-mark">
            <Share2 className="h-4 w-4" />
            Share / QR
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

      {/* Folder tabs + organize mode */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <button onClick={() => setActiveFolder("all")} className={tabCls(activeFolder === "all")}>
            All · {photos.length}
          </button>
          <button
            onClick={() => setActiveFolder("unsorted")}
            className={tabCls(activeFolder === "unsorted")}
          >
            Unsorted · {unsortedCount}
          </button>
          {folders.map((f) => (
            <span key={f.id} className="inline-flex items-center">
              <button onClick={() => setActiveFolder(f.id)} className={tabCls(activeFolder === f.id)}>
                {f.name} · {f.photo_count}
              </button>
              {organizing && (
                <span className="ml-1 flex gap-1">
                  <button
                    onClick={() => renameFolder(f.id, f.name)}
                    className="text-xs text-muted transition hover:text-ink"
                    aria-label={`Rename ${f.name}`}
                  >
                    ✎
                  </button>
                  <button
                    onClick={() => deleteFolder(f.id)}
                    className="text-xs text-muted transition hover:text-mark"
                    aria-label={`Delete ${f.name}`}
                  >
                    ✕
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
              setOrganizing((v) => !v);
              setSelected(new Set());
            }}
            className={`btn ml-auto ${organizing ? "btn-mark" : "btn-line"}`}
          >
            {organizing ? "Done" : "Organize"}
          </button>
        </div>

        {organizing && (
          <div className="panel flex flex-wrap items-center gap-2 p-3 text-sm">
            {selected.size === 0 ? (
              <span className="data text-muted">
                Tap frames to select, then move them into a folder.
              </span>
            ) : (
              <>
                <span className="data text-muted">{selected.size} selected · move to</span>
                {folders.map((f) => (
                  <button key={f.id} onClick={() => moveSelected(f.id)} className="btn btn-line">
                    {f.name}
                  </button>
                ))}
                <button onClick={() => moveSelected(null)} className="btn btn-line">
                  Unsorted
                </button>
                <button
                  onClick={async () => {
                    const fid = await createFolder();
                    if (fid) moveSelected(fid);
                  }}
                  className="btn btn-line"
                >
                  + New folder
                </button>
                <button onClick={() => setSelected(new Set())} className="btn btn-line ml-auto">
                  Clear
                </button>
              </>
            )}
          </div>
        )}
      </div>

      <div
        className={`grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-4 ${
          event.allow_downloads ? "" : "no-save"
        }`}
        onContextMenu={(e) => !event.allow_downloads && e.preventDefault()}
      >
        {visible.map((p, i) => {
          const ready = p.status === "ready";
          const isSelected = selected.has(p.id);
          return (
            <figure
              key={p.id}
              className={`frame ${organizing || ready ? "cursor-pointer" : ""} ${
                isSelected ? "ring-2 ring-mark ring-offset-1" : ""
              }`}
              onClick={
                organizing
                  ? () => toggleSelect(p.id)
                  : ready
                    ? () => setLightboxIdx(readyItems.findIndex((x) => x.id === p.id))
                    : undefined
              }
            >
              {ready ? (
                isVideoFile(p.storage_key) ? (
                  // Muted first-frame preview; the tap opens the lightbox (which
                  // plays with sound) rather than being swallowed by a play button.
                  <video
                    src={`/api/file/${p.storage_key}`}
                    playsInline
                    muted
                    preload="metadata"
                    className="aspect-square w-full object-cover"
                  />
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={fileUrl(p.web_key ?? p.storage_key)} alt={p.original_filename} loading="lazy" />
                )
              ) : (
                // Not processed yet — show a placeholder instead of fetching the
                // full-res original (which has no watermark and is slow to load).
                <div
                  className="data flex aspect-square items-center justify-center bg-white/[0.04] text-[10px] uppercase tracking-wider text-muted"
                  title={p.error ?? undefined}
                >
                  {p.status === "failed" ? "failed" : "processing…"}
                </div>
              )}
              {ready && isVideoFile(p.storage_key) && (
                <span className="pointer-events-none absolute inset-0 z-[2] flex items-center justify-center">
                  <span className="grid h-10 w-10 place-items-center rounded-full bg-black/50 text-white backdrop-blur-sm">
                    <Play className="h-4 w-4 translate-x-[1px]" fill="currentColor" />
                  </span>
                </span>
              )}
              {organizing && (
                <span
                  className={`absolute right-1 top-1 z-[3] flex h-5 w-5 items-center justify-center rounded-full border text-[11px] ${
                    isSelected ? "border-mark bg-mark text-white" : "border-white/80 bg-ink/30 text-transparent"
                  }`}
                >
                  ✓
                </span>
              )}
              <span className="data absolute bottom-1 left-1.5 z-[2] text-[10px] text-white/80 mix-blend-difference">
                {String(i + 1).padStart(2, "0")}
              </span>
              {ready && !p.indexed && !organizing && !isVideoFile(p.storage_key) && (
                <span className="data absolute right-1 top-1 z-[2] bg-mark px-1 py-0.5 text-[9px] uppercase tracking-wider text-white">
                  no faces
                </span>
              )}
              {p.is_guest_upload && (
                <span className="data absolute left-1 top-1 z-[2] bg-ink/70 px-1 py-0.5 text-[9px] uppercase tracking-wider text-white">
                  guest
                </span>
              )}
            </figure>
          );
        })}
        {visible.length === 0 && (
          <p className="col-span-full text-sm text-muted">
            {photos.length === 0
              ? "No frames yet — upload the album above."
              : "No photos in this folder yet — Organize, select some, and move them here."}
          </p>
        )}
      </div>

      {lightboxIdx !== null && readyItems[lightboxIdx] && (
        <Lightbox
          items={readyItems}
          index={lightboxIdx}
          onIndex={setLightboxIdx}
          onClose={() => setLightboxIdx(null)}
          allowDownloads
        />
      )}
    </div>
  );
}
