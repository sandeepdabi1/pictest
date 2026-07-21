# Pinned Python so InsightFace/onnxruntime wheels resolve regardless of host.
FROM python:3.11-slim

# build-essential: insightface + stringzilla ship no prebuilt wheels for
# linux/arm64, so pip compiles them from C/Cython source and needs a toolchain.
# libglib2.0-0/libgl1/libgomp1: OpenCV + insightface runtime libs.
# ffmpeg: decodes videos (incl. iPhone HEVC/.mov) for /detect-video frame
# sampling — the bundled opencv decoders don't reliably handle HEVC.
RUN apt-get update && apt-get install -y --no-install-recommends \
        build-essential \
        libglib2.0-0 libgl1 libgomp1 \
        ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
# insightface's Cython extensions need numpy + Cython available at build time;
# pre-install them and build without isolation so the source builds can see them.
# Generous timeout/retries: onnxruntime + insightface wheels are large and the
# first pull can otherwise trip pip's default 15s socket timeout.
RUN pip install --no-cache-dir --upgrade pip setuptools wheel \
    && pip install --no-cache-dir --timeout 180 --retries 6 numpy==1.26.4 Cython \
    && pip install --no-cache-dir --no-build-isolation --timeout 180 --retries 6 -r requirements.txt

COPY main.py .

EXPOSE 8000
# Bind to $PORT when the host injects one (Railway/Render/etc.); default 8000 locally.
CMD ["sh", "-c", "uvicorn main:app --host 0.0.0.0 --port ${PORT:-8000}"]
