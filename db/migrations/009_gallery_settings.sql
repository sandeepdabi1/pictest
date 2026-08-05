-- Migration 009: gallery presentation, ordering, and access gates.
-- Additive and idempotent — safe to run against a populated DB.
--
-- Bundles ten related features that all hang off the event row, so existing
-- instances take one migration rather than ten:
--   * captured_at         — EXIF capture time, so a multi-photographer take can
--                           be ordered as it was actually shot, not as uploaded.
--   * sort_strategy       — per-event default order, plus users.sort_strategy as
--                           the photographer's own override across every event.
--   * gallery_password    — optional gate on the whole guest gallery.
--   * download_pin        — separate 4-digit gate on downloads only, so a client
--                           can browse freely but not hand the ZIP to anyone.
--   * anonymous_slug      — a second, independently revocable link that skips the
--                           password (WhatsApp-friendly). NULL = disabled.
--   * theme               — one of four gallery presets (see web/lib/gallery.ts).
--   * is_archived         — hide a finished wedding from the dashboard.
--   * see_previous_photos — whether a guest arriving today sees earlier uploads.
--   * cover_photo_id      — explicit cover, instead of "newest photo wins".
--   * cover_focal_x/y     — where to anchor the crop, so the couple stays centred
--                           at every aspect ratio.

/* ---- photos: EXIF capture time ------------------------------------------ */

-- NULL for anything uploaded before this migration and for files with no EXIF
-- (screenshots, WhatsApp forwards, most videos). Every read path falls back to
-- uploaded_at via COALESCE, which also keeps the sort key NOT NULL and
-- therefore safe for keyset pagination.
ALTER TABLE photos ADD COLUMN IF NOT EXISTS captured_at TIMESTAMPTZ;

/* ---- events: presentation + access -------------------------------------- */

ALTER TABLE events
  ADD COLUMN IF NOT EXISTS sort_strategy       TEXT    NOT NULL DEFAULT 'UPLOADED_AT_DESC',
  ADD COLUMN IF NOT EXISTS theme               TEXT    NOT NULL DEFAULT 'contact',
  ADD COLUMN IF NOT EXISTS is_archived         BOOLEAN NOT NULL DEFAULT false,
  -- Default true = today's behaviour (everyone sees the whole gallery).
  ADD COLUMN IF NOT EXISTS see_previous_photos BOOLEAN NOT NULL DEFAULT true,
  -- scrypt hashes, same format as users.password_hash. NULL = gate disabled.
  ADD COLUMN IF NOT EXISTS gallery_password_hash TEXT,
  ADD COLUMN IF NOT EXISTS download_pin_hash     TEXT,
  -- Second share link that bypasses gallery_password. NULL = not issued.
  -- Setting it back to NULL revokes instantly, without touching share_slug.
  ADD COLUMN IF NOT EXISTS anonymous_slug      TEXT,
  ADD COLUMN IF NOT EXISTS cover_photo_id      UUID REFERENCES photos(id) ON DELETE SET NULL,
  -- Normalised 0..1 object-position for the cover crop. 0.5/0.5 = centre.
  ADD COLUMN IF NOT EXISTS cover_focal_x       REAL    NOT NULL DEFAULT 0.5,
  ADD COLUMN IF NOT EXISTS cover_focal_y       REAL    NOT NULL DEFAULT 0.5;

-- Partial unique index (not a UNIQUE constraint): many events legitimately have
-- no anonymous link, and NULLs must not collide.
CREATE UNIQUE INDEX IF NOT EXISTS uq_events_anonymous_slug
    ON events(anonymous_slug) WHERE anonymous_slug IS NOT NULL;

-- The dashboard lists live events first and archived ones only on request.
CREATE INDEX IF NOT EXISTS idx_events_photographer_archived
    ON events(photographer_id, is_archived, created_at DESC);

/* ---- users: personal sort preference ------------------------------------ */

-- NULL = "follow whatever each event is set to". Set = this photographer's
-- preferred order everywhere, overriding the per-event default in their own
-- dashboard (guests always get the event's own setting).
ALTER TABLE users ADD COLUMN IF NOT EXISTS sort_strategy TEXT;

/* ---- keyset pagination indexes ------------------------------------------ */

-- One composite index per sort key, each ending in id so the (sort_key, id)
-- row comparison in web/lib/gallery.ts is an index scan rather than a sort of
-- the whole event. Both directions are served by the same index — Postgres can
-- walk a btree backwards.
CREATE INDEX IF NOT EXISTS idx_photos_event_uploaded
    ON photos(event_id, uploaded_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_photos_event_captured
    ON photos(event_id, (COALESCE(captured_at, uploaded_at)) DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_photos_event_name
    ON photos(event_id, original_filename ASC, id ASC);
