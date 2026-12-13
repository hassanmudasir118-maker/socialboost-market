const express = require("express");
const { z } = require("zod");
const { get, all, run, nowIso, transaction } = require("../db");
const { validate } = require("../middleware/validate");
const { requireAuth, requireRole } = require("../middleware/auth");
const { asyncHandler } = require("../utils/asyncHandler");
const { centsToDollars } = require("../utils/money");
const gateway = require("../services/paymentGatewayService");
const deposits = require("../services/depositService");
const funds = require("../services/fundsService");
const notificationService = require("../services/notificationService");
const auditService = require("../services/auditService");

const router = express.Router();
const guard = (fn) => asyncHandler(async (req, res) => {
  try { await fn(req, res); }
  catch (err) { if (err.status) return res.status(err.status).json({ error: err.message }); throw err; }
});
const alert = (m) => { try { require("../services/assistantService").alertAdmin(m); } catch (_) {} };

const STATUS_LABEL = { AWAITING_PAYMENT: "Not paid yet", PENDING_REVIEW: "Pending", SUCCEEDED: "Successful", FAILED: "Failed", CANCELLED: "Cancelled", EXPIRED: "Expired" };
const serialize = (d, extra = {}) => ({
  id: d.id, receiptNo: d.receipt_no, amount: centsToDollars(d.amount_cents), method: d.method,
  status: d.status, statusLabel: STATUS_LABEL[d.status] || d.status,
  reference: d.reference, senderNumber: d.sender_number, failureReason: d.failure_reason,
  createdAt: d.created_at, updatedAt: d.updated_at, reviewedAt: d.reviewed_at, ...extra,
});
const serializeRefund = (r, extra = {}) => ({
  id: r.id, amount: centsToDollars(r.amount_cents), method: r.method, accountName: r.account_name,
  accountNumber: r.account_number, status: r.status, note: r.note, createdAt: r.created_at, reviewedAt: r.reviewed_at, ...extra,
});
const serializeLedger = (l) => ({
  id: l.id, direction: l.direction, reason: l.reason, amount: centsToDollars(l.amount_cents),
  balanceAfter: centsToDollars(l.balance_after_cents), referenceType: l.reference_type, referenceId: l.reference_id, createdAt: l.created_at,
});

const ADV = [requireAuth, requireRole("ADVERTISER")];
const ADM = [requireAuth, requireRole("ADMIN")];

// What the Add Money page needs: amounts, limits and the accounts to pay into.
router.get("/config", ...ADV, guard(async (req, res) => {
  res.json({
    presets: deposits.PRESETS_RUPEES,
    min: deposits.MIN_CENTS / 100, max: deposits.MAX_CENTS / 100,
    fee: 0, expiresHours: deposits.EXPIRE_HOURS,
    methods: gateway.getManualMethods().map((m) => ({ method: m.method, label: m.label, accountName: m.accountName, accountNumber: m.accountNumber, bankName: m.bankName || null })),
  });
}));

// Balance + history in one call
router.get("/wallet", ...ADV, guard(async (req, res) => {
  await deposits.expireOld();
  const [balance, ledger, rows, refunds] = await Promise.all([
    funds.getBalance(req.user.id),
    funds.getLedger(req.user.id, 100),
    all("SELECT * FROM deposits WHERE user_id = ? ORDER BY created_at DESC LIMIT 100", [req.user.id]),
    all("SELECT * FROM refund_requests WHERE user_id = ? ORDER BY created_at DESC LIMIT 50", [req.user.id]),
  ]);
  const pending = rows.filter((d) => d.status === "PENDING_REVIEW").reduce((s, d) => s + d.amount_cents, 0);
  const added = rows.filter((d) => d.status === "SUCCEEDED").reduce((s, d) => s + d.amount_cents, 0);
  const spent = ledger.filter((l) => l.direction === "DEBIT" && (l.reason === "CAMPAIGN_PAYMENT" || l.reason === "TASK_ORDER_PAYMENT")).reduce((s, l) => s + l.amount_cents, 0);
  res.json({
    balance: centsToDollars(balance), pending: centsToDollars(pending), totalAdded: centsToDollars(added), totalSpent: centsToDollars(spent),
    deposits: rows.map((d) => serialize(d)), ledger: ledger.map(serializeLedger), refunds: refunds.map((r) => serializeRefund(r)),
  });
}));

const createSchema = z.object({ amount: z.number().int(), method: z.enum(deposits.METHODS) });
router.post("/", ...ADV, validate(createSchema), guard(async (req, res) => {
  const method = gateway.getManualMethods().find((m) => m.method === req.body.method);
  if (!method) throw deposits.httpError(400, "This payment method is not available right now");
  const d = await deposits.createDeposit({ userId: req.user.id, amountCents: req.body.amount * 100, method: req.body.method });
  await auditService.log({ actorId: req.user.id, actorRole: "ADVERTISER", action: "Deposit started", targetType: "Deposit", targetId: d.id, details: `Rs ${req.body.amount} via ${d.method}` });
  res.status(201).json({ deposit: serialize(d), account: { label: method.label, accountName: method.accountName, accountNumber: method.accountNumber, bankName: method.bankName || null } });
}));

