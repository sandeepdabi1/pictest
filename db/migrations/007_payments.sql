-- Migration 007: payments (download paywall via Razorpay).
-- Additive and idempotent — safe to run against a populated DB.
--
-- Monetization model: the photographer pays per event to unlock downloads. A
-- successful, signature-verified payment flips events.allow_downloads = true,
-- which the existing /api/file gate already honours (originals become fetchable).
-- This table is the audit trail: one row per Razorpay order, moved created -> paid
-- (or failed) on verify. See web/lib/razorpay.ts and web/app/api/payments/*.

CREATE TABLE IF NOT EXISTS payments (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id            UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    -- What the payment unlocks. Only 'downloads' today; leaves room for more
    -- paid features (templates, sponsor slots) without a schema change.
    purpose             TEXT NOT NULL DEFAULT 'downloads',
    razorpay_order_id   TEXT NOT NULL,
    razorpay_payment_id TEXT,
    amount              INT  NOT NULL,              -- in the smallest unit (paise)
    currency            TEXT NOT NULL DEFAULT 'INR',
    status              TEXT NOT NULL DEFAULT 'created', -- 'created' | 'paid' | 'failed'
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- One payments row per Razorpay order; verify looks the order up by this id.
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_order ON payments(razorpay_order_id);
CREATE INDEX IF NOT EXISTS idx_payments_event ON payments(event_id, status);
