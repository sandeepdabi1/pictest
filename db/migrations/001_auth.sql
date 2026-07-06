-- Migration 001: authentication / accounts.
-- Additive and idempotent — safe to run against a populated DB.
-- (init.sql runs only on a fresh data dir; this is how existing instances get the change.)

-- Accounts: photographers own events; guests favorite/comment on photos.
CREATE TABLE IF NOT EXISTS users (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    role              VARCHAR(20)  NOT NULL DEFAULT 'photographer', -- 'photographer' | 'guest'
    name              VARCHAR(255) NOT NULL,
    email             VARCHAR(320) UNIQUE,            -- NULL for anonymous guests
    phone             VARCHAR(40),
    password_hash     TEXT,                            -- NULL for guests (no password)
    login_type        VARCHAR(20)  NOT NULL DEFAULT 'email',
    is_email_verified BOOLEAN      NOT NULL DEFAULT false,
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

-- Note: events.photographer_id is intentionally NOT given a FK here — existing
-- rows predate accounts and carry random ids. New events set it to the creator.
