"use client";

import { use, useState } from "react";

interface Match {
  photo_id: string;
  original_filename: string;
  web_key: string | null;
  storage_key: string;
  distance: number;
}

export default function FindPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [allowDownloads, setAllowDownloads] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function search(file: File | null) {
    if (!file) return;
    setBusy(true);
    setError("");
    setMatches(null);
    const form = new FormData();
    form.append("eventId", id);
    form.append("selfie", file);
    const res = await fetch("/api/match", { method: "POST", body: form });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(json.error ?? "Something went wrong");
    } else {
      setMatches(json.matches);
      setAllowDownloads(json.allow_downloads);
    }
    setBusy(false);
  }

  return (
    <div className="space-y-8">
      <div>
        <a href={`/events/${id}`} className="text-sm text-white/50 hover:text-white">
          ← back to event
        </a>
        <h1 className="text-2xl font-bold">Find my photos</h1>
        <p className="text-sm text-white/50">
          Upload a clear selfie. We&apos;ll match your face against this event&apos;s album.
        </p>
      </div>

      <label className="inline-flex cursor-pointer items-center gap-3 rounded-xl border border-dashed border-white/20 bg-white/5 px-6 py-5 hover:border-white/40">
        <input
          type="file"
          accept="image/*"
          capture="user"
          className="hidden"
          onChange={(e) => search(e.target.files?.[0] ?? null)}
        />
        <span className="text-2xl">🤳</span>
        <span className="text-sm text-white/80">
          {busy ? "Matching…" : "Take / choose a selfie"}
        </span>
      </label>

      {error && <p className="text-rose-400">{error}</p>}

      {matches && (
        <div>
          <h2 className="mb-3 text-lg font-semibold">
            {matches.length} photo{matches.length === 1 ? "" : "s"} found
          </h2>
          <div
            className={`grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 ${
              allowDownloads ? "" : "no-save"
            }`}
            onContextMenu={(e) => !allowDownloads && e.preventDefault()}
          >
            {matches.map((m) => (
              <figure
                key={m.photo_id}
                className="overflow-hidden rounded-lg border border-white/10 bg-white/5"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={`/api/file/${m.web_key ?? m.storage_key}`}
                  alt={m.original_filename}
                  className="aspect-square w-full object-cover"
                  loading="lazy"
                />
                <figcaption className="px-2 py-1 text-xs text-white/40">
                  match {(1 - m.distance).toFixed(2)}
                </figcaption>
              </figure>
            ))}
            {matches.length === 0 && (
              <p className="col-span-full text-white/40">
                No matches — try a clearer, front-facing selfie.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
