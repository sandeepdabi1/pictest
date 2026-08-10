-- Migration 011: face search at scale — HNSW, watches, and person clusters.
-- Additive and idempotent — safe to run against a populated DB.
--
--   HNSW            replaces the ivfflat index. ivfflat partitions into `lists`
--                   buckets and probes a few, so recall degrades as the corpus
--                   outgrows the list count it was built for — and it needs
--                   rebuilding as data arrives. HNSW is a graph: recall stays
--                   high without retuning, and it is tunable per query via
--                   hnsw.ef_search instead of per index.
--   face_watches    a guest's embedding plus how to reach them, so "tell me when
--                   I show up" is answerable. The alternative everyone ships is
--                   a blast to every guest whenever anything uploads.
--   person_clusters groups an event's faces into people, so the photographer
--                   sees "42 guests" instead of 685 anonymous vectors.

/* ---- HNSW --------------------------------------------------------------- */

-- m / ef_construction are build-time quality knobs: 16/64 is pgvector's
-- recommended default and comfortably handles six figures of faces. Recall at
-- query time is then traded against latency with hnsw.ef_search, which
-- lib/faces.ts sets per connection — a per-query dial ivfflat never had.
CREATE INDEX IF NOT EXISTS idx_faces_embedding_hnsw
    ON faces USING hnsw (embedding vector_cosine_ops)
    WITH (m = 16, ef_construction = 64);

-- Dropped only after the replacement exists, so searches are never unindexed.
DROP INDEX IF EXISTS idx_faces_embedding;

-- Clustering and watch matching both scan an event's faces; this keeps that
-- from touching other events' vectors.
CREATE INDEX IF NOT EXISTS idx_faces_event_photo ON faces(event_id, photo_id);

/* ---- "notify me when I appear" ------------------------------------------ */

CREATE TABLE IF NOT EXISTS face_watches (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id    UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    -- The guest's face. This is the one place a selfie-derived vector is kept,
    -- and only because the guest explicitly asked to be told. The selfie image
    -- itself is still never written anywhere.
    embedding   vector(512) NOT NULL,
    label       TEXT,
    -- At least one is required; enforced in the route, not here, so a future
    -- push-token channel doesn't need a constraint change.
    email       TEXT,
    phone       TEXT,
    -- Signed anonymous guest key, so a visitor can see and cancel their own
    -- watch without an account.
    guest_key   TEXT NOT NULL,
    -- Off switch that survives the guest losing their cookie.
    unsubscribed_at TIMESTAMPTZ,
    last_notified_at TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- One watch per visitor per event: asking twice updates rather than stacking up
-- duplicate emails for the same face.
CREATE UNIQUE INDEX IF NOT EXISTS uq_face_watch_guest
    ON face_watches(event_id, guest_key);
CREATE INDEX IF NOT EXISTS idx_face_watches_event
    ON face_watches(event_id) WHERE unsubscribed_at IS NULL;

-- What each watch has already been told about, so a re-run of the notifier —
-- or two overlapping runs — cannot mail the same photo twice.
CREATE TABLE IF NOT EXISTS face_watch_hits (
    watch_id    UUID NOT NULL REFERENCES face_watches(id) ON DELETE CASCADE,
    photo_id    UUID NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
    distance    REAL,
    notified_at TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (watch_id, photo_id)
);
CREATE INDEX IF NOT EXISTS idx_watch_hits_pending
    ON face_watch_hits(watch_id) WHERE notified_at IS NULL;

/* ---- person clustering -------------------------------------------------- */

CREATE TABLE IF NOT EXISTS person_clusters (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id      UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    -- Named by the photographer; NULL until then, shown as "Person 3".
    label         TEXT,
    -- Mean of the member embeddings. Lets a new face be assigned by one
    -- comparison against each cluster rather than against every face.
    centroid      vector(512),
    face_count    INT NOT NULL DEFAULT 0,
    photo_count   INT NOT NULL DEFAULT 0,
    -- The face used as the thumbnail: highest detector score in the cluster.
    cover_face_id UUID,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_clusters_event
    ON person_clusters(event_id, face_count DESC);

ALTER TABLE faces
  ADD COLUMN IF NOT EXISTS cluster_id UUID REFERENCES person_clusters(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_faces_cluster ON faces(cluster_id) WHERE cluster_id IS NOT NULL;

-- Faces detected after the last clustering run need picking up; this is the
-- work queue for the incremental pass.
CREATE INDEX IF NOT EXISTS idx_faces_unclustered
    ON faces(event_id) WHERE cluster_id IS NULL;
