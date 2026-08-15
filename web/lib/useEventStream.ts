"use client";

import { useEffect, useRef, useState } from "react";

export type EventProgress = {
  pending: number;
  processing: number;
  ready: number;
  failed: number;
  total: number;
  indexed: number;
  imports: {
    id: string;
    status: string;
    total_files: number;
    imported: number;
    failed: number;
    skipped: number;
  }[];
};

/**
 * Subscribe to an event's live processing progress.
 *
 * `onSettle` fires when the server reports nothing left in flight — the cue to
 * refetch the gallery once, rather than polling it continuously to find out.
 *
 * Pass `active: false` to close the connection: a gallery in the background
 * should not hold a serverless function open.
 */
export function useEventStream(
  eventId: string,
  opts: { active?: boolean; onSettle?: () => void; onProgress?: (p: EventProgress) => void } = {},
): EventProgress | null {
  const { active = true } = opts;
  const [progress, setProgress] = useState<EventProgress | null>(null);

  // Held in refs so a caller passing inline closures — which is every caller —
  // doesn't tear down and re-open the connection on every render.
  const onSettle = useRef(opts.onSettle);
  const onProgress = useRef(opts.onProgress);
  onSettle.current = opts.onSettle;
  onProgress.current = opts.onProgress;

  useEffect(() => {
    if (!active || !eventId) return;

    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    // Backoff across reconnects. The server closes the stream deliberately when
    // an event goes idle, and EventSource treats that exactly like a crash — so
    // without a growing delay an idle gallery would reopen a function every
    // couple of seconds, forever.
    let delay = 1000;

    const open = () => {
      if (stopped) return;
      es = new EventSource(`/api/events/${eventId}/stream`);

      es.addEventListener("progress", (e) => {
        delay = 1000; // a good frame resets the backoff
        const p = JSON.parse((e as MessageEvent).data) as EventProgress;
        setProgress(p);
        onProgress.current?.(p);
      });

      es.addEventListener("idle", (e) => {
        const p = JSON.parse((e as MessageEvent).data) as EventProgress;
        setProgress(p);
        onSettle.current?.();
        // Everything has finished. Close deliberately and stay closed —
        // reopening would immediately be told "idle" again.
        stopped = true;
        es?.close();
      });

      // A planned handover before the function's time limit. Reconnect at once
      // rather than backing off, so progress doesn't visibly stall.
      es.addEventListener("reconnect", () => {
        es?.close();
        if (!stopped) open();
      });

      es.onerror = () => {
        es?.close();
        if (stopped) return;
        retry = setTimeout(open, delay);
        delay = Math.min(30_000, delay * 2);
      };
    };

    open();
    return () => {
      stopped = true;
      if (retry) clearTimeout(retry);
      es?.close();
    };
  }, [eventId, active]);

  return progress;
}
