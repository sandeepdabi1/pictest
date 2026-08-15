-- Migration 013: uploads that survive a dropped connection, imports that come
-- from somewhere other than a file picker, and a ceiling on both.
-- Additive and idempotent — safe to run against a populated DB.
--
-- The through-line is that "upload" has so far meant "a browser tab that must
-- stay open and connected until the last byte lands". Every failure we have
-- actually hit traces back to that assumption: a 4G drop restarts a 4GB album
-- from zero, closing the tab strands objects in the bucket with no row, and a
-- photographer whose photos are already in a Drive folder has to download them
-- to re-upload them. The three tables below break that assumption in three
-- directions, and daily_usage stops any of them being used to run up a bill.

/* ---- resumable uploads --------------------------------------------------- */

-- One row per multipart upload in flight.
--
-- S3 already tracks the parts — ListParts is the source of truth for what
-- landed, and we never duplicate that here, because a mirror of it would
-- inevitably disagree with it. What S3 cannot tell us is which of its upload
-- ids corresponds to the file the photographer just re-dragged: the id is
-- opaque and the key contains a fresh uuid every time makeKey() runs. That
-- mapping is the entire job of this table. Without it, "resume" degrades to
-- "start again with a different key", which is what we already do.
CREATE TABLE IF NOT EXISTS upload_sessions (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id    UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    -- users.id of whoever started it. No FK, matching event_members: a deleted
    -- account must not cascade away an in-flight upload's bookkeeping.
    user_id     UUID NOT NULL,

    -- The S3 key the parts are accumulating under, and the provider's opaque
    -- handle for the multipart upload. Both are needed to sign a part URL.
    storage_key TEXT NOT NULL,
    upload_id   TEXT NOT NULL,

    -- Digest of the SOURCE file (pre-compression), the same value photos.content_hash
    -- carries. This is the lookup key for resume: the browser hashes the file it
    -- was just handed and asks "is there an upload in flight for this?".
    content_hash TEXT,

    original_filename TEXT NOT NULL,
    relative_path     TEXT,
    total_bytes  BIGINT,
    part_size    INTEGER NOT NULL,
    high_res     BOOLEAN NOT NULL DEFAULT false,

    -- 'active' | 'completed' | 'aborted'. Rows are kept after completion for a
    -- short window so a duplicate complete() from a retrying client is a no-op
    -- lookup rather than a 404 that makes it re-upload.
    status      TEXT NOT NULL DEFAULT 'active',

    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Touched on every part signed, so the sweeper can tell a genuinely
    -- abandoned upload from one that is merely slow. A 4GB album on a bad
    -- connection can legitimately take hours; wall-clock age since creation
    -- would abort exactly those.
    last_active_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The resume lookup: one active session per (event, file). Partial, so a
-- completed upload of the same file doesn't block starting a new one — that is
-- what photos' own duplicate index is for, and it reports "already here"
-- rather than silently resuming into a finished upload.
CREATE UNIQUE INDEX IF NOT EXISTS idx_upload_sessions_resume
    ON upload_sessions (event_id, content_hash)
    WHERE status = 'active' AND content_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_upload_sessions_sweep
    ON upload_sessions (last_active_at) WHERE status = 'active';

/* ---- Google Drive import ------------------------------------------------- */

-- A photographer pointing us at a Drive folder instead of picking files.
--
-- Modelled as a job rather than a request because it cannot complete inside one
-- HTTP call: a 500-photo folder is tens of gigabytes moving Drive → us → B2,
-- and a serverless function gets 300 seconds. The job is drained in slices, by
-- whoever calls the drain endpoint next (the open browser tab, or cron if the
-- tab is gone), and its progress survives both.
CREATE TABLE IF NOT EXISTS drive_imports (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id    UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    user_id     UUID NOT NULL,
    folder_id   TEXT NOT NULL,      -- the Drive folder id parsed from the link
    folder_name TEXT,
    -- Destination folder inside the event, if the photographer chose one.
    target_folder_id UUID,

    -- 'pending' | 'running' | 'done' | 'failed' | 'cancelled'
    status      TEXT NOT NULL DEFAULT 'pending',
    total_files INTEGER NOT NULL DEFAULT 0,
    imported    INTEGER NOT NULL DEFAULT 0,
    failed      INTEGER NOT NULL DEFAULT 0,
    skipped     INTEGER NOT NULL DEFAULT 0,
    error       TEXT,

    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_drive_imports_event ON drive_imports(event_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_drive_imports_active
    ON drive_imports(status) WHERE status IN ('pending', 'running');

-- The per-file worklist. Enumerated once up front so the job has a real
-- denominator ("142 of 500") instead of a spinner, and so a drain slice can
-- claim rows without re-listing Drive every time.
CREATE TABLE IF NOT EXISTS drive_import_files (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    import_id  UUID NOT NULL REFERENCES drive_imports(id) ON DELETE CASCADE,
    file_id    TEXT NOT NULL,       -- Drive's file id
    name       TEXT NOT NULL,
    mime_type  TEXT,
    size_bytes BIGINT,

    -- 'pending' | 'importing' | 'done' | 'skipped' | 'failed'
    status     TEXT NOT NULL DEFAULT 'pending',
    photo_id   UUID,
    error      TEXT,
    attempts   INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Re-running the enumeration (a retried start, a resumed job) must not double
-- the worklist.
CREATE UNIQUE INDEX IF NOT EXISTS idx_drive_import_files_unique
    ON drive_import_files (import_id, file_id);
CREATE INDEX IF NOT EXISTS idx_drive_import_files_queue
    ON drive_import_files (import_id, status);

/* ---- daily quotas -------------------------------------------------------- */

-- One row per user per UTC day. Counters only — no limits stored here, because
-- limits change with plan and code and these rows are historical fact.
--
-- UTC rather than local: the day boundary has to be the same for the counter
-- and the check, and the server is the only place that reliably knows one.
CREATE TABLE IF NOT EXISTS daily_usage (
    user_id        UUID NOT NULL,
    day            DATE NOT NULL,
    uploads        INTEGER NOT NULL DEFAULT 0,
    bytes_uploaded BIGINT  NOT NULL DEFAULT 0,
    events_created INTEGER NOT NULL DEFAULT 0,
    drive_imports  INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day)
);

CREATE INDEX IF NOT EXISTS idx_daily_usage_day ON daily_usage(day);

/* ---- headless API tokens ------------------------------------------------- */

-- Lets something that is not a browser upload: the desktop watch-folder tool,
-- and anything else we build later that has no cookie jar.
--
-- Only the hash is stored. The plaintext is shown once at creation and is
-- unrecoverable afterwards — a stolen database therefore yields no working
-- tokens, which is the entire reason not to store them verbatim.
CREATE TABLE IF NOT EXISTS api_tokens (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID NOT NULL,
    name        TEXT NOT NULL,
    token_hash  TEXT NOT NULL UNIQUE,
    -- Shown in the UI so a photographer can tell two tokens apart without the
    -- secret ("wsp_live_…8f2c"). Not enough to authenticate with.
    token_hint  TEXT NOT NULL,
    -- Optional: pin a token to one event, so the laptop at a reception cannot
    -- write into a different wedding if it is stolen.
    event_id    UUID REFERENCES events(id) ON DELETE CASCADE,

    last_used_at TIMESTAMPTZ,
    revoked_at   TIMESTAMPTZ,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens(user_id) WHERE revoked_at IS NULL;

/* ---- watch-folder de-duplication ---------------------------------------- */

-- The desktop watcher re-scans its folder on every tick and would otherwise
-- re-upload everything it has already sent. content_hash on photos already
-- answers "do we hold this frame?", so the watcher asks that — this column
-- only records where a file came from, which is what makes an imported photo
-- distinguishable from a hand-uploaded one in the UI.
ALTER TABLE photos ADD COLUMN IF NOT EXISTS source TEXT;
COMMENT ON COLUMN photos.source IS
    'null = browser upload (the default), ''drive'' = Google Drive import, ''watch'' = desktop watch folder';
