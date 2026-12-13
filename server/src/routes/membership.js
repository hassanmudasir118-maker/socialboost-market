const express = require("express");
const { z } = require("zod");
const { get, all, run, nowIso, transaction } = require("../db");
const { validate } = require("../middleware/validate");
const { requireAuth, requireRole } = require("../middleware/auth");
const { asyncHandler } = require("../utils/asyncHandler");
const membershipService = require("../services/membershipService");
const depositService = require("../services/depositService");
const fundsService = require("../services/fundsService");
const notificationService = require("../services/notificationService");
const auditService = require("../services/auditService");
const gateway = require("../services/paymentGatewayService");

const router = express.Router();
const ADV = [requireAuth, requireRole("ADVERTISER")];
const ADM = [requireAuth, requireRole("ADMIN")];
const guard = (fn) => asyncHandler(async (req, res) => {
  try { await fn(req, res); }
  catch (err) { if (err.status) return res.status(err.status).json({ error: err.message }); throw err; }
});

function parseFeatures(p) { try { return JSON.parse(p.features || "[]"); } catch { return []; } }
function serializePlan(p) {
  return {
    id: p.id, name: p.name,
    price: p.price_cents / 100,
    priceAnnual: (p.price_annual_cents || 0) / 100,
    commissionDiscountPercent: p.commission_discount_bps / 100,
    description: p.description,
    features: parseFeatures(p),
  };
}
function endOf(r) { return new Date(new Date(r.resolved_at).getTime() + (r.period_days || 30) * 86400000).toISOString(); }
function serializeInvoice(r) {
  return {
    id: r.id, invoiceNo: r.invoice_no, planId: r.plan_id, planName: r.plan_name, billing: r.billing,
    amount: r.amount_cents / 100, paidVia: r.paid_via, reference: r.payment_reference,
    issuedAt: r.resolved_at, periodStart: r.resolved_at, periodEnd: endOf(r),
  };
}

// Plans, your current plan, renewal state, and where to send the payment.
router.get("/", ...ADV, guard(async (req, res) => {
  const [plans, active, pending, balance] = await Promise.all([
    membershipService.listPlans(),
    membershipService.getActivePlan(req.user.id),
    get("SELECT * FROM membership_requests WHERE user_id = ? AND status = 'PENDING' ORDER BY created_at DESC LIMIT 1", [req.user.id]),
    fundsService.getBalance(req.user.id),
  ]);
  await membershipService.maybeRemind(req.user.id, active).catch(() => {});
  res.json({
    plans: plans.map(serializePlan),
    current: { plan: serializePlan(active.plan), expiresAt: active.expiresAt, autoRenew: active.autoRenew },
    pendingRequest: pending ? { id: pending.id, planId: pending.plan_id, billing: pending.billing, createdAt: pending.created_at } : null,
    balance: balance / 100,
    durationDays: membershipService.PLAN_DAYS,
    payTo: gateway.getManualMethods().map((a) => ({ method: a.method, accountName: a.accountName, accountNumber: a.accountNumber })),
  });
}));

const planEnum = z.enum(["PRO", "VIP", "ENTERPRISE"]);
const billingEnum = z.enum(["MONTHLY", "ANNUAL"]);

// Pay by EasyPaisa/JazzCash, then the admin confirms.
const requestSchema = z.object({ planId: planEnum, billing: billingEnum.default("MONTHLY"), paymentReference: z.string().min(6).max(120) });
router.post("/request", ...ADV, validate(requestSchema), guard(async (req, res) => {
  const existing = await get("SELECT id FROM membership_requests WHERE user_id = ? AND status = 'PENDING'", [req.user.id]);
  if (existing) return res.status(409).json({ error: "You already have a request waiting for the admin to check." });
  const ref = req.body.paymentReference.trim();
  if (await depositService.referenceUsed(ref, "")) return res.status(409).json({ error: "This transaction ID has already been used. Please check it." });
  const r = await membershipService.createRequest({ userId: req.user.id, planId: req.body.planId, billing: req.body.billing, reference: ref });
  await auditService.log({ actorId: req.user.id, actorRole: req.user.role, action: "Requested membership", targetType: "Membership", targetId: r.id, details: `${r.plan_id} ${r.billing}` });
  require("../services/assistantService").alertAdmin("A membership request is waiting for your check (Admin > Assistant).");
  res.status(201).json({ ok: true, id: r.id });
}));

// Pay from the Add Money balance: active at once, invoice created.
router.post("/buy-from-balance", ...ADV, validate(z.object({ planId: planEnum, billing: billingEnum.default("MONTHLY") })), guard(async (req, res) => {
  const out = await membershipService.buyFromBalance({ userId: req.user.id, planId: req.body.planId, billing: req.body.billing });
  await notificationService.notify(req.user.id, { icon: "star", title: "Membership active", body: `Your ${out.request.plan_id} plan is active. Invoice ${out.request.invoice_no}.` });
  await auditService.log({ actorId: req.user.id, actorRole: req.user.role, action: "Bought membership from balance", targetType: "Membership", targetId: out.request.id, details: `${out.request.plan_id} ${out.request.billing}` });
  res.json({ ok: true, expiresAt: out.expiresAt, invoiceNo: out.request.invoice_no });
}));

