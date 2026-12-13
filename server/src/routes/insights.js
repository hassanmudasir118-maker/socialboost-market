// Role-based "at a glance" summary for the top of each dashboard.
// Read-only: it never changes money or data.
const express = require("express");
const { get, all } = require("../db");
const { requireAuth } = require("../middleware/auth");
const { asyncHandler } = require("../utils/asyncHandler");

const router = express.Router();
const rs = (cents) => Math.round(Number(cents || 0)) / 100;
const hoursAgo = (h) => new Date(Date.now() - h * 3600000).toISOString();

async function forCreator(userId) {
  const engagement = require("../services/engagementService");
  const taskService = require("../services/taskService");
  await taskService.settleOverdueClaims();

  const [open, liked, used, pending, limit] = await Promise.all([
    all(`SELECT o.*, (SELECT COUNT(*)::int FROM task_claims c WHERE c.order_id = o.id AND c.status IN ('PENDING','APPROVED')) AS taken
           FROM task_orders o
          WHERE o.status = 'ACTIVE' AND o.advertiser_id <> ?
            AND NOT EXISTS (SELECT 1 FROM task_claims c WHERE c.order_id = o.id AND c.creator_id = ? AND c.status <> 'STARTED')
          ORDER BY o.created_at LIMIT 80`, [userId, userId]),
    all(`SELECT o.platform, o.action, COUNT(*)::int AS n
           FROM task_claims c JOIN task_orders o ON o.id = c.order_id
          WHERE c.creator_id = ? AND c.status = 'APPROVED' GROUP BY o.platform, o.action`, [userId]),
    get(`SELECT COUNT(*)::int AS n FROM task_claims WHERE creator_id = ? AND claimed_at > ?`, [userId, hoursAgo(24)]),
    get(`SELECT COUNT(*)::int AS n, COALESCE(SUM(reward_cents),0)::bigint AS c FROM task_claims WHERE creator_id = ? AND status = 'PENDING'`, [userId]),
    engagement.dailyLimitFor(userId),
  ]);

  // Simple rule: tasks like the ones you already finished come first, then higher reward.
  const likes = new Map(liked.map((r) => [`${r.platform}:${r.action}`, r.n]));
  const ranked = open
    .filter((o) => o.quantity - o.taken > 0)
    .map((o) => ({ o, score: (likes.get(`${o.platform}:${o.action}`) || 0) * 1000 + o.reward_per_cents }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ o }) => ({
      id: o.id, platform: o.platform, action: o.action, targetName: o.target_name,
      reward: rs(o.reward_per_cents), left: o.quantity - o.taken,
    }));

  return {
    role: "CREATOR",
    forYou: ranked,
    openTasks: open.filter((o) => o.quantity - o.taken > 0).length,
    todayDone: used.n, dailyLimit: limit, left: Math.max(0, limit - used.n),
    waitingCount: pending.n, waitingAmount: rs(pending.c),
  };
}

async function forAdvertiser(userId) {
  const fundsService = require("../services/fundsService");
  const [orders, camps, funds] = await Promise.all([
    all(`SELECT id, platform, action, target_name, quantity, done_count, price_per_cents, status
           FROM task_orders WHERE advertiser_id = ? AND status IN ('ACTIVE','COMPLETED','AWAITING_CONFIRMATION','PENDING_PAYMENT')
          ORDER BY created_at DESC LIMIT 50`, [userId]),
    all(`SELECT status, COUNT(*)::int AS n FROM campaigns WHERE advertiser_id = ? GROUP BY status`, [userId]),
    fundsService.getBalance(userId),
  ]);
  const live = orders.filter((o) => o.status === "ACTIVE" || o.status === "COMPLETED");
  const done = live.reduce((s, o) => s + o.done_count, 0);
  const total = live.reduce((s, o) => s + o.quantity, 0);
  const spent = live.reduce((s, o) => s + o.done_count * o.price_per_cents, 0);
  const left = live.reduce((s, o) => s + (o.quantity - o.done_count) * o.price_per_cents, 0);
  const campaigns = Object.fromEntries(camps.map((c) => [c.status, c.n]));
  return {
    role: "ADVERTISER",
    funds: rs(funds),
    quickTasks: {
      running: orders.filter((o) => o.status === "ACTIVE").length,
      waitingPayment: orders.filter((o) => o.status === "AWAITING_CONFIRMATION" || o.status === "PENDING_PAYMENT").length,
      done, total, spent: rs(spent), remaining: rs(left),
      percent: total > 0 ? Math.round((done / total) * 100) : 0,
      latest: live.slice(0, 3).map((o) => ({
        id: o.id, platform: o.platform, action: o.action, targetName: o.target_name,
        done: o.done_count, total: o.quantity, percent: o.quantity ? Math.round((o.done_count / o.quantity) * 100) : 0,
      })),
    },
    campaigns,
  };
}

async function forAdmin() {
  const since = hoursAgo(24);
  const dayStart = new Date(); dayStart.setUTCHours(0, 0, 0, 0);
  const [users, dep, mem, ord, wd, ref, taskProfit, memRev] = await Promise.all([
    all(`SELECT role, COUNT(*)::int AS n FROM users WHERE created_at > ? GROUP BY role`, [since]),
    get(`SELECT COUNT(*)::int AS n FROM deposits WHERE status = 'PENDING_REVIEW'`),
    get(`SELECT COUNT(*)::int AS n FROM membership_requests WHERE status = 'PENDING'`),
    get(`SELECT COUNT(*)::int AS n FROM task_orders WHERE status = 'AWAITING_CONFIRMATION'`),
    get(`SELECT COUNT(*)::int AS n FROM withdrawals WHERE status = 'PENDING'`),
    get(`SELECT COUNT(*)::int AS n FROM refund_requests WHERE status = 'PENDING'`),
    get(`SELECT COALESCE(SUM(o.price_per_cents - c.reward_cents),0)::bigint AS c
           FROM task_claims c JOIN task_orders o ON o.id = c.order_id
          WHERE c.status = 'APPROVED' AND c.resolved_at >= ?`, [dayStart.toISOString()]),
    get(`SELECT COALESCE(SUM(amount_cents),0)::bigint AS c FROM membership_requests WHERE status = 'APPROVED' AND resolved_at >= ?`, [dayStart.toISOString()]),
  ]);
  const byRole = Object.fromEntries(users.map((u) => [u.role, u.n]));
  return {
    role: "ADMIN",
    newUsers24h: { creators: byRole.CREATOR || 0, advertisers: byRole.ADVERTISER || 0 },
    pending: {
      deposits: dep.n, membership: mem.n, taskOrders: ord.n, withdrawals: wd.n, refunds: ref.n,
      total: dep.n + mem.n + ord.n + wd.n + ref.n,
    },
    earnedToday: rs(Number(taskProfit.c) + Number(memRev.c)),
    note: "Earned today = quick-task profit + approved memberships (campaign commission is in Earnings).",
  };
}

router.get("/", requireAuth, asyncHandler(async (req, res) => {
  const { role, id } = req.user;
  if (role === "CREATOR") return res.json(await forCreator(id));
  if (role === "ADVERTISER") return res.json(await forAdvertiser(id));
  if (role === "ADMIN") return res.json(await forAdmin());
  res.json({ role });
}));

module.exports = router;
