/** Thin client for the Python AI worker (InsightFace). */
const AI_URL = process.env.AI_WORKER_URL ?? "http://localhost:8000";

export interface DetectedFace {
  embedding: number[]; // 512-d, L2-normalized
  bbox: number[]; // [x1,y1,x2,y2]
  det_score: number;
}

// The worker is a single CPU-only instance (no GPU) — a request can occasionally
// hit a transient blip (brief network hiccup, worker mid-restart) unrelated to
// the image itself. One retry absorbs that without surfacing a failure to the
// user for something that would have succeeded a second later. A genuine
// rejection (bad image, no face found) comes back as 4xx and is not retried.
async function postImageOnce(endpoint: string, data: Buffer, filename: string) {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(data)]), filename);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45_000);
  try {
    const res = await fetch(`${AI_URL}${endpoint}`, {
      method: "POST",
      body: form,
      signal: controller.signal,
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => res.statusText);
      const err = new Error(`AI worker ${endpoint} failed (${res.status}): ${detail}`);
      (err as Error & { status: number }).status = res.status;
      throw err;
    }
    return await res.json();
  } finally {
    clearTimeout(timeout);
  }
}

async function postImage(endpoint: string, data: Buffer, filename: string) {
  try {
    return await postImageOnce(endpoint, data, filename);
  } catch (err) {
    // Only retry transient failures: network errors/timeouts, or 5xx from the
    // worker. A 4xx (e.g. "no face detected") is a real answer — don't repeat it.
    const status = (err as Error & { status?: number }).status;
    if (status !== undefined && status < 500) throw err;
    await new Promise((r) => setTimeout(r, 1500));
    return postImageOnce(endpoint, data, filename);
  }
}

/** Detect every face in a photo. */
export async function detectFaces(
  data: Buffer,
  filename: string,
): Promise<{ width: number; height: number; faces: DetectedFace[] }> {
  return postImage("/detect", data, filename);
}

/**
 * Face-scan a video: the worker downloads it from `url` (a presigned storage
 * URL, so the big file never flows through this app), samples frames, and
 * returns the unique faces found. Own timeout (videos are slow on the CPU
 * worker) — kept under the caller's route budget so a slow clip aborts cleanly
 * and the video is simply left un-indexed rather than hanging the request.
 */
export async function detectVideoFaces(
  url: string,
): Promise<{ faces: DetectedFace[]; frames_scanned: number }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 55_000);
  try {
    const res = await fetch(`${AI_URL}/detect-video`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => res.statusText);
      throw new Error(`AI worker /detect-video failed (${res.status}): ${detail}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timeout);
  }
}

/** Embed the single subject face in a selfie (largest face). */
export async function embedSelfie(
  data: Buffer,
  filename: string,
): Promise<DetectedFace> {
  return postImage("/embed-selfie", data, filename);
}

/** pgvector literal: '[0.1,0.2,...]' */
export function toVectorLiteral(embedding: number[]): string {
  return `[${embedding.join(",")}]`;
}
