"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/lib/useAuth";
import KeeperMark from "@/components/KeeperMark";

interface EventRow {
  id: string;
  name: string;
  privacy_type: string;
  allow_downloads: boolean;
  photo_count: number;
  created_at: string;
}

/* A decorative contact sheet for the hero: numbered frames, one keeper marked. */
const SHEET = ["21", "21A", "22", "22A", "23", "23A", "24", "24A", "25", "25A", "26", "26A"];

function ContactSheet() {
  return (
    <div className="panel p-3">
      <div className="mb-2.5 flex items-center justify-between">
        <span className="eyebrow">contact sheet / roll 06</span>
        <span className="eyebrow">36 exp.</span>
      </div>
      <div className="grid grid-cols-4 gap-1.5">
        {SHEET.map((n, i) => (
          <figure
            key={n}
            className="frame"
            style={{ backgroundColor: i % 3 === 1 ? "#e3dfd4" : "#eae8e1" }}
          >
            <span className="data absolute bottom-1 left-1.5 text-[10px] text-muted">{n}</span>
            {i === 5 && <KeeperMark label="match .97" />}
          </figure>
        ))}
      </div>
    </div>
  );
}

export default function Home() {
  const { user, loading: authLoading } = useAuth();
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

  if (authLoading) return <p className="eyebrow">developing…</p>;

  /* ---- Logged-out / guest landing: the thesis ---------------------------- */
  if (!isPhotographer) {
    return (
      <div className="space-y-16">
        <section className="grid items-center gap-10 lg:grid-cols-[1.1fr_0.9fr]">
          <div className="space-y-7">
            <span className="eyebrow">Face-match photo delivery · Est. 2026</span>
            <h1 className="font-display text-5xl leading-[0.98] tracking-tight sm:text-6xl">
              Every guest,
              <br />
              every photo
              <br />
              <span className="italic">they&apos;re in.</span>
            </h1>
            <p className="max-w-md text-lg leading-relaxed text-ink/75">
              Photographers upload the take once. Each guest snaps a selfie and the
              contact sheet marks their keepers — no scrolling ten thousand frames to
              find a face.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <a href="/register" className="btn btn-mark">
                Start an event
              </a>
              <a href="/login" className="btn btn-line">
                Log in
              </a>
            </div>
            <p className="eyebrow pt-1">
              A guest? Open the link your photographer sent you.
            </p>
          </div>

          <ContactSheet />
        </section>

        {/* A genuine sequence — a shoot's path from camera to keepers. */}
        <section className="rule pt-10">
          <div className="grid gap-8 sm:grid-cols-3">
            {[
              ["01", "Upload the take", "Drag in the full album — folders and all. Faces are indexed on ingest."],
              ["02", "Share one QR", "Each event gets a QR and a link. Print it, project it, text it."],
              ["03", "Guests mark keepers", "A selfie pulls every frame they appear in. They mark the ones to print."],
            ].map(([no, title, body]) => (
              <div key={no} className="space-y-2">
                <span className="data text-mark">{no}</span>
                <h3 className="font-display text-xl">{title}</h3>
                <p className="text-sm leading-relaxed text-muted">{body}</p>
              </div>
            ))}
          </div>
        </section>
      </div>
    );
  }

  /* ---- Photographer dashboard -------------------------------------------- */
  return (
    <div className="space-y-12">
      <section className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-2">
          <span className="eyebrow">Your studio</span>
          <h1 className="font-display text-4xl tracking-tight">Events</h1>
        </div>
        <span className="data text-sm text-muted">
          {events.length} {events.length === 1 ? "roll" : "rolls"} on file
        </span>
      </section>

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

      <ul className="grid gap-px overflow-hidden border border-line bg-line sm:grid-cols-2 lg:grid-cols-3">
        {events.map((ev, i) => (
          <li key={ev.id}>
            <a
              href={`/events/${ev.id}`}
              className="group flex h-full flex-col justify-between gap-6 bg-paper p-5 transition hover:bg-paper-2"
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
                <h3 className="font-display text-xl leading-tight tracking-tight group-hover:text-mark">
                  {ev.name}
                </h3>
                <p className="eyebrow mt-2">
                  {ev.privacy_type.replace("_", " ")} · downloads {ev.allow_downloads ? "on" : "off"}
                </p>
              </div>
            </a>
          </li>
        ))}
        {events.length === 0 && (
          <li className="bg-paper p-8 text-sm text-muted">
            No events yet — create your first roll above.
          </li>
        )}
      </ul>
    </div>
  );
}
