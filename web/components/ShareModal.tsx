"use client";

import { useEffect, useState } from "react";

/**
 * Photographer-facing share sheet: copyable guest link, scannable QR code,
 * one-tap QR download, and a "reset link" that rotates the slug to revoke
 * anything shared previously. The QR <img> hits the public /api/share route,
 * which derives the absolute URL from the request host (LAN-friendly).
 */
export default function ShareModal({
  eventId,
  eventName,
  slug: initialSlug,
  allowGuestUploads = false,
  privacyType = "big_public",
  onGuestUploadsChange,
  onPrivacyChange,
  onClose,
}: {
  eventId: string;
  eventName: string;
  slug: string;
  allowGuestUploads?: boolean;
  privacyType?: string;
  onGuestUploadsChange?: (value: boolean) => void;
  onPrivacyChange?: (value: string) => void;
  onClose: () => void;
}) {
  const [slug, setSlug] = useState(initialSlug);
  const [origin, setOrigin] = useState("");
  const [copied, setCopied] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [guestUploads, setGuestUploads] = useState(allowGuestUploads);
  const [savingUploads, setSavingUploads] = useState(false);
  const [isPrivate, setIsPrivate] = useState(privacyType === "selfie_only");
  const [savingPrivacy, setSavingPrivacy] = useState(false);
  // The spoken six-character code. Separate from the slug because a link is for
  // QR codes and WhatsApp, and a code is for saying out loud across a room.
  const [joinCode, setJoinCode] = useState<string | null>(null);
  const [codeBusy, setCodeBusy] = useState(false);

  useEffect(() => {
    fetch(`/api/events/${eventId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => j?.event && setJoinCode(j.event.join_code ?? null))
      .catch(() => {});
  }, [eventId]);

  async function toggleCode(on: boolean) {
    setCodeBusy(true);
    const res = await fetch(`/api/events/${eventId}/security`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ join_code: on }),
    }).catch(() => null);
    setCodeBusy(false);
    if (res?.ok) {
      const j = await res.json().catch(() => null);
      setJoinCode(j?.join_code ?? null);
    }
  }

  async function togglePrivacy() {
    const next = !isPrivate;
    setIsPrivate(next); // optimistic
    setSavingPrivacy(true);
    const value = next ? "selfie_only" : "big_public";
    const res = await fetch(`/api/events/${eventId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ privacy_type: value }),
    }).catch(() => null);
    setSavingPrivacy(false);
    if (!res || !res.ok) {
      setIsPrivate(!next); // revert on failure
      return;
    }
    onPrivacyChange?.(value);
  }

  useEffect(() => setOrigin(window.location.origin), []);

  const guestLink = `${origin}/g/${slug}`;
  // Rendered below; kept here so the JSX stays readable.
  const codeBlock = (
    <div className="space-y-2 border-t border-line pt-4">
      <span className="label">Spoken join code</span>
      {joinCode ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="data rounded-lg border border-mark/40 bg-mark/10 px-4 py-2 text-2xl font-bold tracking-[0.3em] text-mark">
            {joinCode}
          </span>
          <button onClick={() => toggleCode(true)} disabled={codeBusy} className="btn btn-line">
            New code
          </button>
          <button onClick={() => toggleCode(false)} disabled={codeBusy} className="btn btn-line">
            Turn off
          </button>
        </div>
      ) : (
        <button onClick={() => toggleCode(true)} disabled={codeBusy} className="btn btn-line">
          {codeBusy ? "Creating…" : "Create a join code"}
        </button>
      )}
      <p className="text-xs leading-relaxed text-muted">
        Six characters a guest can hear across a room and type at{" "}
        <span className="data">{origin}/join</span>. No look-alike letters — no
        O, I, L, 0 or 1. The link above stays the main way in.
      </p>
    </div>
  );
  const qrSrc = `/api/share/${slug}/qr`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(guestLink);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked (insecure origin) — the field is selectable as fallback */
    }
  }

  async function downloadQr() {
    const res = await fetch(qrSrc);
    const svg = await res.text();
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${eventName.replace(/[^\w-]+/g, "_")}-qr.svg`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function toggleGuestUploads() {
    const next = !guestUploads;
    setGuestUploads(next); // optimistic
    setSavingUploads(true);
    const res = await fetch(`/api/events/${eventId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ allow_guest_uploads: next }),
    }).catch(() => null);
    setSavingUploads(false);
    if (!res || !res.ok) {
      setGuestUploads(!next); // revert on failure
      return;
    }
    onGuestUploadsChange?.(next);
  }

  async function rotate() {
    if (
      !confirm(
        "Reset the link? Existing links and printed QR codes for this event will stop working.",
      )
    )
      return;
    setRotating(true);
    const res = await fetch(`/api/events/${eventId}/share`, { method: "POST" });
    const json = await res.json().catch(() => ({}));
    if (res.ok && json.share_slug) setSlug(json.share_slug);
    setRotating(false);
  }

  return (
    <div className="fixed inset-0 z-20 flex items-center justify-center bg-ink/40 p-4" onClick={onClose}>
      <div
        className="w-full max-w-sm space-y-5 border border-line bg-paper p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between">
          <div className="space-y-1">
            <span className="eyebrow">Hand it to the guests</span>
            <h3 className="font-display text-xl">Share the sheet</h3>
          </div>
          <button onClick={onClose} className="text-muted transition hover:text-mark" aria-label="Close">
            ✕
          </button>
        </div>

        <div className="flex justify-center border border-line bg-paper-2 p-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={qrSrc} alt="QR code for the guest gallery" className="h-44 w-44" />
        </div>

        <div className="space-y-3">
          <div className="flex gap-2">
            <input
              readOnly
              value={guestLink}
              onFocus={(e) => e.currentTarget.select()}
              className="field data min-w-0 flex-1 text-xs"
            />
            <button onClick={copy} className="btn btn-mark shrink-0">
              {copied ? "Copied" : "Copy"}
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            <a href={`/g/${slug}`} target="_blank" rel="noreferrer" className="btn btn-line">
              Open guest view ↗
            </a>
            <button onClick={downloadQr} className="btn btn-line">
              Download QR
            </button>
            <button onClick={rotate} disabled={rotating} className="btn btn-line text-mark">
              {rotating ? "Resetting…" : "Reset link"}
            </button>
          </div>
        </div>

        <div className="space-y-3 border-t border-line pt-4">
          <label className="flex cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              checked={guestUploads}
              onChange={toggleGuestUploads}
              disabled={savingUploads}
              className="mt-0.5 h-4 w-4 shrink-0 accent-mark"
            />
            <span className="space-y-0.5">
              <span className="block text-sm font-medium">Let guests add photos</span>
              <span className="block text-xs text-muted">
                Anyone with this link can contribute their own shots to the album.
              </span>
            </span>
          </label>
          <label className="flex cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              checked={isPrivate}
              onChange={togglePrivacy}
              disabled={savingPrivacy}
              className="mt-0.5 h-4 w-4 shrink-0 accent-mark"
            />
            <span className="space-y-0.5">
              <span className="block text-sm font-medium">Private gallery (selfie required)</span>
              <span className="block text-xs text-muted">
                Guests can&apos;t browse the album — each person sees only the
                photos they appear in, unlocked by a selfie.
              </span>
            </span>
          </label>
        </div>
        {codeBlock}
      </div>
    </div>
  );
}
