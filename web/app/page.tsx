"use client";

import { useCallback, useEffect, useState } from "react";
import { motion } from "framer-motion";
import {
  Images,
  Plus,
  ArrowRight,
  FolderPlus,
  Archive,
  ArchiveRestore,
  Undo2,
} from "lucide-react";
import { useAuth } from "@/lib/useAuth";
import { fileUrl } from "@/lib/media";
import Landing from "@/components/Landing";

interface EventRow {
  id: string;
  name: string;
  privacy_type: string;
  allow_downloads: boolean;
  photo_count: number;
  created_at: string;
  cover_key: string | null;
  is_archived: boolean;
  cover_focal_x: number;
  cover_focal_y: number;
}

export default function Home() {
  const { user } = useAuth();
  const [events, setEvents] = useState<EventRow[]>([]);
  const [archivedCount, setArchivedCount] = useState(0);
  // Archived events are a separate view, not a filter over the same list — a
  // studio's finished weddings would otherwise bury the ones still in progress.
  const [showArchived, setShowArchived] = useState(false);
  const [name, setName] = useState("");
  const [allowDownloads, setAllowDownloads] = useState(false);
  const [loading, setLoading] = useState(false);
  const [archiving, setArchiving] = useState<string | null>(null);
  // The last archive/restore, so it can be taken back without hunting for the
  // event in the other view. Archiving is safe, but it does make an event
  // vanish from the list you're looking at, and that wants an obvious way back.
  const [lastAction, setLastAction] = useState<{ ev: EventRow; archived: boolean } | null>(null);

  const isPhotographer = user?.role === "photographer";

  const load = useCallback(async () => {
    const res = await fetch(`/api/events${showArchived ? "?archived=1" : ""}`);
    if (!res.ok) return;
    const json = await res.json();
    setEvents(json.events ?? []);
    setArchivedCount(json.archivedCount ?? 0);
  }, [showArchived]);

  useEffect(() => {
    if (isPhotographer) load();
  }, [isPhotographer, load]);

  /**
   * Archive or restore one event without leaving the dashboard.
   *
   * The card is dropped from the list optimistically — it belongs to the other
   * view now — and restored if the request fails, so a dead network doesn't
   * leave the screen claiming something that didn't happen.
   */
  async function toggleArchive(ev: EventRow) {
    const next = !ev.is_archived;
    setArchiving(ev.id);
    setEvents((list) => list.filter((e) => e.id !== ev.id));
    setArchivedCount((n) => Math.max(0, n + (next ? 1 : -1)));

    const res = await fetch(`/api/events/${ev.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ is_archived: next }),
    }).catch(() => null);
    setArchiving(null);

    if (!res?.ok) {
      setArchivedCount((n) => Math.max(0, n - (next ? 1 : -1)));
      load(); // put the card back the way the server sees it
      return;
    }
    setLastAction({ ev: { ...ev, is_archived: next }, archived: next });
  }

  async function undoLastAction() {
    if (!lastAction) return;
    const { ev } = lastAction;
    setLastAction(null);
    await fetch(`/api/events/${ev.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ is_archived: !ev.is_archived }),
    }).catch(() => {});
    load();
  }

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
        <div className="flex items-center gap-4">
          <span className="data flex items-center gap-2 text-sm text-muted">
            <Images className="h-4 w-4" />
            {events.length} {events.length === 1 ? "event" : "events"}
          </span>
          {(archivedCount > 0 || showArchived) && (
            <button
              onClick={() => {
                // The undo bar refers to the list you were just looking at.
                setLastAction(null);
                setShowArchived((v) => !v);
              }}
              className={`btn ${showArchived ? "btn-mark" : "btn-line"}`}
            >
              <Archive className="h-4 w-4" />
              {showArchived ? "Back to active" : `Archived · ${archivedCount}`}
            </button>
          )}
        </div>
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

      {lastAction && (
        <div className="panel flex flex-wrap items-center gap-3 p-4">
          <p className="text-sm text-muted">
            <span className="text-ink">{lastAction.ev.name}</span>{" "}
            {lastAction.archived ? "archived" : "restored to active events"}.
            {lastAction.archived && " Guest links keep working."}
          </p>
          <div className="ml-auto flex gap-2">
            <button onClick={undoLastAction} className="btn btn-line">
              <Undo2 className="h-4 w-4" />
              Undo
            </button>
            <button
              onClick={() => setLastAction(null)}
              className="data text-xs uppercase tracking-wider text-muted transition hover:text-ink"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {events.map((ev, i) => (
          <motion.li
            key={ev.id}
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1], delay: 0.1 + (i % 6) * 0.05 }}
            whileHover={{ y: -4 }}
            className="group/card relative"
          >
            {/* Archive / restore, as a sibling of the card link rather than a
                child — a <button> nested inside an <a> is invalid HTML and the
                click would fight the navigation. Sits above the cover on its
                own layer instead. */}
            <button
              onClick={() => toggleArchive(ev)}
              disabled={archiving === ev.id}
              title={ev.is_archived ? "Restore to active events" : "Archive this event"}
              aria-label={
                ev.is_archived ? `Restore ${ev.name}` : `Archive ${ev.name}`
              }
              className="data absolute left-3 top-3 z-10 inline-flex items-center gap-1.5 rounded-md bg-black/55 px-2 py-1 text-[11px] text-white opacity-0 backdrop-blur transition hover:bg-black/75 focus-visible:opacity-100 disabled:opacity-40 group-hover/card:opacity-100 max-sm:opacity-100"
            >
              {ev.is_archived ? (
                <>
                  <ArchiveRestore className="h-3 w-3" />
                  {archiving === ev.id ? "Restoring…" : "Restore"}
                </>
              ) : (
                <>
                  <Archive className="h-3 w-3" />
                  {archiving === ev.id ? "Archiving…" : "Archive"}
                </>
              )}
            </button>
            <a
              href={`/events/${ev.id}`}
              className="panel group flex h-full flex-col overflow-hidden p-0 transition-colors hover:border-mark/40"
            >
              {/* cover: the event's newest watermarked photo, or an amber
                  placeholder tile when it has no photos yet */}
              <div className="relative aspect-[16/10] overflow-hidden bg-paper-2">
                {ev.cover_key ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={fileUrl(ev.cover_key)}
                    alt=""
                    loading="lazy"
                    // The stored focal point decides what survives the 16:10
                    // crop — centre-cropping a portrait loses the faces.
                    style={{
                      objectPosition: `${(ev.cover_focal_x ?? 0.5) * 100}% ${
                        (ev.cover_focal_y ?? 0.5) * 100
                      }%`,
                    }}
                    className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center bg-mark/[0.06]">
                    <Images className="h-7 w-7 text-mark/70" />
                  </div>
                )}
                {/* legibility scrim + frame-count badge */}
                <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/50 to-transparent" />
                <span className="data absolute right-3 top-3 rounded-md bg-black/55 px-2 py-1 text-[11px] text-white backdrop-blur">
                  {ev.photo_count} {ev.photo_count === 1 ? "frame" : "frames"}
                </span>
              </div>

              <div className="flex flex-1 flex-col justify-between gap-4 p-5">
                <div>
                  <h3 className="font-display text-lg font-semibold leading-tight tracking-tight transition-colors group-hover:text-mark">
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
              </div>
            </a>
          </motion.li>
        ))}
        {events.length === 0 && (
          <li className="panel col-span-full flex flex-col items-center gap-3 p-14 text-center">
            <span className="flex h-12 w-12 items-center justify-center rounded-xl border border-line bg-mark/10 text-mark">
              {showArchived ? <Archive className="h-6 w-6" /> : <FolderPlus className="h-6 w-6" />}
            </span>
            <p className="font-display text-lg font-semibold">
              {showArchived ? "Nothing archived" : "No events yet"}
            </p>
            <p className="mx-auto max-w-sm text-sm leading-relaxed text-muted">
              {showArchived
                ? "Archive a finished event from its card to tuck it away here. Guest links keep working."
                : "Create your first event above — upload the take, share one QR, and let every guest find themselves."}
            </p>
          </li>
        )}
      </ul>
    </div>
  );
}
