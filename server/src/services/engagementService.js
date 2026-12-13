const { get, all } = require("../db");

// Creator levels. They are a badge plus a higher daily task limit. They never
// create money by themselves: every reward still needs the advertiser's approval.
const LEVELS = [
  { id: "STARTER",  name: "Starter",  min: 0,    dailyLimit: 150 },
  { id: "BRONZE",   name: "Bronze",   min: 25,   dailyLimit: 175 },
  { id: "SILVER",   name: "Silver",   min: 100,  dailyLimit: 200 },
  { id: "GOLD",     name: "Gold",     min: 300,  dailyLimit: 250 },
  { id: "PLATINUM", name: "Platinum", min: 1000, dailyLimit: 300 },
  { id: "DIAMOND",  name: "Diamond",  min: 3000, dailyLimit: 400 },
];
const PK_OFFSET_MS = 5 * 3600000; // streak days follow Pakistan time

function levelFor(approved) {
  let i = 0;
  for (let k = 0; k < LEVELS.length; k++) if (approved >= LEVELS[k].min) i = k;
  return { index: i, level: LEVELS[i], next: LEVELS[i + 1] || null };
}

async function approvedCount(userId) {
  const r = await get("SELECT COUNT(*)::int AS n FROM task_claims WHERE creator_id = ? AND status = 'APPROVED'", [userId]);
  return r.n;
}

async function dailyLimitFor(userId) {
  return levelFor(await approvedCount(userId)).level.dailyLimit;
}

const dayOf = (ms) => new Date(ms + PK_OFFSET_MS).toISOString().slice(0, 10);

/** Consecutive days (up to today) on which the creator sent in at least one task. */
function streakFrom(dates) {
  const set = new Set(dates);
  const now = Date.now();
  let cursor = set.has(dayOf(now)) ? now : now - 86400000; // a streak survives until the end of the next day
  let n = 0;
  while (set.has(dayOf(cursor))) { n++; cursor -= 86400000; }
  return n;
}

function mask(name) {
  const s = String(name || "Creator").trim();
  return s.slice(0, 3) + "***";
}

async function getProgress(userId) {
  const approved = await approvedCount(userId);
  const { level, next, index } = levelFor(approved);

  const days = await all(
    "SELECT DISTINCT substr((claimed_at::timestamp + interval '5 hours')::text, 1, 10) AS d FROM task_claims WHERE creator_id = ? AND claimed_at IS NOT NULL AND status <> 'REJECTED' AND claimed_at > ?",
    [userId, new Date(Date.now() - 90 * 86400000).toISOString()]
  );
  const streak = streakFrom(days.map((r) => r.d));

  const since = new Date(Date.now() - 7 * 86400000).toISOString();
  const board = await all(
    `SELECT c.creator_id, COUNT(*)::int AS n, MAX(p.display_name) AS name
       FROM task_claims c LEFT JOIN profiles p ON p.user_id = c.creator_id
      WHERE c.status = 'APPROVED' AND c.resolved_at >= ?
      GROUP BY c.creator_id ORDER BY n DESC, c.creator_id LIMIT 50`, [since]);
  const myIdx = board.findIndex((r) => r.creator_id === userId);
  const todayCount = await get("SELECT COUNT(*)::int AS n FROM task_claims WHERE creator_id = ? AND claimed_at > ?", [userId, new Date(Date.now() - 86400000).toISOString()]);

  return {
    approved,
    level: { id: level.id, name: level.name, number: index + 1, dailyLimit: level.dailyLimit },
    next: next ? { name: next.name, needs: next.min, remaining: next.min - approved, progress: Math.min(1, (approved - level.min) / (next.min - level.min)) } : null,
    streak,
    todayCount: todayCount.n,
    leaderboard: board.slice(0, 10).map((r, i) => ({ rank: i + 1, name: mask(r.name), count: r.n, you: r.creator_id === userId })),
    myRank: myIdx >= 0 ? myIdx + 1 : null,
    myWeek: myIdx >= 0 ? board[myIdx].n : 0,
  };
}

module.exports = { LEVELS, levelFor, dailyLimitFor, getProgress, streakFrom };
