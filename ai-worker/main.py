"""WeSharePhotos AI worker: face detection + 512-d embeddings via InsightFace.

Endpoints:
  GET  /health        -> readiness
  POST /detect        -> all faces in an image (embeddings + bboxes)
  POST /embed-selfie  -> single best/largest face embedding (for selfie queries)
  POST /detect-video  -> unique faces across sampled frames of a video (JSON
                         body {url}); the worker downloads the video from that
                         (presigned) URL so large files never pass through the
                         web app's memory.
"""
import os
import glob
import time
import shutil
import tempfile
import subprocess
import urllib.request

import cv2
import numpy as np
from fastapi import FastAPI, File, HTTPException, UploadFile, Body
from insightface.app import FaceAnalysis

MODEL_NAME = os.environ.get("INSIGHTFACE_MODEL", "buffalo_l")
# Frames sampled per video. Higher = catches brief appearances but costs more
# CPU/memory on the single-instance worker. Evenly spaced across the whole clip.
VIDEO_MAX_FRAMES = int(os.environ.get("VIDEO_MAX_FRAMES", "12"))
# Extracted frames are downscaled to this max edge before saving: the face
# model resizes to 640x640 internally anyway, so a full 1080p/4K frame just
# burns extra memory decoding a JPEG far bigger than the model ever uses.
VIDEO_FRAME_MAX_EDGE = int(os.environ.get("VIDEO_FRAME_MAX_EDGE", "960"))
# Two faces within this cosine distance are treated as the same person, so one
# person appearing across many frames yields one embedding, not dozens.
VIDEO_DEDUP_DISTANCE = float(os.environ.get("VIDEO_DEDUP_DISTANCE", "0.5"))
# Hard caps so one pathological file can't hang the worker.
DOWNLOAD_TIMEOUT = int(os.environ.get("VIDEO_DOWNLOAD_TIMEOUT", "90"))
FFMPEG_TIMEOUT = int(os.environ.get("VIDEO_FFMPEG_TIMEOUT", "120"))
# Total wall-clock budget for one /detect-video (download + extract + detect).
# CPU face-detection is slow, and the calling web function is capped at 60s —
# so we stop scanning frames once this is hit and return the faces found so
# far, guaranteeing a timely response instead of one the caller has abandoned.
DETECT_BUDGET_S = float(os.environ.get("VIDEO_DETECT_BUDGET", "45"))

app = FastAPI(title="WeSharePhotos AI Worker")
_engine: FaceAnalysis | None = None


def get_engine() -> FaceAnalysis:
    global _engine
    if _engine is None:
        # buffalo_l ships 5 models; we only ever read .normed_embedding/.bbox/
        # .det_score, so the 2D/3D landmark and genderage models are pure
        # wasted memory. allowed_modules skips loading them entirely — on a
        # memory-constrained host this is the difference between the process
        # surviving startup and getting OOM-killed.
        engine = FaceAnalysis(
            name=MODEL_NAME,
            providers=["CPUExecutionProvider"],
            allowed_modules=["detection", "recognition"],
        )
        engine.prepare(ctx_id=-1, det_size=(640, 640))  # ctx_id=-1 -> CPU
        _engine = engine
    return _engine


def _read_image(raw: bytes) -> np.ndarray:
    arr = np.frombuffer(raw, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        raise HTTPException(status_code=400, detail="Could not decode image")
    return img


def _serialize(face) -> dict:
    # normed_embedding is L2-normalized -> cosine distance works directly.
    return {
        "embedding": face.normed_embedding.astype(float).tolist(),
        "bbox": [float(x) for x in face.bbox.tolist()],
        "det_score": float(face.det_score),
    }


# ---- video helpers --------------------------------------------------------

def _download(url: str, path: str) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": "wsp-aiworker"})
    with urllib.request.urlopen(req, timeout=DOWNLOAD_TIMEOUT) as r, open(path, "wb") as f:
        shutil.copyfileobj(r, f)


def _ffprobe_duration(path: str) -> float:
    try:
        out = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration",
             "-of", "default=nw=1:nk=1", path],
            capture_output=True, text=True, timeout=30,
        )
        return float(out.stdout.strip())
    except Exception:
        return 0.0


