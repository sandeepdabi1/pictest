/** Thin client for the Python AI worker (InsightFace). */
const AI_URL = process.env.AI_WORKER_URL ?? "http://localhost:8000";

export interface DetectedFace {
  embedding: number[]; // 512-d, L2-normalized
  bbox: number[]; // [x1,y1,x2,y2]
  det_score: number;
}

async function postImage(endpoint: string, data: Buffer, filename: string) {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(data)]), filename);
  const res = await fetch(`${AI_URL}${endpoint}`, { method: "POST", body: form });
  if (!res.ok) {
    const detail = await res.text().catch(() => res.statusText);
    throw new Error(`AI worker ${endpoint} failed (${res.status}): ${detail}`);
  }
  return res.json();
}

/** Detect every face in a photo. */
export async function detectFaces(
  data: Buffer,
  filename: string,
): Promise<{ width: number; height: number; faces: DetectedFace[] }> {
  return postImage("/detect", data, filename);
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
