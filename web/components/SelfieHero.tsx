"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, Image as ImageIcon, Aperture, Bell, BellOff, ShieldCheck, X } from "lucide-react";
import PhotoGrid, { type GridPhoto } from "@/components/PhotoGrid";
import Lightbox from "@/components/Lightbox";
import type { ThemeName } from "@/lib/gallery";

type Match = GridPhoto & { distance: number };

/**
 * Selfie search, as the first thing on the guest page rather than a link to
 * somewhere else.
 *
 * The competitor pattern is a background tagging job surfaced as a "my photos"
 * tab you have to go find. The whole value here is that a guest arriving from a
 * QR code at a reception can point the front camera at themselves and have their
 * photos on screen before they have decided whether to scroll — so the camera
 * button is the hero, and everything else is below it.
 *
 * Addressed by share slug, never by event id: the guest holds the slug already,
 * and it keeps internal identifiers off the guest surface.
 */
export default function SelfieHero({
  slug,
  eventName,
  total,
  theme,
  allowDownloads,
  allowDeleteRequests,
  isPrivate = false,
}: {
  slug: string;
  eventName: string;
  total: number;
  theme: ThemeName;
  allowDownloads: boolean;
  allowDeleteRequests: boolean;
  /** selfie_only event: there is no browsable grid, so the copy differs. */
  isPrivate?: boolean;
}) {
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState<number | null>(null);

  const [cameraOn, setCameraOn] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  // "Notify me when I appear"
  const [watching, setWatching] = useState(false);
  const [watchOpen, setWatchOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [watchBusy, setWatchBusy] = useState(false);
  const [watchNote, setWatchNote] = useState("");
  const lastSelfie = useRef<File | null>(null);

  useEffect(() => {
    fetch(`/api/g/${slug}/watch`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => j && setWatching(Boolean(j.watching)))
      .catch(() => {});
  }, [slug]);

  useEffect(() => {
    if (cameraOn && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
      videoRef.current.play().catch(() => {});
    }
  }, [cameraOn]);
  useEffect(() => () => streamRef.current?.getTracks().forEach((t) => t.stop()), []);

  const search = useCallback(
    async (file: File | null) => {
      if (!file) return;
      lastSelfie.current = file;
      setBusy(true);
      setError("");
      setMatches(null);
      const started = performance.now();

      const form = new FormData();
      form.append("selfie", file);
      const res = await fetch(`/api/g/${slug}/match`, { method: "POST", body: form }).catch(
        () => null,
      );
      setElapsed(Math.round(performance.now() - started));
      setBusy(false);

      if (!res) return setError("Couldn't reach the server. Check your connection.");
      const json = await res.json().catch(() => ({}));
      if (!res.ok) return setError(json.error ?? "Something went wrong.");
      setMatches(json.matches ?? []);
    },
    [slug],
  );

  async function openCamera() {
    setCameraError("");
    try {
      streamRef.current = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user" },
        audio: false,
      });
      setCameraOn(true);
    } catch {
      // getUserMedia needs a secure context, so this is what a guest sees when
      // the page is served over a plain-HTTP LAN address rather than HTTPS.
      setCameraError(
        "Couldn't open the camera. Allow camera access, or choose a photo instead.",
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
    if (!video?.videoWidth) return;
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

  async function subscribe(e: React.FormEvent) {
    e.preventDefault();
    if (!lastSelfie.current || !email.trim()) return;
    setWatchBusy(true);
    setWatchNote("");
    const form = new FormData();
    form.append("selfie", lastSelfie.current);
    form.append("email", email.trim());
    if (name.trim()) form.append("name", name.trim());
    const res = await fetch(`/api/g/${slug}/watch`, { method: "POST", body: form }).catch(
      () => null,
    );
    setWatchBusy(false);
    const json = await res?.json().catch(() => ({}));
    if (!res?.ok) return setWatchNote(json?.error ?? "Couldn't set that up.");
    setWatching(true);
    setWatchOpen(false);
    setWatchNote("");
  }

  async function unsubscribe() {
    await fetch(`/api/g/${slug}/watch`, { method: "DELETE" }).catch(() => {});
    setWatching(false);
  }

  const openIndex = openId && matches ? matches.findIndex((m) => m.id === openId) : -1;

  return (
    <section className="space-y-8">
      <div className="space-y-5 text-center">
        <span className="eyebrow">You&apos;re on the guest list</span>
        <h1 className="display-hero mx-auto max-w-3xl">{eventName}</h1>
        <p className="mx-auto max-w-md text-lg leading-relaxed text-ink/75">
          {isPrivate ? (
            <>
              This gallery is private — each guest sees only the photos
              they&apos;re in. One selfie unlocks yours.
            </>
          ) : (
            <>
              {total} {total === 1 ? "frame" : "frames"}. Don&apos;t scroll them —
              take a selfie and we&apos;ll pull every photo you&apos;re in.
            </>
          )}
        </p>
      </div>

      {!cameraOn ? (
        <div className="mx-auto flex max-w-2xl flex-col gap-3 sm:flex-row">
          <button
            onClick={openCamera}
            disabled={busy}
            className="panel lift group flex flex-1 cursor-pointer items-center gap-4 p-6 text-left transition hover:border-mark/50 disabled:opacity-60"
          >
            <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl border border-line bg-mark/10 text-mark">
              <Camera className="h-5 w-5" />
            </span>
            <span>
              <span className="block font-display text-lg font-semibold">
                {busy ? "Matching your face…" : "Take a selfie"}
              </span>
              <span className="eyebrow">front camera · about a second</span>
            </span>
          </button>

          <label className="panel lift flex flex-1 cursor-pointer items-center gap-4 p-6 transition hover:border-mark/50">
            <input
              type="file"
              accept="image/*"
              capture="user"
              className="hidden"
              onChange={(e) => search(e.target.files?.[0] ?? null)}
            />
            <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl border border-line bg-mark/10 text-mark">
              <ImageIcon className="h-5 w-5" />
            </span>
            <span>
              <span className="block font-display text-lg font-semibold">Choose a photo</span>
              <span className="eyebrow">any clear, front-facing shot</span>
            </span>
          </label>
        </div>
      ) : (
        <div className="panel mx-auto max-w-md space-y-4 p-4">
          {/* Mirrored preview so it behaves like a mirror; the captured frame
              is un-mirrored, which is what the matcher wants. */}
          <video
            ref={videoRef}
            playsInline
            muted
            className="mx-auto w-full rounded-lg bg-black"
            style={{ transform: "scaleX(-1)" }}
          />
          <div className="flex justify-center gap-2">
            <button onClick={capture} disabled={busy} className="btn btn-mark">
              <Aperture className="h-4 w-4" />
              Capture &amp; match
            </button>
            <button onClick={closeCamera} className="btn btn-line">
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* The promise, stated where the worry is — next to the camera button,
          not buried in a policy page nobody opens. */}
      <p className="data mx-auto flex max-w-md items-start justify-center gap-2 text-center text-xs leading-relaxed text-muted">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-mark" />
        <span>
          Your selfie is never saved. It&apos;s turned into a set of numbers,
          matched, and thrown away. No account, no sign-up.
        </span>
      </p>

      {cameraError && <p className="data text-center text-sm text-mark">{cameraError}</p>}
      {error && <p className="data text-center text-sm text-mark">{error}</p>}

      {matches && (
        <div className="rule space-y-4 pt-8">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 className="font-display text-2xl font-semibold tracking-tight">
              {matches.length} {matches.length === 1 ? "photo" : "photos"} of you
            </h2>
            <div className="flex items-center gap-3">
              {elapsed !== null && (
                <span className="eyebrow">
                  found in {(elapsed / 1000).toFixed(1)}s
                </span>
              )}
              {watching ? (
                <button onClick={unsubscribe} className="btn btn-line">
                  <BellOff className="h-4 w-4" />
                  Stop notifying me
                </button>
              ) : (
                <button onClick={() => setWatchOpen(true)} className="btn btn-line">
                  <Bell className="h-4 w-4" />
                  Tell me when I appear
                </button>
              )}
            </div>
          </div>

          {matches.length > 0 ? (
            <>
              <PhotoGrid
                photos={matches}
                theme={theme}
                allowDownloads={allowDownloads}
                onOpen={setOpenId}
              />
              {allowDownloads && (
                // Plain form POST so the browser streams the ZIP to disk.
                <form method="POST" action="/api/download" className="pt-2">
                  <input type="hidden" name="photoIds" value={matches.map((m) => m.id).join(",")} />
                  <input type="hidden" name="slug" value={slug} />
                  <button className="btn btn-mark">Download all {matches.length}</button>
                </form>
              )}
            </>
          ) : (
            <div className="space-y-3 py-6 text-center">
              <p className="text-sm text-muted">
                Nothing yet. Try a clearer, front-facing photo — or ask us to tell
                you if you turn up later.
              </p>
              {!watching && (
                <button onClick={() => setWatchOpen(true)} className="btn btn-line">
                  <Bell className="h-4 w-4" />
                  Tell me when I appear
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {openIndex >= 0 && matches && (
        <Lightbox
          items={matches}
          index={openIndex}
          onIndex={(i) => setOpenId(matches[i]?.id ?? null)}
          onClose={() => setOpenId(null)}
          allowDownloads={allowDownloads}
        />
      )}

      {watchOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={() => setWatchOpen(false)}
        >
          <form
            onSubmit={subscribe}
            onClick={(e) => e.stopPropagation()}
            className="panel w-full max-w-sm space-y-5 p-7"
          >
            <div className="flex items-start justify-between gap-4">
              <span className="grid h-11 w-11 place-items-center rounded-xl border border-line bg-mark/10 text-mark">
                <Bell className="h-5 w-5" />
              </span>
              <button
                type="button"
                onClick={() => setWatchOpen(false)}
                aria-label="Close"
                className="text-muted hover:text-ink"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="space-y-2">
              <h3 className="font-display text-xl font-semibold tracking-tight">
                Tell me when I appear
              </h3>
              <p className="text-sm leading-relaxed text-muted">
                We&apos;ll email you when a new photo of you lands — not every time
                the photographer uploads something.
              </p>
            </div>
            <label className="block">
              <span className="label">Email</span>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="field"
                placeholder="you@example.com"
                autoFocus
              />
            </label>
            <label className="block">
              <span className="label">Name (optional)</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="field"
                placeholder="So the photographer knows who you are"
              />
            </label>
            {watchNote && <p className="text-sm text-mark">{watchNote}</p>}
            <p className="text-xs leading-relaxed text-muted">
              We keep the numbers from the selfie you just took so we can
              recognise you — not the photo itself. Turn it off any time.
            </p>
            <button
              disabled={watchBusy || !email.trim()}
              className="btn btn-mark btn-lg w-full"
            >
              {watchBusy ? "Setting up…" : "Notify me"}
            </button>
          </form>
        </div>
      )}
    </section>
  );
}
