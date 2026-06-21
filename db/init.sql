-- PicTest schema. Collapses relational + vector store into Postgres + pgvector.
CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS vector;     -- pgvector

-- Events / Groups -----------------------------------------------------------
CREATE TABLE IF NOT EXISTS events (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    photographer_id UUID NOT NULL DEFAULT gen_random_uuid(),
    name            VARCHAR(255) NOT NULL,
    privacy_type    VARCHAR(50)  NOT NULL DEFAULT 'public', -- 'personal_group' | 'big_public'
    allow_downloads BOOLEAN      NOT NULL DEFAULT false,
    watermark_url   TEXT,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- Photos --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS photos (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id           UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    original_filename  VARCHAR(512) NOT NULL,
    relative_path      TEXT,                       -- preserves one-shot folder hierarchy
    storage_key        TEXT NOT NULL,              -- pristine original (zero-loss)
    web_key            TEXT,                       -- compressed/watermarked web view
    width              INT,
    height             INT,
    indexed            BOOLEAN NOT NULL DEFAULT false, -- faces extracted yet?
    uploaded_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_photos_event ON photos(event_id);

-- Faces (vector store) ------------------------------------------------------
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
-- Cosine-distance ANN index. Lists tuned for small/MVP datasets.
CREATE INDEX IF NOT EXISTS idx_faces_embedding
    ON faces USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100);

-- Client review / selection workflow ----------------------------------------
CREATE TABLE IF NOT EXISTS user_selections (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID NOT NULL,
    photo_id    UUID NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
    is_favorite BOOLEAN NOT NULL DEFAULT false,
    comment     TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, photo_id)
);
