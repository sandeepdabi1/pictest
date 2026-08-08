"use client";

import { useState } from "react";
import {
  X,
  Palette,
  Lock,
  KeyRound,
  EyeOff,
  Archive,
  Link2,
  Check,
  Copy,
  RefreshCw,
  MessageCircle,
} from "lucide-react";
import { GALLERY_THEMES, type ThemeName } from "@/lib/gallery";
import CoverFocal from "@/components/CoverFocal";

export type GallerySettingsState = {
  theme: ThemeName;
  is_archived: boolean;
  see_previous_photos: boolean;
  has_gallery_password: boolean;
  has_download_pin: boolean;
  anonymous_slug: string | null;
  cover_focal_x: number;
  cover_focal_y: number;
  high_res_default: boolean;
  allow_delete_requests: boolean;
  allow_comments: boolean;
};

/**
 * Everything about how one event is presented and who gets in.
 *
 * Grouped by the question the photographer is actually asking — what does it
 * look like, who can open it, what can they take — rather than by which table
 * column each control happens to write.
 */
export default function GallerySettings({
  eventId,
  coverKey,
  state,
  onChange,
  onClose,
}: {
  eventId: string;
  coverKey: string | null;
  state: GallerySettingsState;
  onChange: (patch: Partial<GallerySettingsState>) => void;
  onClose: () => void;
}) {
  const [password, setPassword] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState("");
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");

  const origin = typeof window === "undefined" ? "" : window.location.origin;

  /** PATCH the event row (presentation + visibility). */
  async function patchEvent(patch: Record<string, unknown>, label: string) {
    setBusy(label);
    setError("");
    const res = await fetch(`/api/events/${eventId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }).catch(() => null);
    setBusy("");
    if (!res?.ok) {
      setError("Couldn't save that. Try again.");
      return false;
    }
    return true;
  }

  /** PATCH the credentials route (never echoes a secret back). */
  async function patchSecurity(patch: Record<string, unknown>, label: string) {
    setBusy(label);
    setError("");
    const res = await fetch(`/api/events/${eventId}/security`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }).catch(() => null);
    setBusy("");
    if (!res?.ok) {
      const json = await res?.json().catch(() => ({}));
      setError(json?.error ?? "Couldn't save that. Try again.");
      return null;
    }
    return (await res.json().catch(() => null)) as {
      anonymous_slug: string | null;
      has_gallery_password: boolean;
      has_download_pin: boolean;
    } | null;
  }

  const anonLink = state.anonymous_slug ? `${origin}/g/${state.anonymous_slug}` : "";

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="panel my-8 w-full max-w-2xl space-y-8 p-7"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Gallery settings"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <span className="eyebrow text-mark">Gallery</span>
            <h2 className="mt-1 font-display text-2xl font-semibold tracking-tight">
              Settings
            </h2>
          </div>
          <button onClick={onClose} aria-label="Close" className="text-muted hover:text-ink">
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <p className="rounded-lg border border-mark/30 bg-mark/10 px-3 py-2 text-sm text-mark">
            {error}
          </p>
        )}

        {/* ---- Look ---------------------------------------------------- */}
        <section className="space-y-3">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <Palette className="h-4 w-4 text-mark" />
            Look
          </h3>
          <div className="grid gap-2 sm:grid-cols-2">
            {(Object.keys(GALLERY_THEMES) as ThemeName[]).map((name) => {
              const preset = GALLERY_THEMES[name];
              const active = state.theme === name;
              return (
                <button
                  key={name}
                  onClick={async () => {
                    onChange({ theme: name }); // optimistic
                    if (!(await patchEvent({ theme: name }, "theme"))) {
                      onChange({ theme: state.theme });
                    }
                  }}
                  className={`rounded-lg border p-3 text-left transition ${
                    active
                      ? "border-mark bg-mark/10"
                      : "border-line hover:border-ink/30 hover:bg-white/[0.03]"
                  }`}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold">{preset.label}</span>
                    {active && <Check className="h-4 w-4 text-mark" />}
                  </span>
                  <span className="mt-1 block text-xs leading-relaxed text-muted">
                    {preset.blurb}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* ---- Cover ---------------------------------------------------- */}
        <section className="space-y-3 border-t border-line pt-6">
          <h3 className="text-sm font-semibold">Cover crop</h3>
          <CoverFocal
            coverKey={coverKey}
            focalX={state.cover_focal_x}
            focalY={state.cover_focal_y}
            onChange={(x, y) => {
              onChange({ cover_focal_x: x, cover_focal_y: y });
              patchEvent({ cover_focal_x: x, cover_focal_y: y }, "focal");
            }}
          />
        </section>

        {/* ---- Who gets in ---------------------------------------------- */}
        <section className="space-y-5 border-t border-line pt-6">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <Lock className="h-4 w-4 text-mark" />
            Who gets in
          </h3>

          {/* Gallery password */}
          <div className="space-y-2">
            <span className="label">Gallery password</span>
            {state.has_gallery_password ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="data rounded-md border border-mark/30 bg-mark/10 px-2 py-1 text-xs text-mark">
                  password set
                </span>
                <button
                  onClick={async () => {
                    const r = await patchSecurity({ gallery_password: null }, "pw");
                    if (r) onChange({ has_gallery_password: r.has_gallery_password });
                  }}
                  disabled={busy === "pw"}
                  className="btn btn-line"
                >
                  Remove password
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-end gap-2">
                <input
                  type="text"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 4 characters"
                  className="field max-w-xs flex-1"
                />
                <button
                  onClick={async () => {
                    const r = await patchSecurity({ gallery_password: password }, "pw");
                    if (r) {
                      onChange({ has_gallery_password: r.has_gallery_password });
                      setPassword("");
                    }
                  }}
                  disabled={busy === "pw" || password.length < 4}
                  className="btn btn-mark"
                >
                  {busy === "pw" ? "Saving…" : "Set password"}
                </button>
              </div>
            )}
            <p className="text-xs text-muted">
              Guests must enter this before they can see any photos.
            </p>
          </div>

          {/* Anonymous link */}
          <div className="space-y-2">
            <span className="label">Anonymous link</span>
            {state.anonymous_slug ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <code className="data flex-1 truncate rounded-md border border-line bg-white/[0.03] px-2 py-1.5 text-xs">
                    {anonLink}
                  </code>
                  <button
                    onClick={() => {
                      navigator.clipboard?.writeText(anonLink);
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1600);
                    }}
                    className="btn btn-line"
                  >
                    {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                    {copied ? "Copied" : "Copy"}
                  </button>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={async () => {
                      const r = await patchSecurity({ rotate_anonymous_link: true }, "anon");
                      if (r) onChange({ anonymous_slug: r.anonymous_slug });
                    }}
                    disabled={busy === "anon"}
                    className="btn btn-line"
                  >
                    <RefreshCw className="h-4 w-4" />
                    New link
                  </button>
                  <button
                    onClick={async () => {
                      const r = await patchSecurity({ anonymous_link: false }, "anon");
                      if (r) onChange({ anonymous_slug: r.anonymous_slug });
                    }}
                    disabled={busy === "anon"}
                    className="btn btn-line"
                  >
                    Turn off
                  </button>
                </div>
              </div>
            ) : (
              <button
                onClick={async () => {
                  const r = await patchSecurity({ anonymous_link: true }, "anon");
                  if (r) onChange({ anonymous_slug: r.anonymous_slug });
                }}
                disabled={busy === "anon"}
                className="btn btn-line"
              >
                <Link2 className="h-4 w-4" />
                {busy === "anon" ? "Creating…" : "Create anonymous link"}
              </button>
            )}
            <p className="text-xs text-muted">
              A second link that skips the password — safe to drop in a group
              chat. Turning it off revokes it instantly; the main link keeps
              working.
            </p>
          </div>

          {/* See previous photos */}
          <label className="flex cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              checked={!state.see_previous_photos}
              onChange={async (e) => {
                const next = !e.target.checked;
                onChange({ see_previous_photos: next });
                if (!(await patchEvent({ see_previous_photos: next }, "prev"))) {
                  onChange({ see_previous_photos: !next });
                }
              }}
              className="mt-1 h-4 w-4 accent-mark"
            />
            <span className="text-sm">
              <span className="flex items-center gap-2 font-medium">
                <EyeOff className="h-3.5 w-3.5 text-mark" />
                Hide photos uploaded before a guest arrives
              </span>
              <span className="mt-0.5 block text-xs leading-relaxed text-muted">
                Someone opening the link tomorrow sees only what lands from then
                on. Off by default — most galleries want everyone to see
                everything.
              </span>
            </span>
          </label>
        </section>

        {/* ---- What they can take --------------------------------------- */}
        <section className="space-y-3 border-t border-line pt-6">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <KeyRound className="h-4 w-4 text-mark" />
            Download PIN
          </h3>
          {state.has_download_pin ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="data rounded-md border border-mark/30 bg-mark/10 px-2 py-1 text-xs text-mark">
                PIN set
              </span>
              <button
                onClick={async () => {
                  const r = await patchSecurity({ download_pin: null }, "pin");
                  if (r) onChange({ has_download_pin: r.has_download_pin });
                }}
                disabled={busy === "pin"}
                className="btn btn-line"
              >
                Remove PIN
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-end gap-2">
              <input
                inputMode="numeric"
                maxLength={4}
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
                placeholder="4 digits"
                className="field data max-w-[8rem] text-center tracking-[0.35em]"
              />
              <button
                onClick={async () => {
                  const r = await patchSecurity({ download_pin: pin }, "pin");
                  if (r) {
                    onChange({ has_download_pin: r.has_download_pin });
                    setPin("");
                  }
                }}
                disabled={busy === "pin" || pin.length !== 4}
                className="btn btn-mark"
              >
                {busy === "pin" ? "Saving…" : "Set PIN"}
              </button>
            </div>
          )}
          <p className="text-xs text-muted">
            Guests can browse freely but need this PIN to download. Separate from
            the gallery password on purpose.
          </p>
        </section>

        {/* ---- What guests can do ----------------------------------------- */}
        <section className="space-y-4 border-t border-line pt-6">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <MessageCircle className="h-4 w-4 text-mark" />
            What guests can do
          </h3>

          <label className="flex cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              checked={state.allow_comments}
              onChange={async (e) => {
                const next = e.target.checked;
                onChange({ allow_comments: next });
                if (!(await patchEvent({ allow_comments: next }, "cmt"))) {
                  onChange({ allow_comments: !next });
                }
              }}
              className="mt-1 h-4 w-4 accent-mark"
            />
            <span className="text-sm">
              <span className="font-medium">Let guests comment on photos</span>
              <span className="mt-0.5 block text-xs leading-relaxed text-muted">
                Comments appear under the photo in the viewer. Off by default —
                turn it on for family galleries, leave it off for client proofs.
              </span>
            </span>
          </label>

          <label className="flex cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              checked={state.allow_delete_requests}
              onChange={async (e) => {
                const next = e.target.checked;
                onChange({ allow_delete_requests: next });
                if (!(await patchEvent({ allow_delete_requests: next }, "dr"))) {
                  onChange({ allow_delete_requests: !next });
                }
              }}
              className="mt-1 h-4 w-4 accent-mark"
            />
            <span className="text-sm">
              <span className="font-medium">Let guests ask for a photo to be removed</span>
              <span className="mt-0.5 block text-xs leading-relaxed text-muted">
                Nothing is deleted without you. Requests arrive in a queue on the
                event page for you to approve or decline.
              </span>
            </span>
          </label>

          <label className="flex cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              checked={state.high_res_default}
              onChange={async (e) => {
                const next = e.target.checked;
                onChange({ high_res_default: next });
                if (!(await patchEvent({ high_res_default: next }, "hr"))) {
                  onChange({ high_res_default: !next });
                }
              }}
              className="mt-1 h-4 w-4 accent-mark"
            />
            <span className="text-sm">
              <span className="font-medium">Upload at original quality by default</span>
              <span className="mt-0.5 block text-xs leading-relaxed text-muted">
                Skips the browser-side resize for this event. Slower uploads and
                far more storage, but the file you shot is the file that's kept.
              </span>
            </span>
          </label>
        </section>

        {/* ---- Archive ---------------------------------------------------- */}
        <section className="space-y-3 border-t border-line pt-6">
          <label className="flex cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              checked={state.is_archived}
              onChange={async (e) => {
                const next = e.target.checked;
                onChange({ is_archived: next });
                if (!(await patchEvent({ is_archived: next }, "arch"))) {
                  onChange({ is_archived: !next });
                }
              }}
              className="mt-1 h-4 w-4 accent-mark"
            />
            <span className="text-sm">
              <span className="flex items-center gap-2 font-medium">
                <Archive className="h-3.5 w-3.5 text-mark" />
                Archive this event
              </span>
              <span className="mt-0.5 block text-xs leading-relaxed text-muted">
                Hides it from your dashboard. Nothing is deleted and every guest
                link keeps working.
              </span>
            </span>
          </label>
        </section>
      </div>
    </div>
  );
}
