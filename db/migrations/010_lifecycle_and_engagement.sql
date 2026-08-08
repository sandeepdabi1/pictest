-- Migration 010: photo lifecycle, ingest metadata, and engagement.
-- Additive and idempotent — safe to run against a populated DB.
--
-- One migration rather than eight, because these features share rows and would
-- otherwise mean eight passes over the same tables:
--
--   Lifecycle   deleted_at / deleted_by / delete_reason — soft delete, so a
--               client's photo is recoverable. Plus photo_delete_requests, the
--               guest-initiated route into that same trash (a request that is
--               approved must land in the trash, never hard-delete).
--   Ingest      content_hash (duplicate detection), bytes, high_res, and
--               exif_scanned_at (the backfill's resume cursor).
--   Engagement  face_count and favorite_count denormalised onto the photo,
--               and photo_comments as a real table.

/* ---- photos: lifecycle -------------------------------------------------- */

ALTER TABLE photos
  -- NULL = live. Every read path must filter on this; see the list in
  -- web/lib/gallery-query.ts. Missing one is a leak or a wrong count.
  ADD COLUMN IF NOT EXISTS deleted_at    TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_by    UUID,
  -- 'owner' | 'guest_request' | 'duplicate'. Kept so the trash can explain
  -- itself — "you deleted this" reads very differently from "a guest asked".
  ADD COLUMN IF NOT EXISTS delete_reason TEXT;

/* ---- photos: ingest metadata -------------------------------------------- */

ALTER TABLE photos
  -- SHA-256 of the bytes the photographer chose, computed in the browser before
  -- upload. Hashing the *source* (not the compressed copy) means re-dragging the
  -- same folder is recognised whatever the quality setting was.
  ADD COLUMN IF NOT EXISTS content_hash    TEXT,
  ADD COLUMN IF NOT EXISTS bytes           BIGINT,
  -- True when uploaded with "Original quality", i.e. no client re-encode. Until
  -- now nothing recorded this, so a mixed event was indistinguishable after the
  -- fact and the ZIP's promise of "pristine originals" was unverifiable.
  ADD COLUMN IF NOT EXISTS high_res        BOOLEAN NOT NULL DEFAULT false,
  -- Set on every scan that reached a verdict. Distinguishes "checked, this file
  -- genuinely has no EXIF" from "never checked" — captured_at IS NULL conflates
  -- the two, which would make the backfill re-download the EXIF-less majority
  -- on every run and never terminate.
  ADD COLUMN IF NOT EXISTS exif_scanned_at TIMESTAMPTZ;

/* ---- photos: denormalised engagement counters --------------------------- */

ALTER TABLE photos
  -- Maintained by lib/process.ts alongside the faces rows it writes. Enables
  -- "group shots only" filtering without a join or a count per tile.
  ADD COLUMN IF NOT EXISTS face_count     INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS favorite_count INT NOT NULL DEFAULT 0;

/* ---- indexes ------------------------------------------------------------ */

-- /api/file resolves every original by storage_key and the table had no index
-- for it — a sequential scan on each protected fetch.
CREATE INDEX IF NOT EXISTS idx_photos_storage_key ON photos(storage_key);

-- Duplicate detection. Scoped to the event: the same frame legitimately appears
-- in two different weddings. Partial on deleted_at so a trashed photo does not
-- block re-uploading the same file, and on content_hash so the 700 existing
-- rows (all NULL) do not collide with each other.
CREATE UNIQUE INDEX IF NOT EXISTS uq_photos_event_content_hash
    ON photos(event_id, content_hash)
    WHERE content_hash IS NOT NULL AND deleted_at IS NULL;

-- The trash view. Partial, so it stays tiny — most photos are never deleted.
CREATE INDEX IF NOT EXISTS idx_photos_trash
    ON photos(event_id, deleted_at DESC)
    WHERE deleted_at IS NOT NULL;

-- The backfill's work queue. Collapses to near-nothing once it has run.
CREATE INDEX IF NOT EXISTS idx_photos_exif_unscanned
    ON photos(id) WHERE exif_scanned_at IS NULL;

-- Note on the keyset indexes from migration 009: they are left as-is. Deleted
-- photos are a small minority, so the planner filters them cheaply after the
-- index scan; making those three indexes partial would double the index count
-- for a saving that does not exist at this scale.

/* ---- guest delete requests ---------------------------------------------- */

-- A guest asks for a photo they appear in to be removed; the photographer
-- approves (which routes into the soft delete above) or rejects.
CREATE TABLE IF NOT EXISTS photo_delete_requests (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    photo_id     UUID NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
    -- Denormalised so the photographer's review list is one indexed read
    -- rather than a join through photos.
    event_id     UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    -- users.id when the guest has an account. No FK: guest rows are disposable
    -- and a vanished account must not delete the audit trail.
    requested_by UUID,
    -- Stable per-visitor key from the signed guest cookie, so an anonymous
    -- guest can be rate-limited and can't spam the same photo.
    requester_key TEXT NOT NULL,
    requester_label TEXT,
    reason       TEXT,
    status       TEXT NOT NULL DEFAULT 'pending',  -- pending | approved | rejected
    resolved_at  TIMESTAMPTZ,
    resolved_by  UUID,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- One open request per photo per requester; re-asking is a no-op, not a queue
-- of duplicates for the photographer to wade through.
CREATE UNIQUE INDEX IF NOT EXISTS uq_delete_request_open
    ON photo_delete_requests(photo_id, requester_key)
    WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_delete_requests_event
    ON photo_delete_requests(event_id, status, created_at DESC);

/* ---- comments ----------------------------------------------------------- */

-- A separate table rather than user_selections.comment, which is constrained
-- UNIQUE(user_id, photo_id) and so can only ever hold one comment per person
-- per photo — enough for "a note attached to a favourite", not for a thread.
-- The existing column is left untouched; nothing reads it but the CSV export.
CREATE TABLE IF NOT EXISTS photo_comments (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    photo_id     UUID NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
    event_id     UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    author_id    UUID,
    -- Shown next to the comment. Held here rather than joined so a deleted
    -- guest account doesn't turn the thread into rows of "unknown".
    author_label TEXT NOT NULL,
    body         TEXT NOT NULL,
    -- Photographer's moderation switch: hidden from guests, still visible to
    -- the owner, so removing something abusive isn't destructive.
    is_hidden    BOOLEAN NOT NULL DEFAULT false,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_comments_photo
    ON photo_comments(photo_id, created_at);
CREATE INDEX IF NOT EXISTS idx_comments_event
    ON photo_comments(event_id, created_at DESC);

/* ---- user_selections: event scoping ------------------------------------- */

-- Denormalised so "favourites in this event" and the photographer's picks view
-- don't have to join through photos on every read.
ALTER TABLE user_selections
  ADD COLUMN IF NOT EXISTS event_id   UUID,
  -- Present for a guest with no account; pairs with users.id being NULL.
  ADD COLUMN IF NOT EXISTS guest_key  TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Backfill event_id for the rows that already exist.
UPDATE user_selections s
   SET event_id = p.event_id
  FROM photos p
 WHERE p.id = s.photo_id AND s.event_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_selections_event
    ON user_selections(event_id, is_favorite)
    WHERE is_favorite = true;
CREATE INDEX IF NOT EXISTS idx_selections_photo
    ON user_selections(photo_id) WHERE is_favorite = true;

/* ---- events: per-event switches ----------------------------------------- */

ALTER TABLE events
  -- Seeds the "Original quality" checkbox, which until now reset on every page
  -- load because nothing persisted it anywhere.
  ADD COLUMN IF NOT EXISTS high_res_default      BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS allow_delete_requests BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS allow_comments        BOOLEAN NOT NULL DEFAULT false;

/* ---- backfill the counters --------------------------------------------- */

-- face_count for rows indexed before this column existed.
UPDATE photos p
   SET face_count = c.n
  FROM (SELECT photo_id, COUNT(*)::int AS n FROM faces GROUP BY photo_id) c
 WHERE c.photo_id = p.id AND p.face_count <> c.n;

UPDATE photos p
   SET favorite_count = c.n
  FROM (SELECT photo_id, COUNT(*)::int AS n
          FROM user_selections WHERE is_favorite = true GROUP BY photo_id) c
 WHERE c.photo_id = p.id AND p.favorite_count <> c.n;
