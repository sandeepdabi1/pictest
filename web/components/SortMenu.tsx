"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUpDown, Check } from "lucide-react";
import { SORT_STRATEGIES, SORT_LABELS, type SortStrategy } from "@/lib/gallery";

/**
 * Photo order picker.
 *
 * Two scopes, which is the whole reason this isn't a plain <select>:
 *   - the event's own order, which is what guests see;
 *   - "remember for all my events", the photographer's personal override.
 *
 * Capture order is offered even for galleries with no EXIF anywhere — those
 * files fall back to upload time, so the option never produces an empty or
 * scrambled gallery, it just stops differing from the upload sort.
 */
export default function SortMenu({
  value,
  userDefault,
  onChange,
  onUserDefaultChange,
}: {
  value: SortStrategy;
  /** The photographer's saved preference, or null when following each event. */
  userDefault?: SortStrategy | null;
  onChange: (next: SortStrategy) => void;
  onUserDefaultChange?: (next: SortStrategy | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onEsc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onEsc);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onEsc);
    };
  }, [open]);

  const pinned = userDefault !== undefined && userDefault !== null;

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className="btn btn-line"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <ArrowUpDown className="h-4 w-4" />
        {SORT_LABELS[value]}
      </button>

      {open && (
        <div
          role="menu"
          className="panel absolute right-0 z-30 mt-2 w-64 overflow-hidden p-1 shadow-2xl"
        >
          {SORT_STRATEGIES.map((s) => (
            <button
              key={s}
              role="menuitem"
              onClick={() => {
                onChange(s);
                setOpen(false);
              }}
              className={`flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm transition ${
                s === value ? "bg-mark/10 text-mark" : "text-ink/80 hover:bg-white/[0.05]"
              }`}
            >
              <Check className={`h-3.5 w-3.5 ${s === value ? "opacity-100" : "opacity-0"}`} />
              {SORT_LABELS[s]}
            </button>
          ))}

          {onUserDefaultChange && (
            <label className="mt-1 flex cursor-pointer items-start gap-2 border-t border-line px-3 py-2.5 text-xs text-muted">
              <input
                type="checkbox"
                checked={pinned}
                onChange={(e) => onUserDefaultChange(e.target.checked ? value : null)}
                className="mt-0.5 h-3.5 w-3.5 accent-mark"
              />
              <span>
                Use this order in all my events
                <span className="mt-0.5 block text-[11px] opacity-70">
                  Guests still see each event&apos;s own order.
                </span>
              </span>
            </label>
          )}
        </div>
      )}
    </div>
  );
}
