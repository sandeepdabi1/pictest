"use client";

import { useState } from "react";
import Lightbox from "@/components/Lightbox";
import type { LightboxItem } from "@/components/Lightbox";
import { fileUrl, isVideoFile } from "@/lib/media";

/**
 * Guest-gallery peek: a masonry that keeps each photo's true proportions
 * (portraits stay tall, landscapes stay wide) instead of square-cropping —
 * far more flattering to the photography. Tap any frame to open the fullscreen
 * viewer.
 */
export default function GuestPeek({
  photos,
  allowDownloads,
}: {
  photos: LightboxItem[];
  allowDownloads: boolean;
}) {
  const [idx, setIdx] = useState<number | null>(null);

  return (
    <>
      <div
        className={`columns-2 gap-1.5 sm:columns-3 lg:columns-4 ${
          allowDownloads ? "" : "no-save"
        }`}
      >
        {photos.map((p, i) => (
          <figure
            key={p.id}
            className="zoom relative mb-1.5 block break-inside-avoid overflow-hidden border border-line bg-paper-2"
          >
            {isVideoFile(p.storage_key) ? (
              <video
                src={`/api/file/${p.storage_key}`}
                playsInline
                muted
                preload="metadata"
                onClick={() => setIdx(i)}
                className="w-full cursor-pointer"
              />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={fileUrl(p.web_key ?? p.storage_key)}
                alt={p.original_filename}
                loading="lazy"
                onClick={() => setIdx(i)}
                className="w-full cursor-pointer"
              />
            )}
            <span className="data pointer-events-none absolute bottom-1 left-1.5 text-[10px] text-white/80 mix-blend-difference">
              {String(i + 1).padStart(2, "0")}
            </span>
          </figure>
        ))}
      </div>

      {idx !== null && photos[idx] && (
        <Lightbox
          items={photos}
          index={idx}
          onIndex={setIdx}
          onClose={() => setIdx(null)}
          allowDownloads={allowDownloads}
        />
      )}
    </>
  );
}
