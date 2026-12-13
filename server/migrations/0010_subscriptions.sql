-- Subscriptions v2: monthly/annual billing, Enterprise plan, renewal control,
-- invoices, and paying for a plan from the Add Money balance.

ALTER TABLE membership_plans ADD COLUMN IF NOT EXISTS price_annual_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE membership_plans ADD COLUMN IF NOT EXISTS features TEXT;

UPDATE membership_plans SET price_annual_cents = price_cents * 10 WHERE id IN ('PRO','VIP');
UPDATE membership_plans SET features = '["Standard platform commission","Post unlimited campaigns","Follower and like orders","Pay with EasyPaisa, JazzCash or your balance"]' WHERE id = 'FREE';
UPDATE membership_plans SET features = '["5% lower commission on every campaign","Everything in Free","Invoice for every payment"]' WHERE id = 'PRO';
UPDATE membership_plans SET features = '["10% lower commission on every campaign","Everything in Pro","Priority support on WhatsApp"]' WHERE id = 'VIP';

INSERT INTO membership_plans (id, name, price_cents, price_annual_cents, commission_discount_bps, description, features, sort_order) VALUES
  ('ENTERPRISE', 'Enterprise', 750000, 7500000, 1200, 'For agencies and big advertisers. Pay 12% less commission on every campaign.',
   '["12% lower commission on every campaign","Everything in VIP","Dedicated support on WhatsApp"]', 4)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE membership_requests ADD COLUMN IF NOT EXISTS billing TEXT NOT NULL DEFAULT 'MONTHLY';
ALTER TABLE membership_requests ADD COLUMN IF NOT EXISTS amount_cents INTEGER;
ALTER TABLE membership_requests ADD COLUMN IF NOT EXISTS period_days INTEGER NOT NULL DEFAULT 30;
ALTER TABLE membership_requests ADD COLUMN IF NOT EXISTS invoice_no TEXT;
ALTER TABLE membership_requests ADD COLUMN IF NOT EXISTS paid_via TEXT NOT NULL DEFAULT 'MANUAL';
CREATE UNIQUE INDEX IF NOT EXISTS idx_membership_invoice_no ON membership_requests(invoice_no) WHERE invoice_no IS NOT NULL;

-- Invoices for plans that were approved before this upgrade.
UPDATE membership_requests r
   SET amount_cents = (SELECT price_cents FROM membership_plans p WHERE p.id = r.plan_id),
       invoice_no = 'INV-' || substr(r.resolved_at,3,2) || substr(r.resolved_at,6,2) || substr(r.resolved_at,9,2) || '-' || upper(substr(md5(r.id),1,6))
 WHERE r.status = 'APPROVED' AND r.invoice_no IS NULL AND r.resolved_at IS NOT NULL;

ALTER TABLE users ADD COLUMN IF NOT EXISTS membership_auto_renew INTEGER NOT NULL DEFAULT 1;
ALTER TABLE users ADD COLUMN IF NOT EXISTS membership_reminded_at TEXT;

ALTER TABLE funds_ledger DROP CONSTRAINT IF EXISTS funds_ledger_reason_check;
ALTER TABLE funds_ledger ADD CONSTRAINT funds_ledger_reason_check CHECK (reason IN (
  'DEPOSIT','CAMPAIGN_PAYMENT','TASK_ORDER_PAYMENT','MEMBERSHIP_PAYMENT','REFUND_REQUEST','REFUND_REJECTED','ADMIN_ADJUSTMENT'));
