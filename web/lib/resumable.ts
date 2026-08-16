/**
 * Browser side of resumable uploads.
 *
 * The existing single-PUT path retries a whole file on any failure. For a
 * 40MB video on a reception's 4G that means every drop throws away everything
 * transferred so far, and on a bad enough connection the upload can never
 * finish no matter how many times it retries — each attempt is a race against
 * the next drop, and the file only gets bigger.
 *
 * Multipart changes the unit of loss from "the file" to "eight megabytes".
 */

/**
 * Files at least this big go the resumable route.
 *
 * Mirrors MULTIPART_THRESHOLD in lib/storage.ts, which cannot be imported here
 * — that module pulls in `fs` and would drag the Node built-ins into the client
 * bundle. The server stays authoritative: it replies `{ multipart: false }` for
 * anything it considers small, and the caller falls back to a single PUT. This
 * constant only avoids paying a round trip per thumbnail to be told so.
 */
export const RESUMABLE_MIN_BYTES = 16 * 1024 * 1024;

/** Progress callback: called with the delta in bytes since the last call. */
export type ProgressFn = (deltaBytes: number) => void;

export type ResumableResult =
  | { ok: true; photoId: string | null; duplicate: boolean; resumed: boolean }
  | { ok: false; error: string; retryable: boolean };

type StartReply = {
  multipart?: boolean;
  duplicate?: boolean;
  resumed?: boolean;
  sessionId?: string;
  partSize?: number;
  parts?: number;
  uploaded?: number[];
  error?: string;
};

/** Parts in flight at once for a single file. */
const PART_CONCURRENCY = 3;

/** Attempts per part before the file is given up on. */
const PART_ATTEMPTS = 5;

/**
 * Upload one file in resumable parts.
 *
 * Returns `{ ok: false, retryable: true }` rather than throwing when the
 * transfer fails, so the caller's batch loop can carry on with the next file
 * and report a count — and so a later retry of the same file finds its session
 * still active and picks up where this left off.
 */
export async function uploadResumable(
  file: File,
  opts: {
    eventId: string;
    hash: string | null;
    relativePath: string;
    highRes: boolean;
    onProgress: ProgressFn;
    signal?: AbortSignal;
  },
): Promise<ResumableResult | { multipart: false }> {
  const start = await fetch("/api/upload/multipart", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "start",
      eventId: opts.eventId,
      name: file.name,
      bytes: file.size,
      hash: opts.hash ?? undefined,
      relativePath: opts.relativePath,
      highRes: opts.highRes,
    }),
  });

  if (start.status === 429) {
    const j = (await start.json().catch(() => ({}))) as StartReply;
    return { ok: false, error: j.error ?? "daily limit reached", retryable: false };
  }
  if (!start.ok) {
    return { ok: false, error: `couldn't start upload (HTTP ${start.status})`, retryable: true };
  }

  const info = (await start.json()) as StartReply;
  if (info.duplicate) {
    return { ok: true, photoId: null, duplicate: true, resumed: false };
  }
  // Small file, or the local-disk driver — the caller falls back to a plain PUT.
  if (!info.multipart) return { multipart: false };

  const { sessionId, partSize = 0, parts = 0 } = info;
  if (!sessionId || partSize <= 0 || parts <= 0) {
    return { ok: false, error: "storage returned an unusable session", retryable: true };
  }

  // Parts already in the bucket from a previous attempt. This one line is the
  // whole feature: on a resumed 4GB upload that died at 90%, `done` starts at
  // 450 of 500 and only the last 50 are transferred.
  const done = new Set<number>(info.uploaded ?? []);

  // Count what a resume skipped as progress, or the bar restarts at zero and
  // the photographer — who is watching precisely because it failed once — sees
  // no evidence that resuming did anything.
  if (done.size > 0) {
    opts.onProgress(Math.min(file.size, done.size * partSize));
  }

  const todo: number[] = [];
  for (let i = 1; i <= parts; i++) if (!done.has(i)) todo.push(i);

  // Sign lazily in windows. A signature lasts an hour and a large album takes
  // longer, so signing everything up front guarantees the tail expires.
  const SIGN_WINDOW = 25;
  const urls = new Map<number, string>();
  const signFrom = async (index: number) => {
    const want = todo.slice(index, index + SIGN_WINDOW).filter((p) => !urls.has(p));
    if (want.length === 0) return;
    const res = await fetch("/api/upload/multipart", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "sign", sessionId, partNumbers: want }),
    });
    if (!res.ok) throw new Error(`sign failed (HTTP ${res.status})`);
    const j = (await res.json()) as { urls: { partNumber: number; url: string }[] };
    for (const u of j.urls) urls.set(u.partNumber, u.url);
  };

  let cursor = 0;
  let failure = "";
  const worker = async () => {
    while (cursor < todo.length && !failure) {
      const i = cursor++;
      const partNumber = todo[i];

      // Top up the signature window before it runs dry.
      if (!urls.has(partNumber)) {
        try {
          await signFrom(i);
        } catch (err) {
          failure = String((err as Error).message ?? err);
          return;
        }
      }
      const url = urls.get(partNumber);
      if (!url) {
        failure = "no signed URL for part " + partNumber;
        return;
      }

      const from = (partNumber - 1) * partSize;
      const blob = file.slice(from, Math.min(from + partSize, file.size));

      let sent = false;
      for (let attempt = 0; attempt < PART_ATTEMPTS && !sent && !failure; attempt++) {
        if (attempt > 0) {
          // Exponential-ish backoff. A part that fails twice is usually a
          // congested link, and hammering it makes the congestion worse.
          await sleep(Math.min(8000, 500 * 2 ** attempt));
          // The signature may have been what expired.
          urls.delete(partNumber);
          try {
            await signFrom(i);
          } catch {
            /* keep the old URL and try anyway */
          }
        }
        sent = await putPart(urls.get(partNumber) ?? url, blob, opts.onProgress, opts.signal);
        if (opts.signal?.aborted) return;
      }
      if (!sent) {
        failure = `part ${partNumber} of ${parts} failed after ${PART_ATTEMPTS} attempts`;
        return;
      }
      done.add(partNumber);
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(PART_CONCURRENCY, Math.max(1, todo.length)) }, worker),
  );

  if (opts.signal?.aborted) {
    return { ok: false, error: "cancelled", retryable: true };
  }
  if (failure) {
    // Deliberately not aborted server-side: the parts that did land stay in the
    // bucket, and the next attempt at this file resumes from them. That is the
    // entire point.
    return { ok: false, error: failure, retryable: true };
  }

  const fin = await fetch("/api/upload/multipart", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "finish", sessionId }),
  });
  if (!fin.ok) {
    const j = (await fin.json().catch(() => ({}))) as { error?: string };
    return {
      ok: false,
      error: j.error ?? `couldn't finish upload (HTTP ${fin.status})`,
      retryable: true,
    };
  }
  const j = (await fin.json()) as { photoId: string | null; duplicate?: boolean };
  return {
    ok: true,
    photoId: j.photoId,
    duplicate: j.duplicate === true,
    resumed: info.resumed === true,
  };
}

