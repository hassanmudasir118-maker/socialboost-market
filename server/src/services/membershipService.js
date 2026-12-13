const crypto = require("crypto");
const { get, all, run, transaction, nowIso } = require("../db");
const { newId } = require("../utils/ids");

const PLAN_DAYS = 30;
const ANNUAL_DAYS = 365;
const REMIND_DAYS = 5;
const BILLING = { MONTHLY: PLAN_DAYS, ANNUAL: ANNUAL_DAYS };

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

/** The user's plan right now. An expired paid plan counts as FREE. */
async function getActivePlan(userId) {
  const user = await get("SELECT membership_plan, membership_expires_at, membership_auto_renew FROM users WHERE id = ?", [userId]);
  let planId = user?.membership_plan || "FREE";
  const expiresAt = user?.membership_expires_at || null;
  if (planId !== "FREE" && (!expiresAt || new Date(expiresAt) < new Date())) planId = "FREE";
  const plan = await get("SELECT * FROM membership_plans WHERE id = ?", [planId]);
  return {
    plan: plan || { id: "FREE", name: "Free", price_cents: 0, commission_discount_bps: 0 },
    expiresAt: planId === "FREE" ? null : expiresAt,
    autoRenew: planId === "FREE" ? false : (user?.membership_auto_renew ?? 1) === 1,
  };
}

/** Commission discount (in basis points) this advertiser has earned. */
async function getDiscountBps(userId) {
  // If the membership tables are not set up yet (migration not run), payments
  // must keep working at the normal commission rather than fail.
  try {
    const { plan } = await getActivePlan(userId);
    return plan.commission_discount_bps || 0;
  } catch (err) {
    console.warn("Membership lookup skipped:", err.message);
    return 0;
  }
}

async function listPlans() {
  return all("SELECT * FROM membership_plans ORDER BY sort_order");
}

function priceFor(plan, billing) {
  return billing === "ANNUAL" ? plan.price_annual_cents : plan.price_cents;
}

function invoiceNo() {
  return "INV-" + new Date().toISOString().slice(2, 10).replace(/-/g, "") + "-" + crypto.randomBytes(3).toString("hex").toUpperCase();
}

/**
 * Gives a user a plan for `days` days. Renewing the same plan while it is still
 * active adds the days on top of the current end date, so nothing is lost.
 */
async function grantPlan(userId, planId, days = PLAN_DAYS) {
  const plan = await get("SELECT * FROM membership_plans WHERE id = ?", [planId]);
  if (!plan) throw httpError(400, "Unknown plan");
  const user = await get("SELECT id, role, membership_plan, membership_expires_at FROM users WHERE id = ?", [userId]);
  if (!user) throw httpError(404, "User not found");
  if (user.role !== "ADVERTISER") throw httpError(400, "Memberships are for advertiser accounts");
  let base = Date.now();
  if (user.membership_plan === planId && user.membership_expires_at && new Date(user.membership_expires_at).getTime() > base) {
    base = new Date(user.membership_expires_at).getTime();
  }
  const expiresAt = planId === "FREE" ? null : new Date(base + days * 86400000).toISOString();
  await run(
    "UPDATE users SET membership_plan = ?, membership_expires_at = ?, membership_auto_renew = 1, membership_reminded_at = NULL, updated_at = ? WHERE id = ?",
    [planId, expiresAt, nowIso(), userId]
  );
  return { plan, expiresAt };
}

/** Marks a request paid: gives the plan and creates the invoice. Used by admin approval and by paying from balance. */
async function activateRequest(request) {
  const days = request.period_days || PLAN_DAYS;
  const granted = await grantPlan(request.user_id, request.plan_id, days);
  const plan = granted.plan;
  const amount = request.amount_cents ?? priceFor(plan, request.billing);
  await run(
    "UPDATE membership_requests SET status = 'APPROVED', resolved_at = ?, invoice_no = ?, amount_cents = ? WHERE id = ?",
    [nowIso(), invoiceNo(), amount, request.id]
  );
  return granted;
}

