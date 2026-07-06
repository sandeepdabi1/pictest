-- Migration 006: folders / albums within an event.
-- Additive and idempotent — safe to run against a populated DB.
--
-- Big galleries browse better split into sections ("Ceremony", "Reception",
-- "Highlights"). A folder is just a named bucket inside one event; a photo lives
-- in at most one folder, and folder_id = NULL means "Unsorted" (every existing
-- photo starts here, so this migration changes nothing visible until the owner
-- creates folders and moves photos in). See web/app/api/events/[id]/folders.

CREATE TABLE IF NOT EXISTS folders (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id   UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    name       VARCHAR(120) NOT NULL,
    -- Manual tab order; ties break by created_at. Lower = earlier.
    position   INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_folders_event ON folders(event_id, position, created_at);

-- A photo's folder. ON DELETE SET NULL so deleting a folder just returns its
-- photos to "Unsorted" rather than destroying them.
ALTER TABLE photos
  ADD COLUMN IF NOT EXISTS folder_id UUID REFERENCES folders(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_photos_folder ON photos(folder_id) WHERE folder_id IS NOT NULL;
