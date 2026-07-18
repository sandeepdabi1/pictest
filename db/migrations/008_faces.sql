-- Migration 008: face vector store (InsightFace embeddings + pgvector search).
-- Additive and idempotent — safe to run against a populated DB.
-- (init.sql runs only on a fresh data dir; this is how existing instances —
--  e.g. the Neon production DB built from migrations — get the faces table.)

-- pgvector: cosine-distance search over 512-d face embeddings.
CREATE EXTENSION IF NOT EXISTS vector;

-- One row per detected face. 512-d embedding from InsightFace buffalo_l.
CREATE TABLE IF NOT EXISTS faces (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    photo_id   UUID NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
    event_id   UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    embedding  vector(512) NOT NULL,
    bbox       JSONB,           -- [x1,y1,x2,y2]
    det_score  REAL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_faces_event ON faces(event_id);

-- Cosine-distance ANN index (matches faces.ts's `<=>` search). Lists tuned for
-- small/MVP datasets; raise as the corpus grows.
CREATE INDEX IF NOT EXISTS idx_faces_embedding
    ON faces USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100);
