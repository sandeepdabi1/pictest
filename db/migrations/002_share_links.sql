-- Migration 002: shareable gallery links + QR codes.
-- Additive and idempotent — safe to run against a populated DB.
--
-- Every event gets a short, URL-safe, unguessable `share_slug`. Guests open
--   /g/<share_slug>
-- to reach a no-signup landing page (selfie match + browse + download). The slug
-- is the capability: rotating it (see POST /api/events/:id/share) instantly
-- revokes every previously shared link or printed QR code.

-- The slug generator: 8 random bytes -> base64url, padding stripped (~11 chars,
-- 64 bits of entropy). gen_random_bytes() comes from pgcrypto (enabled in init.sql).
ALTER TABLE events ADD COLUMN IF NOT EXISTS share_slug TEXT;

UPDATE events
   SET share_slug = replace(translate(encode(gen_random_bytes(8), 'base64'), '+/', '-_'), '=', '')
 WHERE share_slug IS NULL;

-- New rows auto-mint a slug even if the inserter doesn't supply one.
ALTER TABLE events
  ALTER COLUMN share_slug
  SET DEFAULT replace(translate(encode(gen_random_bytes(8), 'base64'), '+/', '-_'), '=', '');

ALTER TABLE events ALTER COLUMN share_slug SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_events_share_slug ON events(share_slug);
