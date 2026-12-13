const crypto = require("crypto");
const { get, all, run, transaction, nowIso } = require("../db");
const { newId } = require("../utils/ids");
const fundsService = require("./fundsService");
const notificationService = require("./notificationService");
const auditService = require("./auditService");

const MIN_CENTS = 10000;        // Rs 100
const MAX_CENTS = 10000000;     // Rs 100,000
const PRESETS_RUPEES = [500, 1000, 2000, 5000, 10000, 25000];
const MAX_OPEN = 3;             // unfinished deposits per user
const EXPIRE_HOURS = 24;        // an unpaid request is closed after this long
const METHODS = ["EASYPAISA", "JAZZCASH", "BANK_TRANSFER"];

const httpError = fundsService.httpError;

function receiptNo() {
  return "DEP-" + new Date().toISOString().slice(2, 10).replace(/-/g, "") + "-" + crypto.randomBytes(3).toString("hex").toUpperCase();
}

/** Closes deposits the user never paid for, so they don't pile up. */
async function expireOld() {
  const cutoff = new Date(Date.now() - EXPIRE_HOURS * 3600000).toISOString();
  await run("UPDATE deposits SET status='EXPIRED', updated_at=? WHERE status='AWAITING_PAYMENT' AND created_at < ?", [nowIso(), cutoff]);
}

async function createDeposit({ userId, amountCents, method }) {
  if (!METHODS.includes(method)) throw httpError(400, "Choose a payment method");
  if (!Number.isInteger(amountCents)) throw httpError(400, "Enter a whole amount in rupees");
  if (amountCents < MIN_CENTS) throw httpError(400, `Minimum amount is Rs ${MIN_CENTS / 100}`);
  if (amountCents > MAX_CENTS) throw httpError(400, `Maximum amount is Rs ${MAX_CENTS / 100}`);
  await expireOld();
  const open = await get("SELECT COUNT(*)::int AS n FROM deposits WHERE user_id = ? AND status IN ('AWAITING_PAYMENT','PENDING_REVIEW')", [userId]);
  if (open.n >= MAX_OPEN) throw httpError(400, "You already have unfinished deposits. Finish or cancel them first.");
  const id = newId("dep"), ts = nowIso();
  await run(
    `INSERT INTO deposits (id, receipt_no, user_id, amount_cents, method, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'AWAITING_PAYMENT', ?, ?)`,
    [id, receiptNo(), userId, amountCents, method, ts, ts]
  );
  return get("SELECT * FROM deposits WHERE id = ?", [id]);
}

async function referenceUsed(reference, ignoreDepositId) {
  const ref = reference.toLowerCase();
  const [d, p, m, t] = await Promise.all([
    all("SELECT id FROM deposits WHERE LOWER(TRIM(reference)) = ? AND id <> ?", [ref, ignoreDepositId]),
    all("SELECT id FROM payments WHERE LOWER(TRIM(manual_reference)) = ?", [ref]),
    all("SELECT id FROM membership_requests WHERE LOWER(TRIM(payment_reference)) = ?", [ref]),
    all("SELECT id FROM task_orders WHERE LOWER(TRIM(payment_reference)) = ?", [ref]),
  ]);
  return d.length + p.length + m.length + t.length > 0;
}

/** The user says "I have paid" and gives the transaction ID. This does NOT add any money. */
async function submitProof({ depositId, userId, reference, senderNumber }) {
  const ref = String(reference || "").trim();
  if (ref.length < 6) throw httpError(400, "Enter the full transaction ID from your payment message");
  if (await referenceUsed(ref, depositId)) throw httpError(409, "This transaction ID has already been used. Please check it.");
  return transaction(async () => {
    const d = await get("SELECT * FROM deposits WHERE id = ? FOR UPDATE", [depositId]);
    if (!d || d.user_id !== userId) throw httpError(404, "Deposit not found");
    if (d.status !== "AWAITING_PAYMENT") throw httpError(400, "This deposit can no longer be changed");
    try {
      await run("UPDATE deposits SET reference = ?, sender_number = ?, status = 'PENDING_REVIEW', updated_at = ? WHERE id = ?",
        [ref, senderNumber ? String(senderNumber).trim().slice(0, 30) : null, nowIso(), depositId]);
    } catch (err) {
      if (err.code === "23505") throw httpError(409, "This transaction ID has already been used. Please check it.");
      throw err;
    }
    await auditService.log({ actorId: userId, actorRole: "ADVERTISER", action: "Deposit proof submitted", targetType: "Deposit", targetId: depositId, details: `Rs ${d.amount_cents / 100} · ${ref}` });
    return get("SELECT * FROM deposits WHERE id = ?", [depositId]);
  });
}

async function cancelDeposit({ depositId, userId }) {
  const d = await get("SELECT * FROM deposits WHERE id = ? AND user_id = ?", [depositId, userId]);
  if (!d) throw httpError(404, "Deposit not found");
  if (d.status !== "AWAITING_PAYMENT") throw httpError(400, "Only a deposit that is not yet paid can be cancelled");
  await run("UPDATE deposits SET status = 'CANCELLED', updated_at = ? WHERE id = ?", [nowIso(), depositId]);
}

