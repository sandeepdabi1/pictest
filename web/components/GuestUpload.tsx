"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { compressImage } from "@/lib/compress";

/**
 * Guest-facing "add your photos" widget on the /g/<slug> gallery. Shown only when
 * the event owner has enabled guest uploads. Optionally captures the guest's name
 * (so their contributions are attributed), compresses each photo in the browser,
 * then posts to /api/g/<slug>/upload in small batches. On success it refreshes the
 * server component so the new frames appear.
 */
export default function GuestUpload({ slug }: { slug: string }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  async function upload(list: FileList | null) {
    if (!list || list.length === 0) return;
    setBusy(true);
    setStatus("");

    // If the guest gave a name, establish a lightweight session first so the
    // upload is attributed to them. Best-effort — anonymous upload still works.
    if (name.trim()) {
      await fetch("/api/auth/guest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim() }),
      }).catch(() => {});
    }

    const files = Array.from(list);
    const total = files.length;
    let done = 0;
    let ok = 0;
    let failed = 0;

    // Shrink in the browser (12–25MB → ~1–3MB), then POST in small batches so no
    // single request is large or slow.
    const SUB = 4;
    for (let i = 0; i < files.length; i += SUB) {
      const batch = files.slice(i, i + SUB);
      const form = new FormData();
      for (const f of batch) {
        const small = await compressImage(f);
        form.append("files", small);
        form.append("paths", f.name);
      }
      try {
        const res = await fetch(`/api/g/${slug}/upload`, { method: "POST", body: form });
        if (res.ok) {
          const json = await res.json().catch(() => ({}));
          ok += json.uploaded ?? batch.length;
          failed += json.skipped ?? 0;
        } else {
          failed += batch.length;
        }
      } catch {
        failed += batch.length;
      }
      done += batch.length;
      setStatus(`Uploading ${done}/${total}…`);
    }

    setStatus(
      ok > 0
        ? `Added ${ok} photo${ok === 1 ? "" : "s"}${failed ? ` · ${failed} skipped` : ""}. Processing…`
        : "Nothing uploaded — please try again.",
    );
    setBusy(false);
    if (fileRef.current) fileRef.current.value = "";
    if (ok > 0) {
      // Give the background pass a moment, then pull in the new frames.
      setTimeout(() => router.refresh(), 2500);
    }
  }

  return (
    <section className="rule space-y-4 pt-10">
      <div className="space-y-1 text-center">
        <span className="eyebrow">Got shots of your own?</span>
        <h2 className="font-display text-2xl tracking-tight">Add them to the album</h2>
        <p className="mx-auto max-w-md text-sm leading-relaxed text-ink/70">
          Your candids join everyone else&apos;s — and become searchable by selfie too.
        </p>
      </div>

      <div className="mx-auto flex max-w-sm flex-col gap-3">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Your name (optional)"
          className="field data text-sm"
          disabled={busy}
        />
        <input
          ref={fileRef}
          type="file"
          multiple
          accept="image/*"
          className="hidden"
          onChange={(e) => upload(e.target.files)}
        />
        <button
          onClick={() => fileRef.current?.click()}
          disabled={busy}
          className="btn btn-mark w-full"
        >
          {busy ? "Uploading…" : "Add my photos"}
        </button>
        {status && <p className="data text-center text-sm text-muted">{status}</p>}
      </div>
    </section>
  );
}
