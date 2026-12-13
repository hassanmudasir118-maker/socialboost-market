-- Add Money (advertiser deposits) via EasyPaisa / JazzCash / bank transfer.
-- Money is only added to the balance after an admin confirms it arrived.
-- Deposited funds live in their own column (funds_cents) so they can never be
-- mixed up with creator earnings or withdrawn through the creator payout flow.

ALTER TABLE wallets ADD COLUMN IF NOT EXISTS funds_cents INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS deposits (
  id              TEXT PRIMARY KEY,
  receipt_no      TEXT NOT NULL UNIQUE,
  user_id         TEXT NOT NULL REFERENCES users(id),
  amount_cents    INTEGER NOT NULL CHECK (amount_cents > 0),
  method          TEXT NOT NULL CHECK (method IN ('EASYPAISA','JAZZCASH','BANK_TRANSFER')),
  status          TEXT NOT NULL DEFAULT 'AWAITING_PAYMENT'
                    CHECK (status IN ('AWAITING_PAYMENT','PENDING_REVIEW','SUCCEEDED','FAILED','CANCELLED','EXPIRED')),
  reference       TEXT,
  sender_number   TEXT,
  failure_reason  TEXT,
  reviewed_by     TEXT REFERENCES users(id),
  reviewed_at     TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_deposits_user ON deposits(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_deposits_status ON deposits(status);
-- One transaction ID can only ever back one deposit (duplicate-claim protection).
CREATE UNIQUE INDEX IF NOT EXISTS idx_deposits_reference ON deposits (LOWER(TRIM(reference))) WHERE reference IS NOT NULL;

CREATE TABLE IF NOT EXISTS funds_ledger (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL REFERENCES users(id),
  direction           TEXT NOT NULL CHECK (direction IN ('CREDIT','DEBIT')),
  reason              TEXT NOT NULL CHECK (reason IN ('DEPOSIT','CAMPAIGN_PAYMENT','TASK_ORDER_PAYMENT','REFUND_REQUEST','REFUND_REJECTED','ADMIN_ADJUSTMENT')),
  amount_cents        INTEGER NOT NULL,
  balance_after_cents INTEGER NOT NULL,
  reference_type      TEXT,
  reference_id        TEXT,
  created_at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_funds_ledger_user ON funds_ledger(user_id, created_at);

-- Advertiser asks for unused balance to be sent back (admin sends it by hand).
CREATE TABLE IF NOT EXISTS refund_requests (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id),
  amount_cents    INTEGER NOT NULL CHECK (amount_cents > 0),
  method          TEXT NOT NULL CHECK (method IN ('EASYPAISA','JAZZCASH','BANK_TRANSFER')),
  account_name    TEXT,
  account_number  TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PAID','REJECTED')),
  note            TEXT,
  reviewed_by     TEXT REFERENCES users(id),
  reviewed_at     TEXT,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_refund_user ON refund_requests(user_id, created_at);