async function createRequest({ userId, planId, billing, reference, paidVia = "MANUAL", status = "PENDING" }) {
  const plan = await get("SELECT * FROM membership_plans WHERE id = ?", [planId]);
  if (!plan || plan.id === "FREE") throw httpError(400, "Choose a paid plan");
  if (!BILLING[billing]) throw httpError(400, "Choose monthly or annual billing");
  const amount = priceFor(plan, billing);
  if (!amount) throw httpError(400, "This plan is not available for that billing period");
  const id = newId("mrq");
  await run(
    `INSERT INTO membership_requests (id, user_id, plan_id, payment_reference, status, created_at, billing, amount_cents, period_days, paid_via)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, userId, planId, reference, status, nowIso(), billing, amount, BILLING[billing], paidVia]
  );
  return get("SELECT * FROM membership_requests WHERE id = ?", [id]);
}

/** Pays for a plan from the Add Money balance: instant, no admin step. */
async function buyFromBalance({ userId, planId, billing }) {
  const fundsService = require("./fundsService");
  return transaction(async () => {
    const open = await get("SELECT id FROM membership_requests WHERE user_id = ? AND status = 'PENDING'", [userId]);
    if (open) throw httpError(409, "You already have a request waiting for the admin to check.");
    const req = await createRequest({ userId, planId, billing, reference: "BALANCE", paidVia: "BALANCE", status: "PENDING" });
    await run("UPDATE membership_requests SET payment_reference = ? WHERE id = ?", ["BALANCE-" + req.id, req.id]);
    await fundsService.debit(userId, req.amount_cents, "MEMBERSHIP_PAYMENT", { type: "Membership", id: req.id });
    const fresh = await get("SELECT * FROM membership_requests WHERE id = ?", [req.id]);
    const granted = await activateRequest(fresh);
    return { request: await get("SELECT * FROM membership_requests WHERE id = ?", [req.id]), expiresAt: granted.expiresAt };
  });
}

async function setAutoRenew(userId, on) {
  await run("UPDATE users SET membership_auto_renew = ?, updated_at = ? WHERE id = ?", [on ? 1 : 0, nowIso(), userId]);
}

/** One reminder per plan period, when 5 days or fewer are left and renewal is still on. */
async function maybeRemind(userId, active) {
  if (!active.expiresAt || !active.autoRenew) return;
  const msLeft = new Date(active.expiresAt).getTime() - Date.now();
  if (msLeft > REMIND_DAYS * 86400000) return;
  const u = await get("SELECT membership_reminded_at FROM users WHERE id = ?", [userId]);
  if (u?.membership_reminded_at) return;
  await run("UPDATE users SET membership_reminded_at = ? WHERE id = ?", [nowIso(), userId]);
  const days = Math.max(1, Math.ceil(msLeft / 86400000));
  await require("./notificationService").notify(userId, {
    icon: "star", title: "Your plan ends soon",
    body: `Your ${active.plan.name} plan ends in ${days} day${days === 1 ? "" : "s"}. Renew from the Membership page to keep your lower commission.`,
  });
}

async function listInvoices(userId) {
  return all(
    `SELECT r.id, r.invoice_no, r.plan_id, r.billing, r.amount_cents, r.period_days, r.paid_via, r.payment_reference, r.created_at, r.resolved_at, p.name AS plan_name
       FROM membership_requests r JOIN membership_plans p ON p.id = r.plan_id
      WHERE r.user_id = ? AND r.status = 'APPROVED' AND r.invoice_no IS NOT NULL
      ORDER BY r.resolved_at DESC`,
    [userId]
  );
}

module.exports = {
  PLAN_DAYS, ANNUAL_DAYS, BILLING, httpError, getActivePlan, getDiscountBps, listPlans, priceFor, grantPlan,
  activateRequest, createRequest, buyFromBalance, setAutoRenew, maybeRemind, listInvoices,
};
