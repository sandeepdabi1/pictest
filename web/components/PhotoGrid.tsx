"use client";

import { useEffect, useRef, type CSSProperties } from "react";
import { Play } from "lucide-react";
import { fileUrl, isVideoFile } from "@/lib/media";
import { GALLERY_THEMES, type ThemeName } from "@/lib/gallery";

export type GridPhoto = {
  id: string;
  original_filename: string;
  storage_key: string;
  web_key: string | null;
  width?: number | null;
  height?: number | null;
  /**
   * Server-signed URL for the web copy. Present on guest payloads, where the
   * signature can only be minted server-side. Falls back to fileUrl() for the
   * owner views, which go through the auth-gated route anyway.
   */
  url?: string;
  status?: string;
  indexed?: boolean;
  error?: string | null;
  is_guest_upload?: boolean;
};

/**
 * The gallery grid, shared by the photographer's event page and the guest
 * gallery so a theme change looks identical in both.
 *
 * Two things it takes seriously:
 *
 *  1. Nothing reflows on image load. Every tile publishes the photo's real
 *     aspect ratio up front (from the stored width/height), so the browser
 *     reserves the exact box before a byte arrives. Without this a long gallery
 *     jumps under the reader's thumb as each row resolves.
 *
 *  2. Long galleries stay scrollable. `content-visibility: auto` lets the
 *     browser skip layout and paint for off-screen tiles — native windowing,
 *     no virtualization library and no absolute positioning to fight with
 *     masonry. Pages arrive by cursor as a sentinel near the end scrolls in.
 */
export default function PhotoGrid({
  photos,
  theme = "contact",
  allowDownloads = false,
  selectable = false,
  selected,
  onToggleSelect,
  onOpen,
  onLoadMore,
  hasMore = false,
  loadingMore = false,
  emptyMessage,
}: {
  photos: GridPhoto[];
  theme?: ThemeName;
  allowDownloads?: boolean;
  selectable?: boolean;
  selected?: Set<string>;
  onToggleSelect?: (id: string) => void;
  onOpen?: (id: string) => void;
  onLoadMore?: () => void;
  hasMore?: boolean;
  loadingMore?: boolean;
  emptyMessage?: string;
}) {
  const preset = GALLERY_THEMES[theme] ?? GALLERY_THEMES.contact;
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  // Fetch the next page while the reader is still a screenful away from the
  // end, so pages land before they're needed rather than after.
  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !onLoadMore || !hasMore) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) onLoadMore();
      },
      { rootMargin: "800px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [onLoadMore, hasMore, photos.length]);

  if (photos.length === 0) {
    return <p className="text-sm text-muted">{emptyMessage ?? "Nothing here yet."}</p>;
  }

  return (
    <>
      <div
        className={`gallery ${preset.layout === "grid" ? "gallery-grid" : "gallery-masonry"} ${
          allowDownloads ? "" : "no-save"
        }`}
        data-tone={preset.tone}
        data-cols={preset.columns}
        data-gutter={preset.gutter}
        data-framed={preset.framed}
        onContextMenu={(e) => !allowDownloads && e.preventDefault()}
      >
        {photos.map((p, i) => {
          const ready = p.status === undefined || p.status === "ready";
          const isVideo = isVideoFile(p.storage_key);
          const isSelected = selected?.has(p.id) ?? false;

          // Real proportions when we have them. Legacy rows uploaded before
          // dimensions were recorded fall back to square, which the contact
          // sheet wants anyway and masonry merely crops a little.
          const ratio =
            p.width && p.height && p.width > 0 && p.height > 0 ? p.width / p.height : 1;

          const style: CSSProperties & Record<string, string | number> = {
            "--tile-ratio": ratio,
            // Stand-in height while the tile is skipped, so the scrollbar
            // doesn't lurch as content-visibility hands boxes back.
            containIntrinsicSize: "auto 320px",
          };

          const interactive = selectable || (ready && onOpen);
          const activate = selectable
            ? () => onToggleSelect?.(p.id)
            : ready && onOpen
              ? () => onOpen(p.id)
              : undefined;

          return (
            <figure
              key={p.id}
              className={`tile ${interactive ? "cursor-pointer" : ""} ${
                isSelected ? "ring-2 ring-mark ring-offset-1" : ""
              }`}
              style={style}
              onClick={activate}
              onKeyDown={
                interactive
                  ? (e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        activate?.();
                      }
                    }
                  : undefined
              }
              tabIndex={interactive ? 0 : undefined}
              role={interactive ? "button" : undefined}
              aria-label={interactive ? p.original_filename : undefined}
            >
              {!ready ? (
                <div className="tile-placeholder" title={p.error ?? undefined}>
                  {p.status === "failed" ? "failed" : "processing…"}
                </div>
              ) : isVideo ? (
                <video
                  src={`/api/file/${p.storage_key}`}
                  playsInline
                  muted
                  preload="metadata"
                  width={p.width ?? undefined}
                  height={p.height ?? undefined}
                />
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={p.url ?? fileUrl(p.web_key ?? p.storage_key)}
                  alt={p.original_filename}
                  loading="lazy"
                  decoding="async"
                  // The intrinsic size the box was reserved for. Belt and
                  // braces with the CSS aspect-ratio above.
                  width={p.width ?? undefined}
                  height={p.height ?? undefined}
                />
              )}

              {ready && isVideo && (
                <span className="pointer-events-none absolute inset-0 z-[2] flex items-center justify-center">
                  <span className="grid h-10 w-10 place-items-center rounded-full bg-black/50 text-white backdrop-blur-sm">
                    <Play className="h-4 w-4 translate-x-[1px]" fill="currentColor" />
                  </span>
                </span>
              )}
              {selectable && (
                <span
                  className={`absolute right-1 top-1 z-[3] flex h-5 w-5 items-center justify-center rounded-full border text-[11px] ${
                    isSelected
                      ? "border-mark bg-mark text-white"
                      : "border-white/80 bg-ink/30 text-transparent"
                  }`}
                >
                  ✓
                </span>
              )}
              <span className="data absolute bottom-1 left-1.5 z-[2] text-[10px] text-white/80 mix-blend-difference">
                {String(i + 1).padStart(2, "0")}
              </span>
              {ready && p.indexed === false && !selectable && !isVideo && (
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
      </div>

      {hasMore && (
        <div ref={sentinelRef} className="flex justify-center py-8">
          <span className="eyebrow">{loadingMore ? "developing…" : " "}</span>
        </div>
      )}
    </>
  );
}