// Stop (or restart) renewal reminders. The plan stays active until its end date.
router.post("/auto-renew", ...ADV, validate(z.object({ on: z.boolean() })), guard(async (req, res) => {
  const active = await membershipService.getActivePlan(req.user.id);
  if (active.plan.id === "FREE") return res.status(400).json({ error: "You are on the Free plan" });
  await membershipService.setAutoRenew(req.user.id, req.body.on);
  res.json({ ok: true, autoRenew: req.body.on });
}));

router.get("/invoices", ...ADV, guard(async (req, res) => {
  const rows = await membershipService.listInvoices(req.user.id);
  res.json({ invoices: rows.map(serializeInvoice) });
}));

router.get("/invoices/:id", ...ADV, guard(async (req, res) => {
  const rows = await membershipService.listInvoices(req.user.id);
  const r = rows.find((x) => x.id === req.params.id);
  if (!r) return res.status(404).json({ error: "Invoice not found" });
  const u = await get("SELECT u.email, p.display_name FROM users u LEFT JOIN profiles p ON p.user_id = u.id WHERE u.id = ?", [req.user.id]);
  res.json({ invoice: { ...serializeInvoice(r), billedTo: { name: u?.display_name || u?.email, email: u?.email }, status: "PAID", tax: 0, fee: 0 } });
}));

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------
router.get("/admin/requests", ...ADM, guard(async (req, res) => {
  const rows = await all(
    `SELECT r.*, u.email, p.display_name FROM membership_requests r
     JOIN users u ON u.id = r.user_id LEFT JOIN profiles p ON p.user_id = r.user_id
     ORDER BY CASE WHEN r.status = 'PENDING' THEN 0 ELSE 1 END, r.created_at DESC LIMIT 100`
  );
  const members = await all(
    `SELECT u.id, u.email, u.membership_plan, u.membership_expires_at, u.membership_auto_renew, p.display_name FROM users u
     LEFT JOIN profiles p ON p.user_id = u.id
     WHERE u.membership_plan <> 'FREE' ORDER BY u.membership_expires_at DESC LIMIT 100`
  );
  res.json({
    requests: rows.map((r) => ({
      id: r.id, userId: r.user_id, email: r.email, name: r.display_name, planId: r.plan_id, billing: r.billing,
      amount: (r.amount_cents || 0) / 100, paymentReference: r.payment_reference, status: r.status, paidVia: r.paid_via,
      invoiceNo: r.invoice_no, createdAt: r.created_at, resolvedAt: r.resolved_at,
    })),
    members: members.map((m) => ({ userId: m.id, email: m.email, name: m.display_name, planId: m.membership_plan, expiresAt: m.membership_expires_at, autoRenew: m.membership_auto_renew === 1 })),
  });
}));

router.post("/admin/requests/:id/approve", ...ADM, guard(async (req, res) => {
  await transaction(async () => {
    const r = await get("SELECT * FROM membership_requests WHERE id = ? FOR UPDATE", [req.params.id]);
    if (!r) throw membershipService.httpError(404, "Request not found");
    if (r.status !== "PENDING") throw membershipService.httpError(400, "This request was already handled");
    await membershipService.activateRequest(r);
    const done = await get("SELECT plan_id, billing, invoice_no FROM membership_requests WHERE id = ?", [r.id]);
    await notificationService.notify(r.user_id, { icon: "star", title: "Membership active", body: `Your ${done.plan_id} plan (${done.billing === "ANNUAL" ? "annual" : "monthly"}) is active. Invoice ${done.invoice_no}.` });
    await auditService.log({ actorId: req.user.id, actorRole: "ADMIN", action: "Approved membership", targetType: "Membership", targetId: r.id, details: `${r.plan_id} for ${r.user_id}` });
  });
  res.json({ ok: true });
}));

router.post("/admin/requests/:id/reject", ...ADM, guard(async (req, res) => {
  const r = await get("SELECT * FROM membership_requests WHERE id = ?", [req.params.id]);
  if (!r) return res.status(404).json({ error: "Request not found" });
  if (r.status !== "PENDING") return res.status(400).json({ error: "This request was already handled" });
  await run("UPDATE membership_requests SET status = 'REJECTED', resolved_at = ? WHERE id = ?", [nowIso(), r.id]);
  await notificationService.notify(r.user_id, { icon: "alert", title: "Membership not activated", body: "We could not confirm your payment. Please check the transaction ID and try again." });
  await auditService.log({ actorId: req.user.id, actorRole: "ADMIN", action: "Rejected membership", targetType: "Membership", targetId: r.id });
  res.json({ ok: true });
}));

module.exports = router;
