import React, { useState, useEffect, useRef } from "react";
import { ExternalLink, CheckCircle2, Flame, Trophy, Medal } from "lucide-react";
import { api } from "./api";
import { fmt, PLATFORM_ICONS, PLATFORM_LABELS, PLATFORM_COLORS } from "./shared";

const STATUS_TEXT = { PENDING: "Waiting for check", APPROVED: "Paid", REJECTED: "Not accepted" };
const STATUS_BADGE = { PENDING: "badge-gold", APPROVED: "badge-mint", REJECTED: "badge-red" };

function loadName() { try { return localStorage.getItem("sbm_task_username") || ""; } catch { return ""; } }
function saveName(v) { try { localStorage.setItem("sbm_task_username", v); } catch { /* ignore */ } }

const LEVEL_COLOR = { STARTER: "#929BA8", BRONZE: "#CD7F32", SILVER: "#C0C7D1", GOLD: "#D8A94E", PLATINUM: "#7FD6E8", DIAMOND: "#8B93F8" };

// Level, streak and this week's leaderboard. Levels are a badge plus a higher
// daily task limit; they never add money by themselves.
function ProgressCard({ p, earned }) {
  const color = LEVEL_COLOR[p.level.id];
  return (
    <div className="prog-card wl-fade">
      <div className="prog-top">
        <div className="prog-level" style={{ borderColor: color, color }}>
          <Medal size={22} />
          <div><div className="disp" style={{ fontSize: 18, fontWeight: 700 }}>{p.level.name}</div><div className="row-sub">Level {p.level.number}</div></div>
        </div>
        <div className="prog-stat"><div className="mono prog-num"><Flame size={18} style={{ color: p.streak > 0 ? "var(--coral)" : "var(--text-faint)", verticalAlign: -3 }} /> {p.streak}</div><div className="row-sub">day streak</div></div>
        <div className="prog-stat"><div className="mono prog-num">{p.approved}</div><div className="row-sub">tasks approved</div></div>
        {earned !== undefined && <div className="prog-stat"><div className="mono prog-num" style={{ color: "var(--mint)" }}>{fmt(earned)}</div><div className="row-sub">earned</div></div>}
      </div>
      {p.next ? (
        <div style={{ marginTop: 14 }}>
          <div className="prog-bar"><div style={{ width: `${Math.round(p.next.progress * 100)}%`, background: color }} /></div>
          <div className="row-sub" style={{ marginTop: 6 }}>{p.next.remaining} more approved tasks to reach <b>{p.next.name}</b>. Higher levels get a bigger daily limit (now {p.level.dailyLimit} tasks a day).</div>
        </div>
      ) : <div className="row-sub" style={{ marginTop: 12 }}>You are at the top level. Daily limit: {p.level.dailyLimit} tasks.</div>}
      {p.streak === 0 && <div className="row-sub" style={{ marginTop: 8 }}>Do one task today to start a streak.</div>}
      {p.leaderboard.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600, marginBottom: 6 }}><Trophy size={16} style={{ color: "var(--gold)" }} /> This week's top creators</div>
          {p.leaderboard.map((r) => (
            <div key={r.rank} className={`lb-row ${r.you ? "me" : ""}`}>
              <span className="mono lb-rank">{r.rank}</span><span>{r.you ? "You" : r.name}</span><span className="mono" style={{ marginLeft: "auto" }}>{r.count} tasks</span>
            </div>
          ))}
          {p.myRank && p.myRank > 10 && <div className="row-sub" style={{ marginTop: 6 }}>Your rank this week: #{p.myRank} ({p.myWeek} tasks)</div>}
        </div>
      )}
    </div>
  );
}

