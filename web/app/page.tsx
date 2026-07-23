"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/lib/useAuth";
import Landing from "@/components/Landing";
import Reveal from "@/components/Reveal";

interface EventRow {
  id: string;
  name: string;
  privacy_type: string;
  allow_downloads: boolean;
  photo_count: number;
  created_at: string;
}

export default function Home() {
  const { user } = useAuth();
  const [events, setEvents] = useState<EventRow[]>([]);
  const [name, setName] = useState("");
  const [allowDownloads, setAllowDownloads] = useState(false);
  const [loading, setLoading] = useState(false);

  const isPhotographer = user?.role === "photographer";

  async function load() {
    const res = await fetch("/api/events");
    if (res.ok) setEvents(await res.json());
  }
  useEffect(() => {
    if (isPhotographer) load();
  }, [isPhotographer]);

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

  /* ---- Logged-out / guest landing (also shown while auth resolves, so
     first-time visitors get the marketing page instantly, no flash) ------- */
  if (!isPhotographer) return <Landing />;

  /* ---- Photographer dashboard -------------------------------------------- */
  return (
    <div className="space-y-12">
      <Reveal>
        <section className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-2">
            <span className="eyebrow">Your studio</span>
            <h1 className="display-2 tracking-tight">Events</h1>
          </div>
          <span className="data text-sm text-muted">
            {events.length} {events.length === 1 ? "roll" : "rolls"} on file
          </span>
        </section>
      </Reveal>

      <Reveal delay={60}>
        <form onSubmit={createEvent} className="panel flex flex-wrap items-end gap-5 p-5">
          <label className="min-w-60 flex-1">
            <span className="label">Event name</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Sharma Wedding 2026"
              className="field"
            />
          </label>
          <label className="flex items-center gap-2 pb-2 text-sm text-ink/80">
            <input
              type="checkbox"
              checked={allowDownloads}
              onChange={(e) => setAllowDownloads(e.target.checked)}
              className="accent-[var(--color-mark)]"
            />
            Allow downloads
          </label>
          <button disabled={loading} className="btn btn-mark">
            {loading ? "Creating…" : "Create event"}
          </button>
        </form>
      </Reveal>

      <Reveal delay={120}>
        <ul className="grid gap-px overflow-hidden border border-line bg-line sm:grid-cols-2 lg:grid-cols-3">
          {events.map((ev, i) => (
            <li key={ev.id}>
              <a
                href={`/events/${ev.id}`}
                className="group relative flex h-full flex-col justify-between gap-8 bg-paper p-6 transition hover:bg-paper-2"
              >
                <div className="flex items-start justify-between gap-3">
                  <span className="data text-xs text-muted">
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  <span className="data text-xs text-muted">
                    {ev.photo_count} {ev.photo_count === 1 ? "frame" : "frames"}
                  </span>
                </div>
                <div>
                  <h3 className="font-display text-xl leading-tight tracking-tight transition-colors group-hover:text-mark">
                    {ev.name}
                  </h3>
                  <p className="eyebrow mt-2">
                    {ev.privacy_type.replace("_", " ")} · downloads {ev.allow_downloads ? "on" : "off"}
                  </p>
                </div>
                <span
                  aria-hidden
                  className="data absolute right-6 top-1/2 -translate-y-1/2 text-mark opacity-0 transition-all duration-200 group-hover:translate-x-1 group-hover:opacity-100"
                >
                  →
                </span>
              </a>
            </li>
          ))}
          {events.length === 0 && (
            <li className="col-span-full bg-paper p-12 text-center">
              <p className="eyebrow">No rolls on file</p>
              <p className="mx-auto mt-3 max-w-sm text-sm leading-relaxed text-muted">
                Create your first event above — upload the take, share one QR, and
                let every guest find themselves.
              </p>
            </li>
          )}
        </ul>
      </Reveal>
    </div>
  );
}
