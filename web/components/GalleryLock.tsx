"use client";

import { useState } from "react";
import { Lock } from "lucide-react";

/**
 * The gallery password gate. Shown in place of the photos when an event has a
 * password and this guest hasn't cleared it.
 *
 * On success the server sets an httpOnly pass cookie and we reload rather than
 * swapping state client-side — the page is server-rendered, so a reload is what
 * actually re-runs the gate and fetches the photos with the right permissions.
 */
export default function GalleryLock({
  slug,
  eventName,
}: {
  slug: string;
  eventName: string;
}) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!password) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/g/${slug}/unlock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (res.ok) {
        window.location.reload();
        return;
      }
      const json = await res.json().catch(() => ({}));
      setError(json.error ?? "That password doesn't match.");
    } catch {
      setError("Couldn't reach the server. Check your connection.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mx-auto max-w-md space-y-7 py-16 text-center">
      <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-line bg-mark/10 text-mark">
        <Lock className="h-6 w-6" />
      </span>
      <div className="space-y-3">
        <h1 className="display-2">{eventName}</h1>
        <p className="text-ink/70">
          This gallery is password protected. Enter the password the
          photographer shared with you.
        </p>
      </div>

      <form onSubmit={submit} className="space-y-3 text-left">
        <label className="block">
          <span className="label">Gallery password</span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoFocus
            autoComplete="current-password"
            className="field"
            placeholder="••••••••"
          />
        </label>
        {error && <p className="text-sm text-mark">{error}</p>}
        <button disabled={busy || !password} className="btn btn-mark btn-lg w-full">
          {busy ? "Checking…" : "Open gallery"}
        </button>
      </form>

      <p className="eyebrow">Ask the photographer if you don&apos;t have it</p>
    </section>
  );
}
