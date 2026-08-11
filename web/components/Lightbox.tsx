"use client";

import { useEffect, useCallback } from "react";
import { fileUrl, isVideoFile } from "@/lib/media";

export interface LightboxItem {
  id: string;
  storage_key: string;
  web_key: string | null;
  original_filename: string;
  /** Server-signed URL, when the caller has one (guest galleries). */
  url?: string;
}

/**
 * Full-screen photo/video preview. Click a tile to open; navigate with the
 * arrows or ←/→ keys, close with ✕/Escape/backdrop. Photos show the web copy
 * (fast, same as the grid); videos play inline. Reused by the owner gallery,
 * guest gallery, and selfie-match results.
 */
export default function Lightbox({
  items,
  index,
  onClose,
  onIndex,
  allowDownloads = false,
  onDownloadBlocked,
  footer,
}: {
  items: LightboxItem[];
  index: number;
  onClose: () => void;
  onIndex: (i: number) => void;
  allowDownloads?: boolean;
  /**
   * Supplied when the event has a download PIN. Intercepts the download so the
   * guest gets the PIN prompt instead of a 428 they can't act on.
   */
  onDownloadBlocked?: () => void;
  /**
   * Rendered under the image — the guest gallery puts favourite/comment/report
   * here. A slot rather than props so the lightbox stays a viewer and doesn't
   * grow a dependency on the engagement API.
   */
  footer?: (item: LightboxItem) => React.ReactNode;
}) {
  const count = items.length;
  const prev = useCallback(() => onIndex((index - 1 + count) % count), [index, count, onIndex]);
  const next = useCallback(() => onIndex((index + 1) % count), [index, count, onIndex]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft") prev();
      else if (e.key === "ArrowRight") next();
    };
    window.addEventListener("keydown", onKey);
    // Lock background scroll while the overlay is open.
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose, prev, next]);

  const item = items[index];
  if (!item) return null;
  const isVideo = isVideoFile(item.storage_key);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-ink/95 backdrop-blur" onClick={onClose}>
      <div
        className="flex items-center justify-between gap-3 p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <span className="data text-xs uppercase tracking-wider text-paper/60">
          {index + 1} / {count}
        </span>
        <div className="flex items-center gap-4">
          {allowDownloads && (
            <a
              href={`/api/file/${item.storage_key}`}
              download={item.original_filename}
              onClick={
                onDownloadBlocked
                  ? (e) => {
                      // The caller only supplies this when it already knows the
                      // PIN is outstanding, so prompt instead of navigating to a
                      // 428 the browser would render as raw JSON.
                      e.preventDefault();
                      onDownloadBlocked();
                    }
                  : undefined
              }
              className="data text-xs uppercase tracking-wider text-paper/80 transition hover:text-paper"
            >
              ↓ Download
            </a>
          )}
          <button
            onClick={onClose}
            className="data text-xs uppercase tracking-wider text-paper/80 transition hover:text-paper"
          >
            ✕ Close
          </button>
        </div>
      </div>

      <div
        className="relative flex flex-1 items-center justify-center overflow-hidden px-2 pb-6"
        onClick={(e) => e.stopPropagation()}
      >
        {count > 1 && (
          <button
            onClick={prev}
            aria-label="Previous"
            className="absolute left-2 z-10 grid h-11 w-11 place-items-center rounded-full bg-paper/10 text-3xl leading-none text-paper transition hover:bg-paper/20"
          >
            ‹
          </button>
        )}

        {isVideo ? (
          <video
            src={`/api/file/${item.storage_key}`}
            controls
            autoPlay
            playsInline
            className="max-h-full max-w-full"
          />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={item.url ?? fileUrl(item.web_key ?? item.storage_key)}
            alt={item.original_filename}
            className="max-h-full max-w-full object-contain"
          />
        )}

        {count > 1 && (
          <button
            onClick={next}
            aria-label="Next"
            className="absolute right-2 z-10 grid h-11 w-11 place-items-center rounded-full bg-paper/10 text-3xl leading-none text-paper transition hover:bg-paper/20"
          >
            ›
          </button>
        )}
      </div>

      {footer && (
        <div
          className="mx-auto w-full max-w-3xl px-4 pb-5"
          onClick={(e) => e.stopPropagation()}
        >
          {footer(item)}
        </div>
      )}
    </div>
  );
}
