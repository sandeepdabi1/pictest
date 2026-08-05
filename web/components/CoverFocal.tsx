"use client";

import { useState } from "react";
import { Crosshair } from "lucide-react";
import { fileUrl } from "@/lib/media";

/**
 * Cover crop anchor.
 *
 * An event card is 16:10 but the cover behind it is usually 3:2 or 2:3, so
 * something always gets cut. Centre-cropping a wedding portrait reliably
 * removes the couple's heads. Clicking the preview stores where the crop should
 * hold on to, as a normalised 0..1 pair fed straight to object-position.
 *
 * The preview is deliberately the same aspect ratio as the dashboard card, so
 * what the photographer lines up here is exactly what ships.
 */
export default function CoverFocal({
  coverKey,
  focalX,
  focalY,
  onChange,
}: {
  coverKey: string | null;
  focalX: number;
  focalY: number;
  onChange: (x: number, y: number) => void;
}) {
  const [pos, setPos] = useState({ x: focalX, y: focalY });

  if (!coverKey) {
    return (
      <p className="text-sm text-muted">
        Upload a photo first — then pick which part of the cover stays in frame.
      </p>
    );
  }

  function pick(e: React.MouseEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
    const y = Math.min(1, Math.max(0, (e.clientY - box.top) / box.height));
    const next = { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 };
    setPos(next);
    onChange(next.x, next.y);
  }

  return (
    <div className="space-y-2">
      <div
        onClick={pick}
        className="relative aspect-[16/10] w-full cursor-crosshair overflow-hidden rounded-lg border border-line bg-paper-2"
        title="Click the part of the photo that should always stay in frame"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={fileUrl(coverKey)}
          alt="Event cover"
          className="cover-img"
          style={{ objectPosition: `${pos.x * 100}% ${pos.y * 100}%` }}
        />
        <span
          className="pointer-events-none absolute z-[2] -translate-x-1/2 -translate-y-1/2 text-mark drop-shadow-[0_0_4px_rgba(0,0,0,0.9)]"
          style={{ left: `${pos.x * 100}%`, top: `${pos.y * 100}%` }}
        >
          <Crosshair className="h-6 w-6" />
        </span>
      </div>
      <p className="eyebrow">
        Click to set the anchor · {Math.round(pos.x * 100)}% / {Math.round(pos.y * 100)}%
      </p>
    </div>
  );
}