/** Admin only. Adds the money to the balance exactly once. */
async function approve({ depositId, adminId }) {
  return transaction(async () => {
    const d = await get("SELECT * FROM deposits WHERE id = ? FOR UPDATE", [depositId]);
    if (!d) throw httpError(404, "Deposit not found");
    if (d.status !== "PENDING_REVIEW") throw httpError(400, "This deposit is not waiting for review");
    const ts = nowIso();
    await run("UPDATE deposits SET status = 'SUCCEEDED', reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ?", [adminId, ts, ts, depositId]);
    await fundsService.credit(d.user_id, d.amount_cents, "DEPOSIT", { type: "Deposit", id: d.id });
    await notificationService.notify(d.user_id, { icon: "payment", title: "Money added", body: `Rs ${d.amount_cents / 100} has been added to your balance. Receipt ${d.receipt_no}.` });
    await auditService.log({ actorId: adminId, actorRole: "ADMIN", action: "Deposit confirmed", targetType: "Deposit", targetId: d.id, details: `Rs ${d.amount_cents / 100} · ${d.receipt_no}` });
    return get("SELECT * FROM deposits WHERE id = ?", [depositId]);
  });
}

async function reject({ depositId, adminId, reason }) {
  return transaction(async () => {
    const d = await get("SELECT * FROM deposits WHERE id = ? FOR UPDATE", [depositId]);
    if (!d) throw httpError(404, "Deposit not found");
    if (d.status !== "PENDING_REVIEW") throw httpError(400, "This deposit is not waiting for review");
    const ts = nowIso();
    const why = (reason || "We could not find this payment").slice(0, 200);
    // The rejected transaction ID stays blocked; a corrected one can be used on a new deposit.
    await run("UPDATE deposits SET status = 'FAILED', failure_reason = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ?", [why, adminId, ts, ts, depositId]);
    await notificationService.notify(d.user_id, { icon: "alert", title: "Deposit not confirmed", body: `${why}. Receipt ${d.receipt_no}.` });
    await auditService.log({ actorId: adminId, actorRole: "ADMIN", action: "Deposit rejected", targetType: "Deposit", targetId: d.id, details: why });
    return get("SELECT * FROM deposits WHERE id = ?", [depositId]);
  });
}

// ----- refunds of unused balance -----
async function requestRefund({ userId, amountCents, method, accountName, accountNumber }) {
  if (!METHODS.includes(method)) throw httpError(400, "Choose where to send the money");
  if (!Number.isInteger(amountCents) || amountCents < MIN_CENTS) throw httpError(400, `Minimum refund is Rs ${MIN_CENTS / 100}`);
  const num = String(accountNumber || "").trim();
  if (num.length < 6) throw httpError(400, "Enter your account number");
  return transaction(async () => {
    const id = newId("rfn");
    await fundsService.debit(userId, amountCents, "REFUND_REQUEST", { type: "Refund", id });
    await run(
      `INSERT INTO refund_requests (id, user_id, amount_cents, method, account_name, account_number, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?)`,
      [id, userId, amountCents, method, accountName ? String(accountName).trim().slice(0, 80) : null, num.slice(0, 40), nowIso()]
    );
    return get("SELECT * FROM refund_requests WHERE id = ?", [id]);
  });
}

async function resolveRefund({ refundId, adminId, paid, note }) {
  return transaction(async () => {
    const r = await get("SELECT * FROM refund_requests WHERE id = ? FOR UPDATE", [refundId]);
    if (!r) throw httpError(404, "Refund request not found");
    if (r.status !== "PENDING") throw httpError(400, "This refund was already handled");
    const ts = nowIso();
    await run("UPDATE refund_requests SET status = ?, note = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?",
      [paid ? "PAID" : "REJECTED", note ? String(note).slice(0, 200) : null, adminId, ts, refundId]);
    if (paid) {
      await notificationService.notify(r.user_id, { icon: "payment", title: "Refund sent", body: `Rs ${r.amount_cents / 100} was sent to your ${r.method} account.` });
    } else {
      await fundsService.credit(r.user_id, r.amount_cents, "REFUND_REJECTED", { type: "Refund", id: r.id });
      await notificationService.notify(r.user_id, { icon: "alert", title: "Refund not sent", body: `Your Rs ${r.amount_cents / 100} was returned to your balance.${note ? " " + note : ""}` });
    }
    await auditService.log({ actorId: adminId, actorRole: "ADMIN", action: paid ? "Refund marked paid" : "Refund rejected", targetType: "Refund", targetId: r.id, details: `Rs ${r.amount_cents / 100}` });
    return get("SELECT * FROM refund_requests WHERE id = ?", [refundId]);
  });
}

module.exports = {
  MIN_CENTS, MAX_CENTS, PRESETS_RUPEES, METHODS, EXPIRE_HOURS,
  referenceUsed, expireOld, createDeposit, submitProof, cancelDeposit, approve, reject, requestRefund, resolveRefund, httpError,
};
