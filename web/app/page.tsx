"use client";

import { useEffect, useState } from "react";

interface EventRow {
  id: string;
  name: string;
  privacy_type: string;
  allow_downloads: boolean;
  photo_count: number;
  created_at: string;
}

export default function Home() {
  const [events, setEvents] = useState<EventRow[]>([]);
  const [name, setName] = useState("");
  const [allowDownloads, setAllowDownloads] = useState(false);
  const [loading, setLoading] = useState(false);

  async function load() {
    const res = await fetch("/api/events");
    setEvents(await res.json());
  }
  useEffect(() => {
    load();
  }, []);

  async function createEvent(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setLoading(true);
    await fetch("/api/events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, allow_downloads: allowDownloads }),
    });
    setName("");
    setAllowDownloads(false);
    setLoading(false);
    load();
  }

  return (
    <div className="space-y-10">
      <section>
        <h1 className="text-3xl font-bold tracking-tight">Events</h1>
        <p className="mt-1 text-white/60">
          Create an event, upload the album, then share the selfie link with guests.
        </p>
      </section>

      <form
        onSubmit={createEvent}
        className="flex flex-wrap items-end gap-4 rounded-xl border border-white/10 bg-white/5 p-5"
      >
        <label className="flex-1 min-w-60 text-sm">
          <span className="mb-1 block text-white/70">Event name</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Sharma Wedding 2026"
            className="w-full rounded-lg border border-white/15 bg-black/30 px-3 py-2 outline-none focus:border-white/40"
          />
        </label>
        <label className="flex items-center gap-2 text-sm text-white/70">
          <input
            type="checkbox"
            checked={allowDownloads}
            onChange={(e) => setAllowDownloads(e.target.checked)}
          />
          Allow downloads
        </label>
        <button
          disabled={loading}
          className="rounded-lg bg-indigo-500 px-5 py-2 font-medium text-white hover:bg-indigo-400 disabled:opacity-50"
        >
          {loading ? "Creating…" : "Create event"}
        </button>
      </form>

      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {events.map((ev) => (
          <li key={ev.id}>
            <a
              href={`/events/${ev.id}`}
              className="block rounded-xl border border-white/10 bg-white/5 p-5 transition hover:border-white/30 hover:bg-white/10"
            >
              <div className="flex items-center justify-between">
                <h3 className="font-semibold">{ev.name}</h3>
                <span className="rounded-full bg-white/10 px-2 py-0.5 text-xs text-white/70">
                  {ev.photo_count} photos
                </span>
              </div>
              <p className="mt-2 text-sm text-white/50">
                {ev.privacy_type} · downloads {ev.allow_downloads ? "on" : "off"}
              </p>
            </a>
          </li>
        ))}
        {events.length === 0 && (
          <li className="text-white/40">No events yet — create one above.</li>
        )}
      </ul>
    </div>
  );
}
