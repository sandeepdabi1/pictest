-- Migration 003: asynchronous photo processing.
-- Additive and idempotent — safe to run against a populated DB.
--
-- Uploads used to store + watermark + face-detect every file inside the single
-- HTTP request, so large/high-res batches timed out ("TypeError: Load failed").
-- Now /api/upload only stores the pristine original and inserts a 'pending' row;
-- a background pass (web/lib/process.ts, triggered via after() on upload and the
-- /api/process endpoint) generates the watermarked web copy and runs detection,
-- moving the row pending -> processing -> ready (or failed after retries).

ALTER TABLE photos ADD COLUMN IF NOT EXISTS status   TEXT NOT NULL DEFAULT 'ready';
ALTER TABLE photos ADD COLUMN IF NOT EXISTS attempts INT  NOT NULL DEFAULT 0;
ALTER TABLE photos ADD COLUMN IF NOT EXISTS error    TEXT;

-- Existing rows predate async processing and are already fully processed, so the
-- 'ready' default leaves them untouched. New uploads insert status='pending'.

-- Worker lookup: claim the oldest pending photo for an event, cheaply.
CREATE INDEX IF NOT EXISTS idx_photos_status ON photos(event_id, status, uploaded_at);
