"use client";

import { useCallback, useEffect, useState } from "react";
import { Inbox, Check, X } from "lucide-react";
import { fileUrl } from "@/lib/media";

type RequestRow = {
  id: string;
  photo_id: string;
  requester_label: string | null;
  reason: string | null;
  status: string;
  created_at: string;
  original_filename: string;
  web_key: string | null;
  storage_key: string;
};

/**
 * The photographer's removal queue.
 *
 * Approving puts the photo in the trash rather than destroying it — a guest's
 * request is a good reason to take something down, and a bad reason to make it
 * unrecoverable. Anything approved by mistake comes back from the Trash tab.
 *
 * Only rendered when there is something pending, so it stays out of the way on
 * the overwhelming majority of events that never receive one.
 */
export default function RemovalRequests({
  eventId,
  onResolved,
}: {
  eventId: string;
  onResolved: () => void;
}) {
  const [rows, setRows] = useState<RequestRow[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`/api/events/${eventId}/delete-requests?status=pending`).catch(
      () => null,
    );
    if (!res?.ok) return;
    const json = await res.json();
    setRows(json.requests ?? []);
  }, [eventId]);

  useEffect(() => {
    load();
  }, [load]);

  async function decide(ids: string[], decision: "approve" | "reject") {
    if (ids.length === 0) return;
    setBusy(true);
    await fetch(`/api/events/${eventId}/delete-requests`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids, decision }),
    }).catch(() => {});
    setBusy(false);
    await load();
    onResolved();
  }

  if (rows.length === 0) return null;

  return (
    <section id="removal-requests" className="panel space-y-4 p-5">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="flex items-center gap-2 font-display text-lg font-semibold tracking-tight">
          <Inbox className="h-4 w-4 text-mark" />
          Removal requests
        </h2>
        <span className="data text-xs text-muted">
          {rows.length} waiting · approving moves the photo to Trash, not out of existence
        </span>
        {rows.length > 1 && (
          <button
            onClick={() => decide(rows.map((r) => r.id), "reject")}
            disabled={busy}
            className="btn btn-line ml-auto"
          >
            Decline all
          </button>
        )}
      </div>

      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {rows.map((r) => (
          <li key={r.id} className="flex gap-3 rounded-lg border border-line p-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={fileUrl(r.web_key ?? r.storage_key)}
              alt={r.original_filename}
              className="h-20 w-20 shrink-0 rounded-md object-cover"
              loading="lazy"
            />
            <div className="flex min-w-0 flex-1 flex-col justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">
                  {r.requester_label || "A guest"}
                </p>
                <p className="truncate text-xs text-muted">{r.original_filename}</p>
                {r.reason && (
                  <p className="mt-1 line-clamp-2 text-xs italic text-ink/70">
                    &ldquo;{r.reason}&rdquo;
                  </p>
                )}
              </div>
              <div className="flex gap-1.5">
                <button
                  onClick={() => decide([r.id], "approve")}
                  disabled={busy}
                  className="btn btn-mark px-2.5 py-1.5 text-xs"
                >
                  <Check className="h-3.5 w-3.5" />
                  Remove
                </button>
                <button
                  onClick={() => decide([r.id], "reject")}
                  disabled={busy}
                  className="btn btn-line px-2.5 py-1.5 text-xs"
                >
                  <X className="h-3.5 w-3.5" />
                  Keep
                </button>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
