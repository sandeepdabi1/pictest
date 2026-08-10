"use client";

import { useCallback, useEffect, useState } from "react";
import { Users, Sparkles, Pencil, Merge } from "lucide-react";
import { fileUrl } from "@/lib/media";

type Person = {
  id: string;
  label: string | null;
  display: string;
  face_count: number;
  photo_count: number;
  cover: { web_key: string | null; storage_key: string } | null;
};

/**
 * The guests in an event, grouped by face.
 *
 * This is the thing neither we nor the competition had: 685 face vectors become
 * "42 people", each with a thumbnail the photographer can put a name to. Naming
 * one turns face search into something deliverable — "everything with Priya in
 * it" — rather than a party trick a guest performs on themselves.
 *
 * Clustering errs toward splitting rather than merging, because two halves of
 * one guest are a click to join, whereas two guests fused together are tedious
 * to separate. Hence the merge control.
 */
export default function People({ eventId }: { eventId: string }) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [unclustered, setUnclustered] = useState(0);
  const [busy, setBusy] = useState(false);
  const [mergeFrom, setMergeFrom] = useState<Person | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/events/${eventId}/people`).catch(() => null);
    if (!res?.ok) return;
    const j = await res.json();
    setPeople(j.people ?? []);
    setUnclustered(j.unclustered ?? 0);
  }, [eventId]);

  useEffect(() => {
    load();
  }, [load]);

  async function runClustering() {
    setBusy(true);
    await fetch(`/api/events/${eventId}/people`, { method: "POST" }).catch(() => {});
    setBusy(false);
    load();
  }

  async function rename(p: Person) {
    const label = prompt("Name this person", p.label ?? "")?.trim();
    if (label === undefined) return;
    await fetch(`/api/events/${eventId}/people`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: p.id, label }),
    }).catch(() => {});
    load();
  }

  async function merge(into: Person) {
    if (!mergeFrom || mergeFrom.id === into.id) return setMergeFrom(null);
    await fetch(`/api/events/${eventId}/people`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: mergeFrom.id, mergeInto: into.id }),
    }).catch(() => {});
    setMergeFrom(null);
    load();
  }

  if (people === null) return null;

  return (
    <section className="panel space-y-4 p-5">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="flex items-center gap-2 font-display text-lg font-semibold tracking-tight">
          <Users className="h-4 w-4 text-mark" />
          People
        </h2>
        {people.length > 0 && (
          <span className="data text-xs text-muted">
            {people.length} {people.length === 1 ? "guest" : "guests"} recognised
            {unclustered > 0 && ` · ${unclustered} faces not yet grouped`}
          </span>
        )}
        <button onClick={runClustering} disabled={busy} className="btn btn-line ml-auto">
          <Sparkles className="h-4 w-4" />
          {busy ? "Grouping…" : people.length === 0 ? "Find people" : "Re-group"}
        </button>
      </div>

      {mergeFrom && (
        <p className="flex flex-wrap items-center gap-2 rounded-lg border border-mark/30 bg-mark/10 px-3 py-2 text-sm text-mark">
          <Merge className="h-4 w-4" />
          Pick who <strong>{mergeFrom.display}</strong> is the same person as.
          <button
            onClick={() => setMergeFrom(null)}
            className="data ml-auto text-xs uppercase tracking-wider hover:text-ink"
          >
            Cancel
          </button>
        </p>
      )}

      {people.length === 0 ? (
        <p className="text-sm text-muted">
          Nobody grouped yet. Run &ldquo;Find people&rdquo; once the photos have
          finished processing — it reads the faces already detected, so it costs
          nothing extra.
        </p>
      ) : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
          {people.map((p) => (
            <li key={p.id} className="space-y-1.5">
              <button
                onClick={() => (mergeFrom ? merge(p) : setMergeFrom(p))}
                title={mergeFrom ? `Merge ${mergeFrom.display} into ${p.display}` : "Merge with…"}
                className={`relative block aspect-square w-full overflow-hidden rounded-lg border transition ${
                  mergeFrom?.id === p.id
                    ? "border-mark ring-2 ring-mark"
                    : "border-line hover:border-mark/50"
                }`}
              >
                {p.cover ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={fileUrl(p.cover.web_key ?? p.cover.storage_key)}
                    alt={p.display}
                    loading="lazy"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span className="flex h-full w-full items-center justify-center bg-mark/[0.06]">
                    <Users className="h-5 w-5 text-mark/60" />
                  </span>
                )}
                <span className="data absolute bottom-1 right-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white backdrop-blur">
                  {p.photo_count}
                </span>
              </button>
              <button
                onClick={() => rename(p)}
                className="flex w-full items-center gap-1 text-left text-xs transition hover:text-mark"
                title="Name this person"
              >
                <span className={`truncate ${p.label ? "font-medium" : "text-muted"}`}>
                  {p.display}
                </span>
                <Pencil className="h-3 w-3 shrink-0 opacity-50" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
