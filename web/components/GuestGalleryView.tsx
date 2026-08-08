"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import PhotoGrid, { type GridPhoto } from "@/components/PhotoGrid";
import Lightbox from "@/components/Lightbox";
import DownloadPinGate from "@/components/DownloadPinGate";
import PhotoEngage from "@/components/PhotoEngage";
import type { ThemeName } from "@/lib/gallery";

/**
 * The guest-facing gallery body: themed grid, keyset-paginated infinite scroll,
 * lightbox, and the download PIN prompt.
 *
 * Page one is server-rendered into the HTML by app/g/[slug]/page.tsx — a guest
 * on a reception-hall connection sees photos before any JavaScript has run, and
 * this component only takes over for what comes after.
 */
export default function GuestGalleryView({
  slug,
  theme,
  initialPhotos,
  initialCursor,
  folder,
  allowDownloads,
  needsDownloadPin,
  pinJoinTime = false,
  allowDeleteRequests = false,
}: {
  slug: string;
  theme: ThemeName;
  initialPhotos: GridPhoto[];
  initialCursor: string | null;
  folder: string | null;
  allowDownloads: boolean;
  needsDownloadPin: boolean;
  /** Event has "see previous photos" off — this guest's arrival must be pinned. */
  pinJoinTime?: boolean;
  allowDeleteRequests?: boolean;
}) {
  const [photos, setPhotos] = useState<GridPhoto[]>(initialPhotos);
  const [cursor, setCursor] = useState<string | null>(initialCursor);
  const [loading, setLoading] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [pinOpen, setPinOpen] = useState(false);
  // Whether the PIN is still outstanding. The pass cookie is httpOnly, so this
  // is asked once on mount rather than inferred from a failed download.
  const [pinOwed, setPinOwed] = useState(needsDownloadPin);
  // Guards against a second fetch firing while the first is still in flight —
  // the sentinel can intersect repeatedly as new rows push it around.
  const inFlight = useRef(false);

  // Pin the arrival time on first contact, not on first scroll. The page that
  // rendered above it used "now" as the cutoff but had no way to persist it —
  // Server Components can't set cookies — so without this a guest who never
  // scrolls would get a fresh cutoff on every visit, and photos uploaded in
  // between would slip behind it and stay hidden for good.
  useEffect(() => {
    if (!pinJoinTime) return;
    fetch(`/api/g/${slug}/join`, { method: "POST" }).catch(() => {});
  }, [pinJoinTime, slug]);

  useEffect(() => {
    if (!needsDownloadPin) return;
    let live = true;
    fetch(`/api/g/${slug}/pin`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (live && json) setPinOwed(Boolean(json.required) && !json.cleared);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [needsDownloadPin, slug]);

  const loadMore = useCallback(async () => {
    if (inFlight.current || !cursor) return;
    inFlight.current = true;
    setLoading(true);
    try {
      const params = new URLSearchParams({ cursor });
      if (folder) params.set("folder", folder);
      const res = await fetch(`/api/g/${slug}/photos?${params}`);
      if (res.ok) {
        const json = await res.json();
        // De-duplicate on id: a photo could land in two pages if the gallery
        // is being uploaded to while someone scrolls it.
        setPhotos((prev) => {
          const seen = new Set(prev.map((p) => p.id));
          return [...prev, ...(json.photos ?? []).filter((p: GridPhoto) => !seen.has(p.id))];
        });
        setCursor(json.nextCursor ?? null);
      }
    } catch {
      // Leave the cursor in place — the sentinel will retry on the next scroll.
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, [cursor, folder, slug]);

  const openIndex = openId ? photos.findIndex((p) => p.id === openId) : -1;

  return (
    <>
      <PhotoGrid
        photos={photos}
        theme={theme}
        allowDownloads={allowDownloads}
        onOpen={setOpenId}
        onLoadMore={loadMore}
        hasMore={cursor !== null}
        loadingMore={loading}
        emptyMessage="No photos in this folder yet."
      />

      {openIndex >= 0 && (
        <Lightbox
          items={photos}
          index={openIndex}
          onIndex={(i) => setOpenId(photos[i]?.id ?? null)}
          onClose={() => setOpenId(null)}
          allowDownloads={allowDownloads}
          // Only intercept while the PIN is genuinely outstanding — once it's
          // cleared the download link behaves normally again.
          onDownloadBlocked={pinOwed ? () => setPinOpen(true) : undefined}
          footer={(item) => (
            <PhotoEngage
              slug={slug}
              photoId={item.id}
              allowDeleteRequests={allowDeleteRequests}
            />
          )}
        />
      )}

      {pinOpen && (
        <DownloadPinGate
          slug={slug}
          onUnlocked={() => {
            setPinOwed(false);
            setPinOpen(false);
          }}
          onClose={() => setPinOpen(false)}
        />
      )}
    </>
  );
}