def _extract_frames(path: str, out_dir: str) -> list[str]:
    """Extract up to VIDEO_MAX_FRAMES evenly-spaced frames as JPEGs. Uses the
    system ffmpeg (robust with HEVC/.mov, unlike opencv's bundled decoders)."""
    dur = _ffprobe_duration(path)
    if dur and dur > 0:
        interval = max(dur / VIDEO_MAX_FRAMES, 0.2)
        fps_expr = f"1/{interval:.4f}"
    else:
        fps_expr = "1/2"  # unknown duration -> one frame every 2s, capped below
    # scale=960:-2 -> cap the long edge at 960px, keep aspect ratio (height
    # rounds to even, which most codecs require); ffmpeg no-ops the filter if
    # the source is already smaller.
    scale = f"scale='min({VIDEO_FRAME_MAX_EDGE},iw)':'min({VIDEO_FRAME_MAX_EDGE},ih)':force_original_aspect_ratio=decrease"
    try:
        subprocess.run(
            ["ffmpeg", "-nostdin", "-i", path, "-vf", f"fps={fps_expr},{scale}",
             "-frames:v", str(VIDEO_MAX_FRAMES), "-q:v", "4",
             os.path.join(out_dir, "f_%03d.jpg")],
            capture_output=True, timeout=FFMPEG_TIMEOUT,
        )
    except subprocess.TimeoutExpired:
        pass  # keep whatever frames were written before the timeout
    return sorted(glob.glob(os.path.join(out_dir, "*.jpg")))


def _dedup_faces(faces: list) -> list:
    """Collapse the same person seen across frames into one embedding. Greedy:
    keep highest-confidence faces first, drop any close to one already kept."""
    kept: list = []
    for f in sorted(faces, key=lambda x: -float(x.det_score)):
        emb = f.normed_embedding
        if any(1.0 - float(np.dot(emb, k.normed_embedding)) < VIDEO_DEDUP_DISTANCE for k in kept):
            continue
        kept.append(f)
    return kept


# ---- routes ---------------------------------------------------------------

@app.on_event("startup")
def _warmup() -> None:
    get_engine()


@app.get("/health")
def health() -> dict:
    return {"status": "ok", "model": MODEL_NAME}


@app.post("/detect")
async def detect(file: UploadFile = File(...)) -> dict:
    img = _read_image(await file.read())
    faces = get_engine().get(img)
    h, w = img.shape[:2]
    return {"width": w, "height": h, "faces": [_serialize(f) for f in faces]}


@app.post("/embed-selfie")
async def embed_selfie(file: UploadFile = File(...)) -> dict:
    img = _read_image(await file.read())
    faces = get_engine().get(img)
    if not faces:
        raise HTTPException(status_code=422, detail="No face detected in selfie")

    # Pick the largest face (closest to camera) as the subject.
    def area(f):
        x1, y1, x2, y2 = f.bbox
        return (x2 - x1) * (y2 - y1)

    best = max(faces, key=area)
    return _serialize(best)


@app.post("/detect-video")
def detect_video(payload: dict = Body(...)) -> dict:
    """Download a video from payload['url'], sample frames, and return the
    unique faces found across them. Best-effort: callers treat any error as
    'no faces' so a video still stays viewable."""
    url = (payload or {}).get("url")
    if not url:
        raise HTTPException(status_code=400, detail="url is required")

    started = time.monotonic()
    with tempfile.TemporaryDirectory() as td:
        vid_path = os.path.join(td, "input")
        try:
            _download(url, vid_path)
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"could not download video: {e}")

        frame_dir = os.path.join(td, "frames")
        os.makedirs(frame_dir, exist_ok=True)
        frames = _extract_frames(vid_path, frame_dir)

        engine = get_engine()
        all_faces: list = []
        scanned = 0
        for fp in frames:
            # Stop once the wall-clock budget is spent — return what we have so
            # the web caller gets an answer before it times out. Whatever wasn't
            # scanned just isn't indexed; the video stays viewable regardless.
            if time.monotonic() - started > DETECT_BUDGET_S:
                break
            img = cv2.imread(fp)
            if img is not None:
                all_faces.extend(engine.get(img))
            scanned += 1

        unique = _dedup_faces(all_faces)
        return {
            "faces": [_serialize(f) for f in unique],
            "frames_scanned": scanned,
            "frames_total": len(frames),
            "budget_hit": time.monotonic() - started > DETECT_BUDGET_S,
        }
