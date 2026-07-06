-- Migration 005: guest photo contributions.
-- Additive and idempotent — safe to run against a populated DB.
--
-- Turns an event from "photographer's proofs" into a shared album: when the
-- owner flips `allow_guest_uploads`, anyone holding the guest link (/g/<slug>)
-- can add their own photos. Contributions flow through the exact same async
-- pipeline as owner uploads (pending -> processing -> ready) and are indexed for
-- selfie matching like any other frame. See web/app/api/g/[slug]/upload.

-- Per-event switch. Off by default: existing events keep photographer-only upload
-- until the owner opts in from the share sheet.
ALTER TABLE events ADD COLUMN IF NOT EXISTS allow_guest_uploads BOOLEAN NOT NULL DEFAULT false;

-- Who added a photo. NULL = photographer/system (all pre-existing rows); a users.id
-- when a guest contributed it. Kept nullable and FK-free to match photographer_id,
-- so anonymous guest uploads (no session) are still recordable. Enables later
-- attribution ("added by …") and moderation ("remove this guest's uploads").
ALTER TABLE photos ADD COLUMN IF NOT EXISTS uploaded_by UUID;
CREATE INDEX IF NOT EXISTS idx_photos_uploaded_by ON photos(uploaded_by) WHERE uploaded_by IS NOT NULL;
