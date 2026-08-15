"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Copy, Check, Trash2, Terminal } from "lucide-react";

type Token = {
  id: string;
  name: string;
  token_hint: string;
  event_id: string | null;
  last_used_at: string | null;
  created_at: string;
};

type EventOption = { id: string; name: string };

/**
 * API tokens for the desktop watch folder.
 *
 * The plaintext token appears exactly once, right after minting, and is
 * unrecoverable afterwards — only its hash is stored. That is worth the
 * inconvenience: a stolen database then yields no working credentials.
 */
export default function TokensPage() {
  const [tokens, setTokens] = useState<Token[]>([]);
  const [events, setEvents] = useState<EventOption[]>([]);
  const [name, setName] = useState("Desktop watcher");
  const [eventId, setEventId] = useState("");
  const [minted, setMinted] = useState<{ token: string; eventId: string | null } | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [t, e] = await Promise.all([
      fetch("/api/tokens").then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch("/api/events").then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]);
    if (t) setTokens(t.tokens ?? []);
    if (e) setEvents(e.events ?? []);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function create() {
    setBusy(true);
    const res = await fetch("/api/tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, eventId: eventId || null }),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return;
    const j = await res.json();
    setMinted({ token: j.token, eventId: j.eventId });
    setCopied(false);
    load();
  }

  async function revoke(id: string) {
    if (!confirm("Revoke this token? Anything using it stops working immediately.")) return;
    await fetch("/api/tokens", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    }).catch(() => {});
    load();
  }

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const command = minted
    ? `node watch.mjs \\\n  --dir   ~/Pictures/Capture \\\n  --event ${minted.eventId ?? "<eventId>"} \\\n  --token ${minted.token} \\\n  --url   ${origin}`
    : "";

  return (
    <main className="mx-auto max-w-2xl space-y-8 p-6">
      <div className="flex items-center gap-3">
        <a href="/events" className="text-muted hover:text-ink" aria-label="Back">
          <ArrowLeft size={18} />
        </a>
        <h1 className="text-xl font-semibold">API tokens</h1>
      </div>

      <p className="text-sm text-muted">
        A token lets the desktop watch folder upload without a browser — tether the camera
        at the reception and photos land in the gallery within seconds of being shot.
      </p>

      <section className="space-y-3 border border-line bg-paper-2 p-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="text-xs text-muted">Name</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full border border-line bg-paper px-3 py-2 text-sm"
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs text-muted">Limit to one event (recommended)</span>
            <select
              value={eventId}
              onChange={(e) => setEventId(e.target.value)}
              className="w-full border border-line bg-paper px-3 py-2 text-sm"
            >
              <option value="">Any event</option>
              {events.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="text-xs text-muted">
          A token scoped to one event can&apos;t write into any other wedding — which is what
          makes it safe to leave on a laptop at a venue.
        </p>
        <button onClick={create} disabled={busy} className="btn btn-mark">
          {busy ? "Creating…" : "Create token"}
        </button>
      </section>

      {minted && (
        <section className="space-y-3 border border-mark/40 bg-mark/10 p-4">
          <div className="flex items-center gap-2 font-medium text-mark">
            <Terminal size={16} /> Copy this now — it won&apos;t be shown again
          </div>
          <pre className="overflow-x-auto whitespace-pre-wrap break-all border border-line bg-paper p-3 text-xs">
            {command}
          </pre>
          <button
            onClick={() => {
              navigator.clipboard.writeText(command);
              setCopied(true);
            }}
            className="btn btn-line"
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? "Copied" : "Copy command"}
          </button>
          <p className="text-xs text-muted">
            Run it from <code>tools/watch-folder/</code>. Needs Node 18+; nothing to install.
          </p>
        </section>
      )}

      <section className="space-y-2">
        <h2 className="text-sm font-medium">Active tokens</h2>
        {tokens.length === 0 ? (
          <p className="text-sm text-muted">None yet.</p>
        ) : (
          <ul className="divide-y divide-line border border-line">
            {tokens.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-3 p-3">
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">{t.name}</div>
                  <div className="data truncate text-xs text-muted">
                    {t.token_hint}
                    {t.event_id ? " · one event" : " · any event"}
                    {t.last_used_at
                      ? ` · last used ${new Date(t.last_used_at).toLocaleString()}`
                      : " · never used"}
                  </div>
                </div>
                <button
                  onClick={() => revoke(t.id)}
                  className="shrink-0 text-muted hover:text-mark"
                  aria-label="Revoke"
                >
                  <Trash2 size={16} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
