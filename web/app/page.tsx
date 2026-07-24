"use client";

import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { Images, Plus, ArrowRight, FolderPlus } from "lucide-react";
import { useAuth } from "@/lib/useAuth";
import Landing from "@/components/Landing";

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
      <motion.section
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
        className="flex flex-wrap items-end justify-between gap-4"
      >
        <div className="space-y-2">
          <span className="eyebrow text-mark">Your studio</span>
          <h1 className="font-display text-[clamp(2rem,5vw,3.25rem)] font-semibold tracking-tight">
            Events
          </h1>
        </div>
        <span className="data flex items-center gap-2 text-sm text-muted">
          <Images className="h-4 w-4" />
          {events.length} {events.length === 1 ? "event" : "events"}
        </span>
      </motion.section>

      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1], delay: 0.06 }}
      >
        <form onSubmit={createEvent} className="panel flex flex-wrap items-end gap-5 p-6">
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
            <Plus className="h-4 w-4" />
            {loading ? "Creating…" : "Create event"}
          </button>
        </form>
      </motion.div>

      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {events.map((ev, i) => (
          <motion.li
            key={ev.id}
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1], delay: 0.1 + (i % 6) * 0.05 }}
            whileHover={{ y: -4 }}
          >
            <a
              href={`/events/${ev.id}`}
              className="panel group flex h-full flex-col justify-between gap-8 p-6 transition-colors hover:border-mark/40"
            >
              <div className="flex items-start justify-between gap-3">
                <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-mark/10 text-mark transition-colors group-hover:bg-mark group-hover:text-[#0c0c0f]">
                  <Images className="h-4 w-4" />
                </span>
                <span className="data text-xs text-muted">
                  {ev.photo_count} {ev.photo_count === 1 ? "frame" : "frames"}
                </span>
              </div>
              <div>
                <h3 className="font-display text-xl font-semibold leading-tight tracking-tight transition-colors group-hover:text-mark">
                  {ev.name}
                </h3>
                <p className="eyebrow mt-2">
                  {ev.privacy_type.replace("_", " ")} · downloads {ev.allow_downloads ? "on" : "off"}
                </p>
              </div>
              <span className="flex items-center gap-1.5 text-sm text-muted transition-colors group-hover:text-ink">
                Open event
                <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-1" />
              </span>
            </a>
          </motion.li>
        ))}
        {events.length === 0 && (
          <li className="panel col-span-full flex flex-col items-center gap-3 p-14 text-center">
            <span className="flex h-12 w-12 items-center justify-center rounded-xl border border-line bg-mark/10 text-mark">
              <FolderPlus className="h-6 w-6" />
            </span>
            <p className="font-display text-lg font-semibold">No events yet</p>
            <p className="mx-auto max-w-sm text-sm leading-relaxed text-muted">
              Create your first event above — upload the take, share one QR, and
              let every guest find themselves.
            </p>
          </li>
        )}
      </ul>
    </div>
  );
}
