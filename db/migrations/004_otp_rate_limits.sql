-- One-time-code login (email/SMS) + shared fixed-window rate limiting.

-- At most one live code per destination; re-requesting replaces it.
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
