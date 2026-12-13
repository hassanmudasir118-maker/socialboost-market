const { get, all, run, transaction, lockRow, nowIso } = require("../db");
const { newId } = require("../utils/ids");
const walletService = require("./walletService");

// "Funds" = money an advertiser has added to their balance (Add Money).
// Kept apart from creator earnings (wallets.balance_cents). This file is the
// ONLY place allowed to change funds_cents, and every change writes a ledger row.

function httpError(status, message) { const e = new Error(message); e.status = status; return e; }

async function getBalance(userId) {
  const w = await walletService.getOrCreateWallet(userId);
  return w.funds_cents || 0;
}

async function move(userId, direction, amountCents, reason, reference) {
  if (!Number.isInteger(amountCents) || amountCents <= 0) throw new Error("Amount must be a positive whole number");
  return transaction(async () => {
    await walletService.getOrCreateWallet(userId);
    const w = await lockRow("wallets", "user_id", userId);
    const current = w.funds_cents || 0;
    if (direction === "DEBIT" && current < amountCents) throw httpError(400, "Not enough balance. Please add money first.");
    const next = direction === "CREDIT" ? current + amountCents : current - amountCents;
    const ts = nowIso();
    await run("UPDATE wallets SET funds_cents = ?, updated_at = ? WHERE id = ?", [next, ts, w.id]);
    await run(
      `INSERT INTO funds_ledger (id, user_id, direction, reason, amount_cents, balance_after_cents, reference_type, reference_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [newId("fld"), userId, direction, reason, amountCents, next, reference?.type || null, reference?.id || null, ts]
    );
    return next;
  });
}

const credit = (userId, cents, reason, ref) => move(userId, "CREDIT", cents, reason, ref);
const debit = (userId, cents, reason, ref) => move(userId, "DEBIT", cents, reason, ref);

const getLedger = (userId, limit = 100) =>
  all("SELECT * FROM funds_ledger WHERE user_id = ? ORDER BY created_at DESC LIMIT ?", [userId, limit]);

module.exports = { getBalance, credit, debit, getLedger, httpError };
