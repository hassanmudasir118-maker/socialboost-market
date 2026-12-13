import React, { useState, useEffect } from "react";
import { Sparkles, Clock, Wallet, Users, AlertCircle, Zap } from "lucide-react";
import { api } from "./api";
import { fmt, PLATFORM_ICONS, PLATFORM_LABELS } from "./shared";

function Skeleton() {
  return (
    <div className="ins-grid">
      {[0, 1, 2].map((i) => <div key={i} className="stat-card"><div className="skel" style={{ width: "55%", height: 12 }} /><div className="skel" style={{ width: "40%", height: 26, marginTop: 12 }} /></div>)}
    </div>
  );
}

function Stat({ label, value, sub, color, onClick }) {
  return (
    <div className="stat-card ins-stat" onClick={onClick} style={onClick ? { cursor: "pointer" } : undefined}>
      <div className="row-sub">{label}</div>
      <div className="mono ins-num" style={color ? { color } : undefined}>{value}</div>
      {sub && <div className="row-sub">{sub}</div>}
    </div>
  );
}

function Bar({ percent }) {
  return <div className="ins-bar"><div className="ins-bar-fill" style={{ width: `${Math.min(100, percent)}%` }} /></div>;
}

function Creator({ d, go }) {
  return (
    <>
      <div className="ins-grid">
        <Stat label="Tasks you can do now" value={d.openTasks} sub="Open follower tasks" onClick={() => go("quicktasks")} />
        <Stat label="Today" value={`${d.todayDone} / ${d.dailyLimit}`} sub={`${d.left} more allowed today`} />
        <Stat label="Waiting for check" value={fmt(d.waitingAmount)} sub={`${d.waitingCount} task${d.waitingCount === 1 ? "" : "s"}`} color="var(--gold)" />
      </div>
      {d.forYou.length > 0 && (
        <div className="panel" style={{ marginTop: 14 }}>
          <div className="ins-title"><Sparkles size={16} /> For you</div>
          {d.forYou.map((t) => {
            const Icon = PLATFORM_ICONS[t.platform] || PLATFORM_ICONS.OTHER;
            return (
              <div key={t.id} className="ins-row" onClick={() => go("quicktasks")}>
                <Icon size={18} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600 }}>{PLATFORM_LABELS[t.platform] || t.platform} · {t.action.toLowerCase()}</div>
                  <div className="row-sub">{t.targetName || "Open task"} · {t.left} spots left</div>
                </div>
                <div className="mono" style={{ color: "var(--mint)" }}>{fmt(t.reward)}</div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

function Advertiser({ d, go }) {
  const q = d.quickTasks;
  return (
    <>
      <div className="ins-grid">
        <Stat label="Add Money balance" value={fmt(d.funds)} sub="Ready to use" color="var(--mint)" onClick={() => go("addmoney")} />
        <Stat label="Follower orders running" value={q.running} sub={q.waitingPayment ? `${q.waitingPayment} waiting for payment` : "All paid"} />
        <Stat label="Spent / remaining" value={`${fmt(q.spent)} / ${fmt(q.remaining)}`} sub={`${q.done} of ${q.total} done`} />
      </div>
      {q.latest.length > 0 && (
        <div className="panel" style={{ marginTop: 14 }}>
          <div className="ins-title"><Zap size={16} /> Live results</div>
          {q.latest.map((o) => {
            const Icon = PLATFORM_ICONS[o.platform] || PLATFORM_ICONS.OTHER;
            return (
              <div key={o.id} style={{ padding: "8px 0" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <Icon size={16} />
                  <div style={{ flex: 1, minWidth: 0, fontWeight: 600 }}>{o.targetName || o.action.toLowerCase()}</div>
                  <div className="mono row-sub">{o.done} / {o.total}</div>
                </div>
                <Bar percent={o.percent} />
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

function Admin({ d, go }) {
  const p = d.pending;
  const items = [
    ["Deposits", p.deposits, "deposits"], ["Memberships", p.membership, "membership"],
    ["Follower orders", p.taskOrders, "tasks"], ["Withdrawals", p.withdrawals, "withdrawals"],
  ].filter((x) => x[1] > 0);
  return (
    <>
      <div className="ins-grid">
        <Stat label="New in 24 hours" value={d.newUsers24h.creators + d.newUsers24h.advertisers} sub={`${d.newUsers24h.creators} creators · ${d.newUsers24h.advertisers} advertisers`} onClick={() => go("users")} />
        <Stat label="Waiting for you" value={p.total} sub={p.total ? "Payments to check" : "Nothing pending"} color={p.total ? "var(--gold)" : undefined} />
        <Stat label="Earned today" value={fmt(d.earnedToday)} sub="Tasks + memberships" color="var(--mint)" onClick={() => go("earnings")} />
      </div>
      {items.length > 0 && (
        <div className="panel" style={{ marginTop: 14 }}>
          <div className="ins-title"><AlertCircle size={16} /> To do</div>
          {items.map(([label, n, tab]) => (
            <div key={tab} className="ins-row" onClick={() => go(tab)}>
              <Clock size={16} /><div style={{ flex: 1 }}>{label}</div><div className="mono">{n}</div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

export default function Insights({ role, onNavigate }) {
  const [d, setD] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    api.getInsights().then((r) => { if (live) setD(r); }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [role]);

  if (failed) return null; // the summary is optional; the dashboard still works without it
  if (!d) return <div className="wl-fade" style={{ marginBottom: 18 }}><Skeleton /></div>;
  if (d.role !== role) return null;
  return (
    <div className="wl-fade" style={{ marginBottom: 18 }}>
      {role === "CREATOR" && <Creator d={d} go={onNavigate} />}
      {role === "ADVERTISER" && <Advertiser d={d} go={onNavigate} />}
      {role === "ADMIN" && <Admin d={d} go={onNavigate} />}
    </div>
  );
}
