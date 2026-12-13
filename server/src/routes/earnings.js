const express = require("express");
const { get, all } = require("../db");
const { requireAuth, requireRole } = require("../middleware/auth");
const { asyncHandler } = require("../utils/asyncHandler");

const router = express.Router();
router.use(requireAuth, requireRole("ADMIN"));

const rs = (cents) => Math.round(Number(cents || 0)) / 100;
const dayKey = (d) => d.toISOString().slice(0, 10);

/** Day-by-day profit from the three income sources, plus totals and "money that is not yours" figures. */
async function buildReport(days) {
  const since = new Date(Date.now() - (days - 1) * 86400000);
  since.setUTCHours(0, 0, 0, 0);
  const sinceIso = since.toISOString();

  const [camp, tasks, mem] = await Promise.all([
    all(`SELECT substr(created_at,1,10) AS d, COALESCE(SUM(platform_fee_cents),0)::bigint AS c
           FROM transactions WHERE type = 'CREATOR_PAYOUT' AND status = 'COMPLETED' AND created_at >= ? GROUP BY d`, [sinceIso]),
    all(`SELECT substr(c.resolved_at,1,10) AS d, COALESCE(SUM(o.price_per_cents - c.reward_cents),0)::bigint AS c
           FROM task_claims c JOIN task_orders o ON o.id = c.order_id
          WHERE c.status = 'APPROVED' AND c.resolved_at >= ? GROUP BY d`, [sinceIso]),
    all(`SELECT substr(resolved_at,1,10) AS d, COALESCE(SUM(amount_cents),0)::bigint AS c
           FROM membership_requests WHERE status = 'APPROVED' AND resolved_at >= ? GROUP BY d`, [sinceIso]),
  ]);
  const idx = (rows) => Object.fromEntries(rows.map((r) => [r.d, Number(r.c)]));
  const A = idx(camp), B = idx(tasks), C = idx(mem);

  const series = [];
  for (let i = 0; i < days; i++) {
    const d = dayKey(new Date(since.getTime() + i * 86400000));
    const campaigns = A[d] || 0, quickTasks = B[d] || 0, membership = C[d] || 0;
    series.push({ date: d, campaigns: rs(campaigns), quickTasks: rs(quickTasks), membership: rs(membership), total: rs(campaigns + quickTasks + membership) });
  }
  const sum = (k) => Math.round(series.reduce((s, r) => s + r[k], 0) * 100) / 100;

  const [allCamp, allTasks, allMem, owed, held, counts] = await Promise.all([
    get("SELECT COALESCE(SUM(platform_fee_cents),0)::bigint AS s FROM transactions WHERE type='CREATOR_PAYOUT' AND status='COMPLETED'"),
    get("SELECT COALESCE(SUM(o.price_per_cents - c.reward_cents),0)::bigint AS s FROM task_claims c JOIN task_orders o ON o.id = c.order_id WHERE c.status='APPROVED'"),
    get("SELECT COALESCE(SUM(amount_cents),0)::bigint AS s FROM membership_requests WHERE status='APPROVED'"),
    get("SELECT COALESCE(SUM(w.balance_cents),0)::bigint AS s FROM wallets w JOIN users u ON u.id = w.user_id WHERE u.role = 'CREATOR'"),
    get("SELECT COALESCE(SUM(funds_cents),0)::bigint AS s FROM wallets"),
    get(`SELECT (SELECT COUNT(*) FROM task_claims WHERE status='APPROVED')::int AS tasks,
                (SELECT COUNT(*) FROM membership_requests WHERE status='APPROVED')::int AS memberships`),
  ]);
  const lifetime = { campaigns: rs(allCamp.s), quickTasks: rs(allTasks.s), membership: rs(allMem.s) };
  lifetime.total = Math.round((lifetime.campaigns + lifetime.quickTasks + lifetime.membership) * 100) / 100;

  return {
    days,
    period: { campaigns: sum("campaigns"), quickTasks: sum("quickTasks"), membership: sum("membership"), total: sum("total") },
    lifetime,
    // Money sitting in your EasyPaisa/JazzCash that is NOT profit.
    notYours: { creatorsOwed: rs(owed.s), advertiserBalances: rs(held.s), total: rs(Number(owed.s) + Number(held.s)) },
    counts: { approvedTasks: counts.tasks, memberships: counts.memberships },
    series,
  };
}

router.get("/", asyncHandler(async (req, res) => {
  const days = Math.min(365, Math.max(7, parseInt(req.query.days, 10) || 30));
  res.json(await buildReport(days));
}));

router.get("/export.csv", asyncHandler(async (req, res) => {
  const days = Math.min(365, Math.max(7, parseInt(req.query.days, 10) || 30));
  const r = await buildReport(days);
  const lines = ["Date,Campaign commission (Rs),Quick task profit (Rs),Membership (Rs),Total (Rs)"];
  for (const s of r.series) lines.push([s.date, s.campaigns, s.quickTasks, s.membership, s.total].join(","));
  lines.push(["TOTAL", r.period.campaigns, r.period.quickTasks, r.period.membership, r.period.total].join(","));
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="earnings-${days}days.csv"`);
  res.send(lines.join("\n"));
}));

module.exports = router;
