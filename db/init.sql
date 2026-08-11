-- PicTest schema. Collapses relational + vector store into Postgres + pgvector.
CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS vector;     -- pgvector

-- Accounts ------------------------------------------------------------------
-- Photographers own events; guests favorite/comment on photos. (See also
-- db/migrations/001_auth.sql, which adds this to already-populated instances.)
CREATE TABLE IF NOT EXISTS users (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    role              VARCHAR(20)  NOT NULL DEFAULT 'photographer', -- 'photographer' | 'guest'
    name              VARCHAR(255) NOT NULL,
    email             VARCHAR(320) UNIQUE,            -- NULL for anonymous guests
    phone             VARCHAR(40),
    password_hash     TEXT,                            -- NULL for guests (no password)
    login_type        VARCHAR(20)  NOT NULL DEFAULT 'email',
    is_email_verified BOOLEAN      NOT NULL DEFAULT false,
    -- Preferred photo order across all of this photographer's own events.
    -- NULL = follow each event's own setting. (migration 009)
    sort_strategy     TEXT,
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

-- Events / Groups -----------------------------------------------------------
CREATE TABLE IF NOT EXISTS events (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    photographer_id UUID NOT NULL DEFAULT gen_random_uuid(),
    name            VARCHAR(255) NOT NULL,
    privacy_type    VARCHAR(50)  NOT NULL DEFAULT 'public', -- 'personal_group' | 'big_public'
    allow_downloads BOOLEAN      NOT NULL DEFAULT false,
    -- When true, anyone with the guest link (/g/<share_slug>) can contribute
    -- photos too. See db/migrations/005_guest_uploads.sql.
    allow_guest_uploads BOOLEAN  NOT NULL DEFAULT false,
    watermark_url   TEXT,
    -- Short, URL-safe, unguessable token for guest links (/g/<share_slug>) and
    -- QR codes. Rotating it (see db/migrations/002) revokes old links. ~64 bits.
    share_slug      TEXT NOT NULL UNIQUE
                    DEFAULT replace(translate(encode(gen_random_bytes(8), 'base64'), '+/', '-_'), '=', ''),
    -- Presentation + access gates (see db/migrations/009_gallery_settings.sql
    -- for the rationale on each, and web/lib/gallery.ts for the valid values).
    sort_strategy       TEXT    NOT NULL DEFAULT 'UPLOADED_AT_DESC',
    theme               TEXT    NOT NULL DEFAULT 'contact',
    is_archived         BOOLEAN NOT NULL DEFAULT false,
    see_previous_photos BOOLEAN NOT NULL DEFAULT true,
    -- scrypt hashes (same format as users.password_hash); NULL = gate disabled.
    gallery_password_hash TEXT,
    download_pin_hash     TEXT,
    -- Second, independently revocable share link that skips the password gate.
    anonymous_slug      TEXT,
    -- Explicit cover + normalised 0..1 crop anchor (0.5/0.5 = centre).
    cover_photo_id      UUID,
    cover_focal_x       REAL    NOT NULL DEFAULT 0.5,
    cover_focal_y       REAL    NOT NULL DEFAULT 0.5,
    -- Per-event guest capabilities (migration 010).
    high_res_default      BOOLEAN NOT NULL DEFAULT false,
    allow_delete_requests BOOLEAN NOT NULL DEFAULT true,
    allow_comments        BOOLEAN NOT NULL DEFAULT false,
    -- Membership + access (migration 012). The single guest-uploads boolean
    -- split into the three questions it was conflating, plus a spoken join code.
    join_code             TEXT,
    join_code_expires_at  TIMESTAMPTZ,
    link_joins_directly   BOOLEAN NOT NULL DEFAULT true,
    invite_only           BOOLEAN NOT NULL DEFAULT false,
    guest_folder_only     BOOLEAN NOT NULL DEFAULT false,
    original_creator      UUID,      -- survives an ownership transfer
    -- Bumped to invalidate every outstanding signed image URL at once.
    media_key_version     INT NOT NULL DEFAULT 1,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);
-- Partial: most events have no anonymous link, and NULLs must not collide.
CREATE UNIQUE INDEX IF NOT EXISTS uq_events_anonymous_slug
    ON events(anonymous_slug) WHERE anonymous_slug IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_events_photographer_archived
    ON events(photographer_id, is_archived, created_at DESC);
-- Join codes are unique globally, not per event: a guest reading a code aloud
-- shouldn't also have to say which gallery it belongs to.
CREATE UNIQUE INDEX IF NOT EXISTS uq_events_join_code
    ON events(join_code) WHERE join_code IS NOT NULL;

-- Who is in an event, and what they may do (migration 012). Before this,
-- holding the share link WAS the permission and everyone holding it was
-- identical — see web/lib/membership.ts.
CREATE TABLE IF NOT EXISTS event_members (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id   UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    user_id    UUID NOT NULL,          -- no FK: guest rows are disposable
    role       TEXT NOT NULL DEFAULT 'guest',  -- owner | admin | guest
    can_upload BOOLEAN NOT NULL DEFAULT false,
    all_photos BOOLEAN NOT NULL DEFAULT true,
    is_muted   BOOLEAN NOT NULL DEFAULT false,
    blocked_at TIMESTAMPTZ,            -- set, not deleted, so they can't rejoin
    blocked_by UUID,
    display_name TEXT,
    joined_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_event_member ON event_members(event_id, user_id);
CREATE INDEX IF NOT EXISTS idx_members_event
    ON event_members(event_id, role) WHERE blocked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_members_user ON event_members(user_id);

-- "Can I see this?" for a private or invite-only gallery.
CREATE TABLE IF NOT EXISTS event_access_requests (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id     UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    user_id      UUID,
    requester_key TEXT NOT NULL,       -- signed anonymous guest key
    requester_label TEXT,
    message      TEXT,
    status       TEXT NOT NULL DEFAULT 'pending',
    resolved_at  TIMESTAMPTZ,
    resolved_by  UUID,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_access_request_open
    ON event_access_requests(event_id, requester_key) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_access_requests_event
    ON event_access_requests(event_id, status, created_at DESC);

-- Handing a gallery to the couple. Two-sided: an event carries storage cost and
-- responsibility for other people's photographs, so it can't be pushed onto
-- someone who hasn't accepted.
CREATE TABLE IF NOT EXISTS event_transfers (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id     UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    from_user_id UUID NOT NULL,
    to_user_id   UUID,
    to_email     TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'pending',
    token        TEXT NOT NULL,        -- the link in the email IS the credential
    expires_at   TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '14 days'),
    resolved_at  TIMESTAMPTZ,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_transfer_token ON event_transfers(token);
CREATE UNIQUE INDEX IF NOT EXISTS uq_transfer_open
    ON event_transfers(event_id) WHERE status = 'pending';

-- Studio staff, granted across ALL of the owner's events at once.
CREATE TABLE IF NOT EXISTS user_delegates (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id    UUID NOT NULL,
    delegate_id UUID NOT NULL,
    access      TEXT NOT NULL DEFAULT 'upload',  -- upload | manage | full
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_delegate ON user_delegates(owner_id, delegate_id);
CREATE INDEX IF NOT EXISTS idx_delegates_of ON user_delegates(delegate_id);

-- Folders / albums ----------------------------------------------------------
-- Named buckets inside an event ("Ceremony", "Highlights"). A photo lives in at
-- most one; folder_id = NULL means "Unsorted". See db/migrations/006_folders.sql.
CREATE TABLE IF NOT EXISTS folders (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id   UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    name       VARCHAR(120) NOT NULL,
    position   INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_folders_event ON folders(event_id, position, created_at);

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
    -- Who added this frame: NULL = photographer/system, else a users.id for a
    -- guest contribution. See db/migrations/005_guest_uploads.sql.
    uploaded_by        UUID,
    -- Which folder/album it's filed under; NULL = Unsorted. (migration 006)
    folder_id          UUID REFERENCES folders(id) ON DELETE SET NULL,
    indexed            BOOLEAN NOT NULL DEFAULT false, -- faces extracted yet?
    -- Async processing lifecycle: 'pending' -> 'processing' -> 'ready' | 'failed'.
    -- Upload stores the original as 'pending'; a background pass (lib/process.ts)
    -- watermarks + detects faces. See db/migrations/003_async_processing.sql.
    status             TEXT NOT NULL DEFAULT 'ready',
    attempts           INT  NOT NULL DEFAULT 0,
    error              TEXT,
    -- EXIF DateTimeOriginal, when the file carried one (migration 009). NULL for
    -- screenshots, forwards and most video; every read path COALESCEs to
    -- uploaded_at, which also keeps the sort key NOT NULL for keyset paging.
    captured_at        TIMESTAMPTZ,
    -- Lifecycle + ingest metadata + engagement counters (migration 010).
    deleted_at         TIMESTAMPTZ,
    deleted_by         UUID,
    delete_reason      TEXT,               -- 'owner' | 'guest_request' | 'duplicate'
    content_hash       TEXT,               -- SHA-256 of the source file, from the browser
    bytes              BIGINT,
    high_res           BOOLEAN NOT NULL DEFAULT false,
    exif_scanned_at    TIMESTAMPTZ,        -- backfill resume cursor
    face_count         INT NOT NULL DEFAULT 0,
    favorite_count     INT NOT NULL DEFAULT 0,
    uploaded_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_photos_event ON photos(event_id);
CREATE INDEX IF NOT EXISTS idx_photos_status ON photos(event_id, status, uploaded_at);

-- Deferred to here because events is declared before photos exists.
ALTER TABLE events
  DROP CONSTRAINT IF EXISTS events_cover_photo_id_fkey;
ALTER TABLE events
  ADD CONSTRAINT events_cover_photo_id_fkey
  FOREIGN KEY (cover_photo_id) REFERENCES photos(id) ON DELETE SET NULL;

-- Keyset-pagination indexes: one per sort key, each ending in id so the
-- (sort_key, id) row comparison in web/lib/gallery.ts is a plain index scan.
-- Both directions come off the same btree.
CREATE INDEX IF NOT EXISTS idx_photos_event_uploaded
    ON photos(event_id, uploaded_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_photos_event_captured
    ON photos(event_id, (COALESCE(captured_at, uploaded_at)) DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_photos_event_name
    ON photos(event_id, original_filename ASC, id ASC);

-- /api/file resolves originals by storage_key on every protected fetch.
CREATE INDEX IF NOT EXISTS idx_photos_storage_key ON photos(storage_key);
-- Duplicate detection, scoped per event and to live rows.
CREATE UNIQUE INDEX IF NOT EXISTS uq_photos_event_content_hash
    ON photos(event_id, content_hash)
    WHERE content_hash IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_photos_trash
    ON photos(event_id, deleted_at DESC) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_photos_exif_unscanned
    ON photos(id) WHERE exif_scanned_at IS NULL;

-- Guest-initiated removal requests; approving routes into the soft delete above.
CREATE TABLE IF NOT EXISTS photo_delete_requests (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    photo_id        UUID NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
    event_id        UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    requested_by    UUID,
    requester_key   TEXT NOT NULL,          -- signed anonymous guest key
    requester_label TEXT,
    reason          TEXT,
    status          TEXT NOT NULL DEFAULT 'pending', -- pending|approved|rejected
    resolved_at     TIMESTAMPTZ,
    resolved_by     UUID,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_delete_request_open
    ON photo_delete_requests(photo_id, requester_key) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_delete_requests_event
    ON photo_delete_requests(event_id, status, created_at DESC);

-- Comment threads. Separate from user_selections.comment, which is
-- UNIQUE(user_id, photo_id) and so holds only one note per person per photo.
CREATE TABLE IF NOT EXISTS photo_comments (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    photo_id     UUID NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
    event_id     UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    author_id    UUID,
    author_label TEXT NOT NULL,
    body         TEXT NOT NULL,
    is_hidden    BOOLEAN NOT NULL DEFAULT false,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_comments_photo ON photo_comments(photo_id, created_at);
CREATE INDEX IF NOT EXISTS idx_comments_event ON photo_comments(event_id, created_at DESC);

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
-- Cosine-distance ANN index (migration 011). HNSW rather than ivfflat: recall
-- holds as the corpus grows without rebuilding, and it is tunable per query via
-- hnsw.ef_search rather than per index. See web/lib/faces.ts.
CREATE INDEX IF NOT EXISTS idx_faces_embedding_hnsw
    ON faces USING hnsw (embedding vector_cosine_ops)
    WITH (m = 16, ef_construction = 64);
CREATE INDEX IF NOT EXISTS idx_faces_event_photo ON faces(event_id, photo_id);

-- People: an event's faces grouped into guests (migration 011).
CREATE TABLE IF NOT EXISTS person_clusters (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id      UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    label         TEXT,                     -- named by the photographer
    centroid      vector(512),
    face_count    INT NOT NULL DEFAULT 0,
    photo_count   INT NOT NULL DEFAULT 0,
    cover_face_id UUID,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_clusters_event ON person_clusters(event_id, face_count DESC);

ALTER TABLE faces
  ADD COLUMN IF NOT EXISTS cluster_id UUID REFERENCES person_clusters(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_faces_cluster ON faces(cluster_id) WHERE cluster_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_faces_unclustered ON faces(event_id) WHERE cluster_id IS NULL;

-- "Tell me when I appear": the one place a selfie-derived vector is kept, and
-- only because the guest asked. The image itself is still never stored.
CREATE TABLE IF NOT EXISTS face_watches (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id    UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    embedding   vector(512) NOT NULL,
    label       TEXT,
    email       TEXT,
    phone       TEXT,
    guest_key   TEXT NOT NULL,
    unsubscribed_at  TIMESTAMPTZ,
    last_notified_at TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_face_watch_guest ON face_watches(event_id, guest_key);
CREATE INDEX IF NOT EXISTS idx_face_watches_event
    ON face_watches(event_id) WHERE unsubscribed_at IS NULL;

-- What each watch was already told about, so a retry cannot mail twice.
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

-- Client review / selection workflow ----------------------------------------
CREATE TABLE IF NOT EXISTS user_selections (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID NOT NULL,
    photo_id    UUID NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
    is_favorite BOOLEAN NOT NULL DEFAULT false,
    comment     TEXT,
    -- Denormalised event, plus the signed key that identifies a guest with no
    -- account, so anonymous favourites are editable and counted once.
    event_id    UUID,
    guest_key   TEXT,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, photo_id)
);
CREATE INDEX IF NOT EXISTS idx_selections_event
    ON user_selections(event_id, is_favorite) WHERE is_favorite = true;
CREATE INDEX IF NOT EXISTS idx_selections_photo
    ON user_selections(photo_id) WHERE is_favorite = true;

-- One-time login codes + rate limiting (see migrations/004) ----------------
CREATE TABLE IF NOT EXISTS otp_codes (
    identifier  TEXT PRIMARY KEY,              -- 'email:a@b.c' | 'phone:+91…'
    code_hash   TEXT NOT NULL,                 -- HMAC-SHA256, never the code itself
    attempts    INT NOT NULL DEFAULT 0,
    expires_at  TIMESTAMPTZ NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Fixed-window counters keyed by "<route>:<ip-or-identifier>". DB-backed so it
-- works across serverless instances (in-memory state doesn't on Vercel).
CREATE TABLE IF NOT EXISTS rate_limits (
    key          TEXT PRIMARY KEY,
    window_start TIMESTAMPTZ NOT NULL DEFAULT now(),
    count        INT NOT NULL DEFAULT 1
);

-- Phone-OTP find-or-create needs phone uniqueness (emails already have it).
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_phone ON users(phone) WHERE phone IS NOT NULL;

-- Payments (download paywall via Razorpay; see migrations/007) --------------
-- A verified payment flips events.allow_downloads = true. One row per order.
CREATE TABLE IF NOT EXISTS payments (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id            UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    purpose             TEXT NOT NULL DEFAULT 'downloads',
    razorpay_order_id   TEXT NOT NULL,
    razorpay_payment_id TEXT,
    amount              INT  NOT NULL,              -- paise
    currency            TEXT NOT NULL DEFAULT 'INR',
    status              TEXT NOT NULL DEFAULT 'created', -- 'created' | 'paid' | 'failed'
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_order ON payments(razorpay_order_id);
CREATE INDEX IF NOT EXISTS idx_payments_event ON payments(event_id, status);