function TaskCard({ task, minSeconds, onDone }) {
  const [phase, setPhase] = useState("idle"); // idle -> opened -> (ready)
  const [left, setLeft] = useState(0);
  const [username, setUsername] = useState(loadName());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const timer = useRef(null);
  const Icon = PLATFORM_ICONS[task.platform];

  useEffect(() => () => clearInterval(timer.current), []);

  const open = async () => {
    setErr(null);
    try {
      const r = await api.startTask(task.id);
      window.open(r.url, "_blank", "noopener,noreferrer");
      setPhase("opened");
      setLeft(r.minSeconds || minSeconds);
      clearInterval(timer.current);
      timer.current = setInterval(() => setLeft((s) => (s > 0 ? s - 1 : 0)), 1000);
    } catch (e) { setErr(e.message); }
  };

  const done = async () => {
    setBusy(true); setErr(null);
    try {
      await api.claimTask(task.id, username);
      saveName(username);
      onDone();
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };

  return (
    <div className="panel" style={{ marginBottom: 12 }}>
      <div className="panel-body" style={{ padding: 16 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
          <div style={{ width: 46, height: 46, borderRadius: 12, background: "var(--surface-2)", display: "flex", alignItems: "center", justifyContent: "center", color: PLATFORM_COLORS[task.platform] }}>
            {Icon && <Icon size={26} />}
          </div>
          <div style={{ flex: 1, minWidth: 160 }}>
            <div className="row-title">{task.actionLabel} {task.targetName ? `@${task.targetName.replace(/^@/, "")}` : `on ${PLATFORM_LABELS[task.platform]}`}</div>
            <div className="row-sub">{PLATFORM_LABELS[task.platform]} · {task.left} spots left</div>
          </div>
          <div className="mono" style={{ fontSize: 18, color: "var(--mint)" }}>+{fmt(task.reward)}</div>
          {phase === "idle" && <button className="btn btn-primary btn-sm" onClick={open}><ExternalLink size={14} /> Open {PLATFORM_LABELS[task.platform]}</button>}
        </div>

        {phase === "opened" && (
          <div style={{ marginTop: 14, paddingTop: 14, borderTop: "1px solid var(--border-soft)" }}>
            <p style={{ marginBottom: 10 }}>
              1. In the new tab, <b>{task.actionLabel.toLowerCase()}</b> the account.<br />
              2. Come back here, write <b>your own {PLATFORM_LABELS[task.platform]} username</b> so the advertiser can check, and press Done.
            </p>
            <div className="field" style={{ maxWidth: 320 }}>
              <label>Your {PLATFORM_LABELS[task.platform]} username</label>
              <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="@yourname" />
            </div>
            <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
              <button className="btn btn-primary btn-sm" disabled={busy || left > 0 || username.trim().length < 2} onClick={done}>
                <CheckCircle2 size={14} /> {left > 0 ? `Done (wait ${left}s)` : "✅ I did it"}
              </button>
              <button className="btn btn-ghost btn-sm" onClick={open}>Open link again</button>
            </div>
          </div>
        )}
        {err && <p style={{ marginTop: 10, color: "var(--coral)" }}>{err}</p>}
      </div>
    </div>
  );
}

export default function QuickTasks() {
  const [data, setData] = useState(null);
  const [progress, setProgress] = useState(null);
  const [mine, setMine] = useState(null);
  const [err, setErr] = useState(null);

  const load = () => {
    api.availableTasks().then(setData).catch((e) => setErr(e.message));
    api.myTasks().then(setMine).catch(() => {});
    api.taskProgress().then(setProgress).catch(() => {});
  };
  useEffect(() => { load(); }, []);

  if (!data) return <div className="empty">{err || "Loading…"}</div>;

  return (
    <>
      <div className="panel" style={{ marginBottom: 18 }}>
        <div className="panel-body" style={{ padding: 18 }}>
          <div className="disp" style={{ fontSize: 18, fontWeight: 600 }}>Do a quick task, earn money</div>
          <p style={{ marginTop: 6 }}>Open the account, follow (or like), come back and press ✅. Your reward is added to your wallet after the advertiser checks it (or automatically after 48 hours).</p>
          {mine && (
            <div style={{ display: "flex", gap: 24, marginTop: 12, flexWrap: "wrap" }}>
              <div><div className="mono" style={{ fontSize: 20, color: "var(--mint)" }}>{fmt(mine.totals.approved)}</div><div className="row-sub">Earned from tasks</div></div>
              <div><div className="mono" style={{ fontSize: 20 }}>{fmt(mine.totals.waiting)}</div><div className="row-sub">Waiting for check</div></div>
            </div>
          )}
        </div>
      </div>

      {progress && <ProgressCard p={progress} earned={mine ? mine.totals.approved : undefined} />}

      <h3 style={{ margin: "22px 0 12px" }}>Available tasks</h3>
      {data.tasks.length === 0 ? <div className="empty">No tasks right now. Please check again soon.</div>
        : data.tasks.map((t) => <TaskCard key={t.id} task={t} minSeconds={data.minSeconds} onDone={load} />)}

      {mine && mine.claims.length > 0 && (
        <div className="panel" style={{ marginTop: 22 }}>
          <div className="panel-head"><h3>My finished tasks</h3></div>
          <div className="panel-body">
            {mine.claims.map((c) => (
              <div className="row" key={c.id}>
                <div><div className="row-title">{c.action} · {PLATFORM_LABELS[c.platform]}{c.targetName ? ` · ${c.targetName}` : ""}</div>
                  <div className="row-sub">{new Date(c.claimedAt).toLocaleString()}{c.note ? ` · ${c.note}` : ""}</div></div>
                <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                  <span className="mono">{fmt(c.reward)}</span>
                  <span className={`badge ${STATUS_BADGE[c.status]}`}>{STATUS_TEXT[c.status]}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