/** Abandon a session and release its parts. Best-effort. */
export async function abortResumable(sessionId: string): Promise<void> {
  await fetch("/api/upload/multipart", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "abort", sessionId }),
    keepalive: true, // survives the tab closing
  }).catch(() => {});
}

/**
 * PUT one part with live progress.
 *
 * XHR rather than fetch because fetch still has no upload progress event, and
 * without per-part progress a 40MB file would jump in 8MB steps — which reads
 * as a stall on a slow link, and stalls are what this whole path exists to
 * survive.
 */
function putPart(
  url: string,
  blob: Blob,
  onProgress: ProgressFn,
  signal?: AbortSignal,
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const xhr = new XMLHttpRequest();
    let prev = 0;

    // A part is bounded work, so a fixed stall guard is safe here in a way it
    // never was for whole files: 8MB has a knowable worst case, whereas a
    // 200MB file's does not.
    const STALL_MS = 90_000;
    let last = Date.now();
    const guard = setInterval(() => {
      if (Date.now() - last > STALL_MS) {
        clearInterval(guard);
        xhr.abort();
      }
    }, 5000);

    const onAbort = () => xhr.abort();
    signal?.addEventListener("abort", onAbort);

    const cleanup = () => {
      clearInterval(guard);
      signal?.removeEventListener("abort", onAbort);
    };
    // Undo this attempt's bytes so a retry doesn't double-count them.
    const rollback = () => onProgress(-prev);

    xhr.upload.onprogress = (e) => {
      last = Date.now();
      onProgress(e.loaded - prev);
      prev = e.loaded;
    };
    xhr.onload = () => {
      cleanup();
      const ok = xhr.status >= 200 && xhr.status < 300;
      if (!ok) rollback();
      resolve(ok);
    };
    xhr.onerror = () => {
      cleanup();
      rollback();
      resolve(false);
    };
    xhr.onabort = () => {
      cleanup();
      rollback();
      resolve(false);
    };
    xhr.open("PUT", url);
    xhr.send(blob);
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
