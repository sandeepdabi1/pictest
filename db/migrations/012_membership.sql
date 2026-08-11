-- Migration 012: who is in an event, and what they may do.
-- Additive and idempotent — safe to run against a populated DB.
--
-- Until now access was purely slug-based: holding the link WAS the permission,
-- and everyone holding it was identical. That works for "here are the photos"
-- and breaks the moment anyone needs to be different from anyone else — a
-- second shooter who may upload but not own, a guest who should be muted, a
-- person who should be removed without revoking the link for two hundred others.
--
-- event_members is the guest list that makes those distinguishable. Everything
-- else here hangs off it.

/* ---- membership --------------------------------------------------------- */

CREATE TABLE IF NOT EXISTS event_members (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id   UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    -- users.id. No FK: guest rows are disposable and a deleted account must not
    -- silently erase the fact that somebody was in the event.
    user_id    UUID NOT NULL,

    -- 'owner'  — exactly one, the photographer. Can do everything.
    -- 'admin'  — a second shooter: upload, organise, but cannot delete the
    --            event or change ownership.
    -- 'guest'  — view, and whatever the event's switches allow.
    role       TEXT NOT NULL DEFAULT 'guest',

    -- Per-member overrides, so one person can be treated differently without
    -- moving them to another role.
    can_upload BOOLEAN NOT NULL DEFAULT false,
    -- Some galleries only show a guest the photos they appear in; this lifts
    -- that for a particular person (the couple, the mother of the bride).
    all_photos BOOLEAN NOT NULL DEFAULT true,
    is_muted   BOOLEAN NOT NULL DEFAULT false,
    -- Set rather than deleted, so a blocked person cannot simply rejoin with
    -- the same link and reappear as a fresh member.
    blocked_at TIMESTAMPTZ,
    blocked_by UUID,

    display_name TEXT,
    joined_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at TIMESTAMPTZ
);
-- One membership per person per event; joining twice updates rather than
-- duplicating.
CREATE UNIQUE INDEX IF NOT EXISTS uq_event_member
    ON event_members(event_id, user_id);
CREATE INDEX IF NOT EXISTS idx_members_event
    ON event_members(event_id, role) WHERE blocked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_members_user ON event_members(user_id);

-- Backfill: every existing event's photographer becomes its owner, so nothing
-- that already works starts failing a permission check the moment this lands.
INSERT INTO event_members (event_id, user_id, role, can_upload, all_photos)
SELECT e.id, e.photographer_id, 'owner', true, true
  FROM events e
 WHERE e.photographer_id IS NOT NULL
ON CONFLICT (event_id, user_id) DO NOTHING;

/* ---- events: join code and the three access switches -------------------- */

ALTER TABLE events
  -- Six characters a guest can read aloud across a noisy reception. The long
  -- share_slug stays for QR codes and links; this is for saying out loud, and
  -- the two are deliberately separate — a code short enough to speak is short
  -- enough to guess, so it grants far less on its own (see join_code_expires_at).
  ADD COLUMN IF NOT EXISTS join_code            TEXT,
  ADD COLUMN IF NOT EXISTS join_code_expires_at TIMESTAMPTZ,

  -- The single allow_guest_uploads boolean split into the three questions it
  -- was conflating:
  --   link_joins_directly  is holding the link enough, or must someone approve?
  --   invite_only          can anyone request access at all?
  --   guest_folder_only    can guests see the whole gallery, or only what they
  --                        contributed and appear in?
  ADD COLUMN IF NOT EXISTS link_joins_directly  BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS invite_only          BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS guest_folder_only    BOOLEAN NOT NULL DEFAULT false,

  -- Survives an ownership transfer. A studio that hands a gallery to the couple
  -- still built it, and support questions still come back to them.
  ADD COLUMN IF NOT EXISTS original_creator     UUID,

  -- Bumped to invalidate every outstanding signed photo URL for this event at
  -- once — the revoke that rotating share_slug alone could never achieve,
  -- because an image URL that has already been handed out keeps working.
  ADD COLUMN IF NOT EXISTS media_key_version    INT NOT NULL DEFAULT 1;

UPDATE events SET original_creator = photographer_id
 WHERE original_creator IS NULL AND photographer_id IS NOT NULL;

-- Partial unique: most events have no code yet, and NULLs must not collide.
-- Uniqueness is global, not per-event: a spoken code is useless if the guest
-- also has to say which gallery it belongs to.
CREATE UNIQUE INDEX IF NOT EXISTS uq_events_join_code
    ON events(join_code) WHERE join_code IS NOT NULL;

/* ---- access requests ---------------------------------------------------- */

-- "Can I see this?" for a private or invite-only gallery. Distinct from
-- photo_delete_requests, which is about removing something already published.
CREATE TABLE IF NOT EXISTS event_access_requests (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id     UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    user_id      UUID,
    -- Signed anonymous guest key, so somebody with no account can still ask and
    -- be rate-limited.
    requester_key TEXT NOT NULL,
    requester_label TEXT,
    message      TEXT,
    status       TEXT NOT NULL DEFAULT 'pending', -- pending | approved | rejected
    resolved_at  TIMESTAMPTZ,
    resolved_by  UUID,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_access_request_open
    ON event_access_requests(event_id, requester_key) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_access_requests_event
    ON event_access_requests(event_id, status, created_at DESC);

/* ---- ownership transfer ------------------------------------------------- */

-- Two-sided on purpose: an event carries storage cost and legal responsibility
-- for other people's photographs, so it cannot be pushed onto someone who has
-- not accepted it.
CREATE TABLE IF NOT EXISTS event_transfers (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id     UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    from_user_id UUID NOT NULL,
    -- Resolved from an email at request time, or NULL when the recipient has no
    -- account yet and must sign up first.
    to_user_id   UUID,
    to_email     TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'pending', -- pending | accepted | rejected | cancelled
    -- Unguessable acceptance token, so the link in the email is the credential.
    token        TEXT NOT NULL,
    expires_at   TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '14 days'),
    resolved_at  TIMESTAMPTZ,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_transfer_token ON event_transfers(token);
CREATE UNIQUE INDEX IF NOT EXISTS uq_transfer_open
    ON event_transfers(event_id) WHERE status = 'pending';

/* ---- delegates (team accounts) ------------------------------------------ */

-- A studio's staff, granted across ALL of the owner's events rather than one at
-- a time — which is the difference between "team login" and "add this person to
-- forty galleries by hand".
CREATE TABLE IF NOT EXISTS user_delegates (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id    UUID NOT NULL,
    delegate_id UUID NOT NULL,
    -- 'upload'  — add photos, nothing else.
    -- 'manage'  — organise, edit settings, answer requests.
    -- 'full'    — everything except transferring or deleting the account.
    access      TEXT NOT NULL DEFAULT 'upload',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_delegate ON user_delegates(owner_id, delegate_id);
CREATE INDEX IF NOT EXISTS idx_delegates_of ON user_delegates(delegate_id);
