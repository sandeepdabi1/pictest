"use client";

import { useState } from "react";
import { KeyRound, X } from "lucide-react";

/**
 * The 4-digit download PIN prompt.
 *
 * Separate from the gallery password on purpose: browsing and taking files are
 * different permissions. A guest can sit with the gallery open all evening and
 * still not hold the credential that produces a ZIP of the originals.
 *
 * Rendered when a download attempt comes back 428 (the server's "you need the
 * PIN first"), and calls back on success so the caller can retry what the guest
 * was actually trying to do.
 */
export default function DownloadPinGate({
  slug,
  onUnlocked,
  onClose,
}: {
  slug: string;
  onUnlocked: () => void;
  onClose: () => void;
}) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pin.length !== 4) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/g/${slug}/pin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin }),
      });
      if (res.ok) {
        onUnlocked();
        return;
      }
      const json = await res.json().catch(() => ({}));
      setError(json.error ?? "That PIN doesn't match.");
      setPin("");
    } catch {
      setError("Couldn't reach the server. Check your connection.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="panel w-full max-w-sm space-y-6 p-7"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Download PIN"
      >
        <div className="flex items-start justify-between gap-4">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-line bg-mark/10 text-mark">
            <KeyRound className="h-5 w-5" />
          </span>
          <button
            onClick={onClose}
            aria-label="Close"
            className="text-muted transition hover:text-ink"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-2">
          <h2 className="font-display text-xl font-semibold tracking-tight">
            Enter the download PIN
          </h2>
          <p className="text-sm leading-relaxed text-muted">
            Downloads for this event are protected by a 4-digit PIN from the
            photographer. You can keep browsing without it.
          </p>
        </div>

        <form onSubmit={submit} className="space-y-3">
          <input
            // inputMode numeric brings up the digit keypad on phones without
            // type="number"'s spinners and scroll-to-change behaviour.
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{4}"
            maxLength={4}
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
            autoFocus
            className="field data text-center text-2xl tracking-[0.5em]"
            placeholder="0000"
            aria-label="4-digit PIN"
          />
          {error && <p className="text-sm text-mark">{error}</p>}
          <button disabled={busy || pin.length !== 4} className="btn btn-mark w-full">
            {busy ? "Checking…" : "Unlock downloads"}
          </button>
        </form>
      </div>
    </div>
  );
}
