"use client";

import { use, useEffect, useRef, useState } from "react";
import KeeperMark from "@/components/KeeperMark";
import Lightbox from "@/components/Lightbox";
import { fileUrl, isVideoFile } from "@/lib/media";

interface Match {
  photo_id: string;
  original_filename: string;
  web_key: string | null;
  storage_key: string;
  distance: number;
}

export default function FindPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [allowDownloads, setAllowDownloads] = useState(false);
  const [eventInfo, setEventInfo] = useState<{ name: string; share_slug: string } | null>(null);
  const [origin, setOrigin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [lightIdx, setLightIdx] = useState<number | null>(null);

  // Absolute origin for the WhatsApp share link (window isn't there during SSR).
  useEffect(() => setOrigin(window.location.origin), []);

  // Keepers (favorites) + guest-identity gate.
  const [favorites, setFavorites] = useState<Set<string>>(new Set());
  const [guestPrompt, setGuestPrompt] = useState(false);
  const [guestName, setGuestName] = useState("");
  const [pendingPhoto, setPendingPhoto] = useState<string | null>(null);

  // Live camera capture (works on localhost / HTTPS — desktop and mobile).
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameraOn, setCameraOn] = useState(false);
  const [cameraError, setCameraError] = useState("");

  async function search(file: File | null) {
    if (!file) return;
    setBusy(true);
    setError("");
    setMatches(null);
    const form = new FormData();
    form.append("eventId", id);
    form.append("selfie", file);
    const res = await fetch("/api/match", { method: "POST", body: form });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(json.error ?? "Something went wrong");
    } else {
      setMatches(json.matches);
      setAllowDownloads(json.allow_downloads);
      setEventInfo(json.event ?? null);
    }
    setBusy(false);
  }

  // Attach the live stream once the <video> has mounted; stop it on unmount.
  useEffect(() => {
    if (cameraOn && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
      videoRef.current.play().catch(() => {});
    }
  }, [cameraOn]);
  useEffect(() => () => streamRef.current?.getTracks().forEach((t) => t.stop()), []);

  async function openCamera() {
    setCameraError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user" },
        audio: false,
      });
      streamRef.current = stream;
      setCameraOn(true);
    } catch {
      setCameraError(
        "Couldn't open the camera. Allow camera access in your browser (and use http://localhost:3000, not an http IP), or choose a photo instead.",
      );
    }
  }

  function closeCamera() {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCameraOn(false);
  }

  function capture() {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0);
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        closeCamera();
        search(new File([blob], "selfie.jpg", { type: "image/jpeg" }));
      },
      "image/jpeg",
      0.92,
    );
  }

  /** Toggle a keeper; if no guest session yet, open the name prompt and retry. */
  async function toggleFavorite(photoId: string) {
    const next = !favorites.has(photoId);
    const res = await fetch("/api/selections", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ photo_id: photoId, is_favorite: next }),
    });
    if (res.status === 401) {
      setPendingPhoto(photoId);
      setGuestPrompt(true);
      return;
    }
    if (res.ok) {
      setFavorites((prev) => {
        const copy = new Set(prev);
        if (next) copy.add(photoId);
        else copy.delete(photoId);
        return copy;
      });
    }
  }

  async function submitGuest(e: React.FormEvent) {
    e.preventDefault();
    if (!guestName.trim()) return;
    const res = await fetch("/api/auth/guest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: guestName.trim() }),
    });
    if (!res.ok) return;
    setGuestPrompt(false);
    if (pendingPhoto) {
      const photoId = pendingPhoto;
      setPendingPhoto(null);
      await toggleFavorite(photoId);
    }
  }

  return (
    <div className="space-y-10">
      <div className="space-y-3">
        <a href={`/events/${id}`} className="eyebrow transition hover:text-ink">
          ← back to the sheet
        </a>
        <h1 className="font-display text-4xl tracking-tight">Find your frames</h1>
        <p className="max-w-md text-ink/75">
          Upload a clear, front-facing selfie. We match it against this event&apos;s
          contact sheet and pull every frame you appear in.
        </p>
      </div>

      {!cameraOn ? (
        <div className="flex flex-col gap-3 sm:flex-row">
          <button
            onClick={openCamera}
            disabled={busy}
            className="panel flex flex-1 cursor-pointer items-center gap-4 p-6 text-left transition hover:border-ink disabled:opacity-60"
          >
            <span className="grid h-12 w-12 place-items-center border border-line text-2xl">📷</span>
            <span>
              <span className="block font-display text-lg">
                {busy ? "Matching your face…" : "Use camera"}
              </span>
              <span className="eyebrow">snap a live selfie</span>
            </span>
          </button>
          <label className="panel flex flex-1 cursor-pointer items-center gap-4 p-6 transition hover:border-ink">
            <input
              type="file"
              accept="image/*"
              capture="user"
              className="hidden"
              onChange={(e) => search(e.target.files?.[0] ?? null)}
            />
            <span className="grid h-12 w-12 place-items-center border border-line text-2xl">🖼️</span>
            <span>
              <span className="block font-display text-lg">Choose a photo</span>
              <span className="eyebrow">jpeg / png · stays on this event only</span>
            </span>
          </label>
        </div>
      ) : (
        <div className="panel space-y-4 p-4">
          {/* Mirror the preview like a real selfie; the captured frame is un-mirrored. */}
          <video
            ref={videoRef}
            playsInline
            muted
            className="mx-auto w-full max-w-md bg-black"
            style={{ transform: "scaleX(-1)" }}
          />
          <div className="flex justify-center gap-2">
            <button onClick={capture} disabled={busy} className="btn btn-mark">
              📸 Capture &amp; match
            </button>
            <button onClick={closeCamera} className="btn btn-line">
              Cancel
            </button>
          </div>
        </div>
      )}

      {cameraError && <p className="data text-sm text-mark">{cameraError}</p>}
      {error && <p className="data text-sm text-mark">{error}</p>}

      {matches && (
        <div className="rule space-y-5 pt-8">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <h2 className="font-display text-2xl">
              {matches.length} frame{matches.length === 1 ? "" : "s"} found
            </h2>
            <span className="eyebrow">tap a frame to mark a keeper</span>
          </div>

          {matches.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {allowDownloads && (
                // Plain form POST: the browser streams the ZIP straight to disk.
                <form method="POST" action="/api/download">
                  <input type="hidden" name="eventId" value={id} />
                  <input
                    type="hidden"
                    name="photoIds"
                    value={matches.map((m) => m.photo_id).join(",")}
                  />
                  <button className="btn btn-mark">
                    ↓ Download all ({matches.length})
                  </button>
                </form>
              )}
              {eventInfo && origin && (
                <a
                  href={`https://wa.me/?text=${encodeURIComponent(
                    `I just found ${matches.length} photo${matches.length === 1 ? "" : "s"} of me from ${eventInfo.name} 📸 Find yours with a selfie — no app needed: ${origin}/g/${eventInfo.share_slug}`,
                  )}`}
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-line"
                >
                  Share on WhatsApp
                </a>
              )}
            </div>
          )}
          <div
            className={`grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-4 ${
              allowDownloads ? "" : "no-save"
            }`}
            onContextMenu={(e) => !allowDownloads && e.preventDefault()}
          >
            {matches.map((m) => {
              const kept = favorites.has(m.photo_id);
              return (
                <figure key={m.photo_id} className="frame">
                  {isVideoFile(m.storage_key) ? (
                    <video
                      src={`/api/file/${m.storage_key}`}
                      controls
                      playsInline
                      preload="metadata"
                      className="aspect-square w-full object-cover"
                    />
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={fileUrl(m.web_key ?? m.storage_key)}
                      alt={m.original_filename}
                      loading="lazy"
                      className="cursor-pointer"
                      onClick={() => setLightIdx(matches.findIndex((x) => x.photo_id === m.photo_id))}
                    />
                  )}

                  {kept && <KeeperMark />}

                  <button
                    onClick={() => toggleFavorite(m.photo_id)}
                    title={kept ? "Remove keeper mark" : "Mark as keeper"}
                    className="data absolute right-1.5 top-1.5 z-[2] border bg-paper/85 px-1.5 py-0.5 text-[10px] uppercase tracking-wider backdrop-blur transition"
                    style={{
                      pointerEvents: "auto",
                      borderColor: kept ? "var(--color-mark)" : "var(--color-line)",
                      color: kept ? "var(--color-mark)" : "var(--color-ink)",
                    }}
                  >
                    {kept ? "kept" : "mark"}
                  </button>

                  {allowDownloads && (
                    <a
                      href={`/api/file/${m.storage_key}`}
                      download={m.original_filename}
                      title="Download original"
                      className="data absolute left-1.5 top-1.5 z-[2] border border-line bg-paper/85 px-1.5 py-0.5 text-[10px] backdrop-blur"
                      style={{ pointerEvents: "auto" }}
                    >
                      ↓
                    </a>
                  )}

                  <figcaption className="data absolute bottom-0 left-0 right-0 z-[2] bg-paper/85 px-1.5 py-0.5 text-[10px] text-muted backdrop-blur">
                    match .{Math.round((1 - m.distance) * 100)}
                  </figcaption>
                </figure>
              );
            })}
            {matches.length === 0 && (
              <p className="col-span-full text-sm text-muted">
                No matches — try a clearer, front-facing selfie.
              </p>
            )}
          </div>
        </div>
      )}

      {guestPrompt && (
        <div
          className="fixed inset-0 z-20 flex items-center justify-center bg-ink/40 p-4"
          onClick={() => setGuestPrompt(false)}
        >
          <form
            onSubmit={submitGuest}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm space-y-5 border border-line bg-paper p-6"
          >
            <div className="space-y-1.5">
              <span className="eyebrow">Sign the sheet</span>
              <h3 className="font-display text-xl">Save your keepers</h3>
              <p className="text-sm text-muted">
                Tell us your name so the photographer knows whose picks these are.
              </p>
            </div>
            <input
              autoFocus
              value={guestName}
              onChange={(e) => setGuestName(e.target.value)}
              placeholder="Your name"
              className="field"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setGuestPrompt(false)} className="btn btn-line">
                Cancel
              </button>
              <button className="btn btn-mark">Continue</button>
            </div>
          </form>
        </div>
      )}

      {lightIdx !== null && matches && matches[lightIdx] && (
        <Lightbox
          items={matches.map((m) => ({
            id: m.photo_id,
            storage_key: m.storage_key,
            web_key: m.web_key,
            original_filename: m.original_filename,
          }))}
          index={lightIdx}
          onIndex={setLightIdx}
          onClose={() => setLightIdx(null)}
          allowDownloads={allowDownloads}
        />
      )}
    </div>
  );
}
