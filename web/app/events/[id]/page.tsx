"use client";

import { use, useCallback, useEffect, useRef, useState } from "react";

interface Photo {
  id: string;
  original_filename: string;
  relative_path: string | null;
  storage_key: string;
  web_key: string | null;
  indexed: boolean;
}
interface EventData {
  event: { id: string; name: string; allow_downloads: boolean; privacy_type: string };
  photos: Photo[];
}

export default function EventPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [data, setData] = useState<EventData | null>(null);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const dirRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/events/${id}`);
    if (res.ok) setData(await res.json());
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  async function upload(files: FileList | null) {
    if (!files || files.length === 0) return;
    setUploading(true);
    const form = new FormData();
    form.append("eventId", id);
    Array.from(files).forEach((f) => {
      form.append("files", f);
      // webkitRelativePath preserves nested folder structure (one-shot uploader).
      form.append("paths", (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name);
    });
    setProgress(`Uploading ${files.length} file(s) & indexing faces…`);
    const res = await fetch("/api/upload", { method: "POST", body: form });
    const json = await res.json().catch(() => ({}));
    setProgress(res.ok ? `Done: ${json.uploaded} uploaded.` : `Error: ${json.error}`);
    setUploading(false);
    load();
  }

  if (!data) return <p className="text-white/50">Loading…</p>;
  const { event, photos } = data;
  const findUrl = `/events/${id}/find`;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <a href="/" className="text-sm text-white/50 hover:text-white">← all events</a>
          <h1 className="text-2xl font-bold">{event.name}</h1>
          <p className="text-sm text-white/50">
            {photos.length} photos · downloads {event.allow_downloads ? "on" : "off"}
          </p>
        </div>
        <div className="flex gap-2">
          <a
            href={findUrl}
            className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-400"
          >
            🤳 Find my photos
          </a>
          <a
            href={`/api/selections?event_id=${id}&format=txt`}
            className="rounded-lg border border-white/15 px-4 py-2 text-sm text-white/80 hover:bg-white/10"
          >
            ⬇ Export selections
          </a>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-white/10 bg-white/5 p-5">
        <input
          ref={fileRef}
          type="file"
          multiple
          accept="image/*"
          className="hidden"
          onChange={(e) => upload(e.target.files)}
        />
        {/* webkitdirectory enables one-shot nested-folder upload */}
        <input
          ref={dirRef}
          type="file"
          multiple
          className="hidden"
          // @ts-expect-error non-standard but widely supported
          webkitdirectory=""
          directory=""
          onChange={(e) => upload(e.target.files)}
        />
        <button
          onClick={() => fileRef.current?.click()}
          disabled={uploading}
          className="rounded-lg bg-indigo-500 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-400 disabled:opacity-50"
        >
          Upload photos
        </button>
        <button
          onClick={() => dirRef.current?.click()}
          disabled={uploading}
          className="rounded-lg border border-white/15 px-4 py-2 text-sm text-white/80 hover:bg-white/10 disabled:opacity-50"
        >
          Upload a folder (one-shot)
        </button>
        {progress && <span className="text-sm text-white/60">{progress}</span>}
      </div>

      <div
        className={`grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 ${
          event.allow_downloads ? "" : "no-save"
        }`}
        onContextMenu={(e) => !event.allow_downloads && e.preventDefault()}
      >
        {photos.map((p) => (
          <figure
            key={p.id}
            className="overflow-hidden rounded-lg border border-white/10 bg-white/5"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`/api/file/${p.web_key ?? p.storage_key}`}
              alt={p.original_filename}
              className="aspect-square w-full object-cover"
              loading="lazy"
            />
            <figcaption className="truncate px-2 py-1 text-xs text-white/50">
              {p.relative_path ?? p.original_filename}
              {!p.indexed && <span className="ml-1 text-amber-400">· no faces</span>}
            </figcaption>
          </figure>
        ))}
        {photos.length === 0 && (
          <p className="col-span-full text-white/40">No photos yet — upload some above.</p>
        )}
      </div>
    </div>
  );
}
