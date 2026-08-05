"use client";

import { useEffect, useState } from "react";
import { X, FolderInput, ArrowRight } from "lucide-react";

type TargetEvent = { id: string; name: string; photo_count: number; is_archived: boolean };

/**
 * Move a folder — and every photo in it — into another of the photographer's
 * events. The usual reason is a folder that was uploaded to the wrong gallery,
 * or a "Highlights" set being split out into its own event for the client.
 *
 * Deliberately explicit about the consequences before the button is pressed:
 * this moves real photos out of the gallery the couple may already be looking
 * at, and it's not one click to undo.
 */
export default function FolderTransfer({
  eventId,
  folderId,
  folderName,
  photoCount,
  onDone,
  onClose,
}: {
  eventId: string;
  folderId: string;
  folderName: string;
  photoCount: number;
  onDone: () => void;
  onClose: () => void;
}) {
  const [events, setEvents] = useState<TargetEvent[] | null>(null);
  const [targetId, setTargetId] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Both lists: a folder is just as likely to belong in a wrapped-up event as
  // an active one, and hiding archived targets would silently drop the option.
  useEffect(() => {
    let live = true;
    Promise.all([
      fetch("/api/events").then((r) => (r.ok ? r.json() : { events: [] })),
      fetch("/api/events?archived=1").then((r) => (r.ok ? r.json() : { events: [] })),
    ])
      .then(([active, archived]) => {
        if (!live) return;
        const all: TargetEvent[] = [...(active.events ?? []), ...(archived.events ?? [])];
        setEvents(all.filter((e) => e.id !== eventId));
      })
      .catch(() => live && setEvents([]));
    return () => {
      live = false;
    };
  }, [eventId]);

  async function transfer() {
    if (!targetId) return;
    setBusy(true);
    setError("");
    const res = await fetch(`/api/events/${eventId}/folders/${folderId}/transfer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetEventId: targetId }),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      const json = await res?.json().catch(() => ({}));
      setError(json?.error ?? "Couldn't move the folder. Try again.");
      return;
    }
    onDone();
  }

  const target = events?.find((e) => e.id === targetId);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="panel w-full max-w-md space-y-6 p-7"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Move folder to another event"
      >
        <div className="flex items-start justify-between gap-4">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-line bg-mark/10 text-mark">
            <FolderInput className="h-5 w-5" />
          </span>
          <button onClick={onClose} aria-label="Close" className="text-muted hover:text-ink">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-2">
          <h2 className="font-display text-xl font-semibold tracking-tight">Move folder</h2>
          <p className="text-sm leading-relaxed text-muted">
            <span className="text-ink">{folderName}</span> and its {photoCount}{" "}
            {photoCount === 1 ? "photo" : "photos"} will leave this event and appear
            in the one you pick. Guests of this event will stop seeing them.
          </p>
        </div>

        <label className="block">
          <span className="label">Move to</span>
          {events === null ? (
            <p className="eyebrow py-2">loading events…</p>
          ) : events.length === 0 ? (
            <p className="py-2 text-sm text-muted">
              You don&apos;t have another event to move this into yet.
            </p>
          ) : (
            <select
              value={targetId}
              onChange={(e) => setTargetId(e.target.value)}
              className="field"
            >
              <option value="">Choose an event…</option>
              {events.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                  {e.is_archived ? " (archived)" : ""} · {e.photo_count}
                </option>
              ))}
            </select>
          )}
        </label>

        {target && (
          <p className="data flex items-center justify-center gap-2 rounded-lg border border-line bg-white/[0.03] px-3 py-2.5 text-xs">
            <span className="text-muted">{folderName}</span>
            <ArrowRight className="h-3.5 w-3.5 text-mark" />
            <span className="text-ink">{target.name}</span>
          </p>
        )}

        {error && <p className="text-sm text-mark">{error}</p>}

        <div className="flex gap-2">
          <button onClick={onClose} className="btn btn-line flex-1">
            Cancel
          </button>
          <button
            onClick={transfer}
            disabled={busy || !targetId}
            className="btn btn-mark flex-1"
          >
            {busy ? "Moving…" : "Move folder"}
          </button>
        </div>
      </div>
    </div>
  );
}
