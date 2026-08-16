"use client";

import { useEffect, useRef, useState } from "react";
import { HardDriveDownload, X } from "lucide-react";

type Preview = {
  folderId: string;
  folderName: string;
  fileCount: number;
  totalBytes: number;
  sample: string[];
};

type Status = {
  id: string;
  status: string;
  total_files: number;
  imported: number;
  failed: number;
  skipped: number;
  error: string | null;
  failures: { name: string; error: string | null }[];
};

const fmtGB = (b: number) =>
  b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)}GB` : `${Math.round(b / 1024 ** 2)}MB`;

/**
 * Import a Google Drive folder into an event.
 *
 * Two steps on purpose. Paste-and-check first, so a wrong link or a folder
 * that was never shared is caught in a second rather than eleven files into a
 * job; then the import itself, which the browser keeps feeding.
 *
 * The tab drives the drain loop because it is the thing that is definitely
 * awake. Each call moves a slice and returns; if the tab closes, the job is
 * still in the database with its worklist intact and the next call — from a
 * reopened tab or from cron — carries on from the same place.
 */
export default function DriveImport({
  eventId,
  targetFolderId,
  onClose,
  onImported,
}: {
  eventId: string;
  targetFolderId?: string | null;
  onClose: () => void;
  onImported?: () => void;
}) {
  const [link, setLink] = useState("");
  const [checking, setChecking] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState<Status | null>(null);
  const [running, setRunning] = useState(false);
  const cancelled = useRef(false);

  useEffect(() => () => { cancelled.current = true; }, []);

  async function check() {
    setChecking(true);
    setError("");
    setPreview(null);
    try {
      const res = await fetch("/api/import/drive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "validate", link }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) setError(j.error ?? `Couldn't read that folder (HTTP ${res.status})`);
      else setPreview(j as Preview);
    } catch {
      setError("Couldn't reach the server.");
    } finally {
      setChecking(false);
    }
  }

  async function begin() {
    if (!preview) return;
    setRunning(true);
    setError("");
    try {
      const res = await fetch("/api/import/drive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "start",
          eventId,
          folderId: preview.folderId,
          targetFolderId,
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(j.error ?? "Couldn't start the import.");
        setRunning(false);
        return;
      }
      await drain(j.importId);
    } catch {
      setError("Couldn't reach the server.");
      setRunning(false);
    }
  }

  /**
   * Feed the job one slice at a time until it reports done.
   *
   * Sequential, not parallel: concurrent drains are safe (rows are claimed with
   * SKIP LOCKED) but they would multiply this tab's bandwidth demand for no
   * gain, since the bottleneck is Drive → server, not our request rate.
   */
  async function drain(importId: string) {
    for (;;) {
      if (cancelled.current) return;
      const res = await fetch("/api/import/drive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "drain", importId }),
      }).catch(() => null);

      if (!res || !res.ok) {
        // A slice can fail transiently — a cold function, a Drive hiccup. The
        // worklist is durable, so wait and pick it back up rather than
        // abandoning an import that is 900 files in.
        await new Promise((r) => setTimeout(r, 4000));
        if (cancelled.current) return;
        continue;
      }

      const s = await fetch(`/api/import/drive?id=${importId}`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);
      if (s) setStatus(s as Status);
      onImported?.();

      const j = await res.json().catch(() => ({}));
      if (j.done) {
        setRunning(false);
        return;
      }
    }
  }

  const pct = status && status.total_files > 0
    ? Math.round(((status.imported + status.skipped + status.failed) / status.total_files) * 100)
    : 0;

  return (
    <div className="fixed inset-0 z-20 flex items-center justify-center bg-ink/40 p-4" onClick={onClose}>
      <div
        className="w-full max-w-md space-y-5 border border-line bg-paper p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <HardDriveDownload size={18} /> Import from Google Drive
          </h2>
          <button onClick={onClose} className="text-muted hover:text-ink" aria-label="Close">
            <X size={18} />
          </button>
        </div>

        {!status && (
          <>
            <p className="text-sm text-muted">
              Paste the link to a Drive folder. In Drive: open the folder → <b>Share</b> →
              set <b>Anyone with the link</b> → <b>Copy link</b>. Photos come straight
              from Drive to us — nothing downloads to this computer.
            </p>

            <div className="flex gap-2">
              <input
                value={link}
                onChange={(e) => setLink(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && !checking && link && check()}
                placeholder="https://drive.google.com/drive/folders/…"
                className="min-w-0 flex-1 border border-line bg-paper-2 px-3 py-2 text-sm"
              />
              <button
                onClick={check}
                disabled={checking || !link.trim()}
                className="btn btn-line shrink-0"
              >
                {checking ? "Checking…" : "Check"}
              </button>
            </div>

            {preview && (
              <div className="space-y-2 border border-line bg-paper-2 p-4">
                <div className="font-medium">{preview.folderName}</div>
                <div className="data text-sm text-muted">
                  {preview.fileCount.toLocaleString()} photos and videos ·{" "}
                  {fmtGB(preview.totalBytes)}
                </div>
                {preview.sample.length > 0 && (
                  <div className="truncate text-xs text-muted">
                    {preview.sample.join(", ")}
                    {preview.fileCount > preview.sample.length ? " …" : ""}
                  </div>
                )}
                <button onClick={begin} disabled={running} className="btn btn-mark w-full">
                  {running ? "Starting…" : `Import ${preview.fileCount.toLocaleString()} files`}
                </button>
              </div>
            )}
          </>
        )}

        {status && (
          <div className="space-y-3">
            <div className="h-2 w-full overflow-hidden rounded-full bg-paper-2">
              <div className="h-full bg-mark transition-all" style={{ width: `${pct}%` }} />
            </div>
            <div className="data text-sm">
              {status.imported.toLocaleString()} of {status.total_files.toLocaleString()} imported
              {status.skipped > 0 && ` · ${status.skipped} already here`}
              {status.failed > 0 && ` · ${status.failed} failed`}
            </div>
            {running ? (
              <p className="text-xs text-muted">
                Keep this tab open to import faster — but it&apos;s safe to close it. The
                import carries on and picks up where it left off.
              </p>
            ) : (
              <p className="text-sm font-medium">
                {status.status === "done" ? "Import finished." : `Import ${status.status}.`}
              </p>
            )}
            {status.failures?.length > 0 && (
              <details className="text-xs text-muted">
                <summary className="cursor-pointer">Show failures</summary>
                <ul className="mt-2 space-y-1">
                  {status.failures.map((f, i) => (
                    <li key={i} className="truncate">
                      {f.name} — {f.error ?? "unknown error"}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {!running && (
              <button onClick={onClose} className="btn btn-line w-full">
                Done
              </button>
            )}
          </div>
        )}

        {error && <p className="text-sm text-mark">{error}</p>}
      </div>
    </div>
  );
}
