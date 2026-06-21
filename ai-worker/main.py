"""PicTest AI worker: face detection + 512-d embeddings via InsightFace.

Endpoints:
  GET  /health        -> readiness
  POST /detect        -> all faces in an image (embeddings + bboxes)
  POST /embed-selfie  -> single best/largest face embedding (for selfie queries)
"""
import os
import io

import cv2
import numpy as np
from fastapi import FastAPI, File, HTTPException, UploadFile
from insightface.app import FaceAnalysis

MODEL_NAME = os.environ.get("INSIGHTFACE_MODEL", "buffalo_l")

app = FastAPI(title="PicTest AI Worker")
_engine: FaceAnalysis | None = None


def get_engine() -> FaceAnalysis:
    global _engine
    if _engine is None:
        engine = FaceAnalysis(name=MODEL_NAME, providers=["CPUExecutionProvider"])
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