const proofSchema = z.object({ reference: z.string().min(6).max(80), senderNumber: z.string().max(30).optional() });
router.post("/:id/proof", ...ADV, validate(proofSchema), guard(async (req, res) => {
  const d = await deposits.submitProof({ depositId: req.params.id, userId: req.user.id, reference: req.body.reference, senderNumber: req.body.senderNumber });
  alert(`A new deposit of Rs ${d.amount_cents / 100} is waiting for your check (Admin > Assistant).`);
  res.json({ deposit: serialize(d) });
}));

router.post("/:id/cancel", ...ADV, guard(async (req, res) => {
  await deposits.cancelDeposit({ depositId: req.params.id, userId: req.user.id });
  res.json({ ok: true });
}));

const refundSchema = z.object({ amount: z.number().int(), method: z.enum(deposits.METHODS), accountName: z.string().max(80).optional(), accountNumber: z.string().min(6).max(40) });
router.post("/refunds", ...ADV, validate(refundSchema), guard(async (req, res) => {
  const r = await deposits.requestRefund({ userId: req.user.id, amountCents: req.body.amount * 100, method: req.body.method, accountName: req.body.accountName, accountNumber: req.body.accountNumber });
  alert(`A refund request of Rs ${r.amount_cents / 100} is waiting (Admin > Deposits).`);
  res.status(201).json({ refund: serializeRefund(r) });
}));

// ---- pay for something from the balance ----
router.post("/pay/campaign/:campaignId", ...ADV, guard(async (req, res) => {
  const p = await gateway.payCampaignFromFunds({ campaignId: req.params.campaignId, advertiserId: req.user.id });
  res.json({ ok: true, paymentId: p.id, balance: centsToDollars(await funds.getBalance(req.user.id)) });
}));

router.post("/pay/task-order/:orderId", ...ADV, guard(async (req, res) => {
  await transaction(async () => {
    const o = await get("SELECT * FROM task_orders WHERE id = ? AND advertiser_id = ? FOR UPDATE", [req.params.orderId, req.user.id]);
    if (!o) throw deposits.httpError(404, "Order not found");
    if (o.status !== "PENDING_PAYMENT") throw deposits.httpError(400, "This order is not waiting for payment");
    await funds.debit(req.user.id, o.total_cents, "TASK_ORDER_PAYMENT", { type: "TaskOrder", id: o.id });
    await run("UPDATE task_orders SET status = 'ACTIVE', payment_method = 'WALLET', payment_reference = ?, updated_at = ? WHERE id = ?", ["WALLET-" + o.id, nowIso(), o.id]);
    await auditService.log({ actorId: req.user.id, actorRole: "ADVERTISER", action: "Task order paid from balance", targetType: "TaskOrder", targetId: o.id, details: `Rs ${o.total_cents / 100}` });
  });
  res.json({ ok: true, balance: centsToDollars(await funds.getBalance(req.user.id)) });
}));

// ---- admin ----
router.get("/admin/list", ...ADM, guard(async (req, res) => {
  const rows = await all(
    `SELECT d.*, u.email FROM deposits d JOIN users u ON u.id = d.user_id
      ORDER BY CASE WHEN d.status = 'PENDING_REVIEW' THEN 0 ELSE 1 END, d.created_at DESC LIMIT 150`);
  const refunds = await all(
    `SELECT r.*, u.email FROM refund_requests r JOIN users u ON u.id = r.user_id
      ORDER BY CASE WHEN r.status = 'PENDING' THEN 0 ELSE 1 END, r.created_at DESC LIMIT 100`);
  const sum = await get(
    `SELECT COALESCE(SUM(amount_cents) FILTER (WHERE status = 'SUCCEEDED'), 0)::bigint AS ok,
            COALESCE(SUM(amount_cents) FILTER (WHERE status = 'PENDING_REVIEW'), 0)::bigint AS pending,
            COUNT(*) FILTER (WHERE status = 'FAILED')::int AS failed FROM deposits`);
  res.json({
    deposits: rows.map((d) => serialize(d, { email: d.email })),
    refunds: refunds.map((r) => serializeRefund(r, { email: r.email })),
    totals: { confirmed: centsToDollars(Number(sum.ok)), pending: centsToDollars(Number(sum.pending)), failed: sum.failed },
  });
}));
router.post("/admin/:id/approve", ...ADM, guard(async (req, res) => {
  await deposits.approve({ depositId: req.params.id, adminId: req.user.id });
  res.json({ ok: true });
}));
router.post("/admin/:id/reject", ...ADM, validate(z.object({ reason: z.string().max(200).optional() })), guard(async (req, res) => {
  await deposits.reject({ depositId: req.params.id, adminId: req.user.id, reason: req.body.reason });
  res.json({ ok: true });
}));
router.post("/admin/refunds/:id/paid", ...ADM, guard(async (req, res) => {
  await deposits.resolveRefund({ refundId: req.params.id, adminId: req.user.id, paid: true });
  res.json({ ok: true });
}));
router.post("/admin/refunds/:id/reject", ...ADM, validate(z.object({ reason: z.string().max(200).optional() })), guard(async (req, res) => {
  await deposits.resolveRefund({ refundId: req.params.id, adminId: req.user.id, paid: false, note: req.body.reason });
  res.json({ ok: true });
}));

module.exports = router;
