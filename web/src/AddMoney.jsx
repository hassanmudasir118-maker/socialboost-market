import React, { useState, useEffect, useCallback } from "react";
import { Wallet as WalletIcon, Plus, Clock, CheckCircle2, XCircle, ArrowLeft, Copy, Receipt, Printer, RotateCcw, ShieldCheck, Smartphone, Landmark } from "lucide-react";
import { api } from "./api";
import { fmt } from "./shared";

const METHOD_LABEL = { EASYPAISA: "EasyPaisa", JAZZCASH: "JazzCash", BANK_TRANSFER: "Bank Transfer" };
const METHOD_ICON = { EASYPAISA: Smartphone, JAZZCASH: Smartphone, BANK_TRANSFER: Landmark };
const STATUS_BADGE = { AWAITING_PAYMENT: "badge-muted", PENDING_REVIEW: "badge-gold", SUCCEEDED: "badge-mint", FAILED: "badge-red", CANCELLED: "badge-muted", EXPIRED: "badge-muted" };
const REASON_TEXT = {
  DEPOSIT: "Money added", CAMPAIGN_PAYMENT: "Paid for a campaign", TASK_ORDER_PAYMENT: "Paid for a follower/like order",
  REFUND_REQUEST: "Refund requested", REFUND_REJECTED: "Refund returned to balance", ADMIN_ADJUSTMENT: "Balance adjustment",
};
const when = (iso) => (iso ? new Date(iso).toLocaleString() : "");

function copyText(t) { try { navigator.clipboard.writeText(t); } catch (_) {} }

function Receipt_({ d, onClose }) {
  return (
    <div className="wl-overlay" onClick={onClose}>
      <div className="wl-receipt" onClick={(e) => e.stopPropagation()} id="wl-receipt-print">
        <div className="wl-receipt-head">
          <Receipt size={22} />
          <div><div className="disp" style={{ fontSize: 18, fontWeight: 600 }}>SocialBoost Market</div><div className="row-sub">Payment receipt</div></div>
        </div>
        <div className="wl-receipt-amount mono">{fmt(d.amount)}</div>
        <div style={{ textAlign: "center", marginBottom: 14 }}><span className={`badge ${STATUS_BADGE[d.status]}`}>{d.statusLabel}</span></div>
        {[
          ["Receipt no.", d.receiptNo], ["Method", METHOD_LABEL[d.method] || d.method], ["Transaction ID", d.reference || "-"],
          ["Your number", d.senderNumber || "-"], ["Started", when(d.createdAt)], ["Confirmed", d.status === "SUCCEEDED" ? when(d.reviewedAt) : "-"],
          ["Fee", "Rs 0.00"],
        ].map(([k, v]) => <div className="wl-kv" key={k}><span>{k}</span><b>{v}</b></div>)}
        {d.failureReason && <p style={{ color: "var(--coral)", marginTop: 10 }}>{d.failureReason}</p>}
        <div style={{ display: "flex", gap: 10, marginTop: 18, justifyContent: "center" }} className="wl-noprint">
          <button className="btn btn-primary btn-sm" onClick={() => window.print()}><Printer size={14} /> Print / Save as PDF</button>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

function AddFlow({ config, onDone, onBack }) {
  const [step, setStep] = useState("amount"); // amount -> pay -> sent
  const [amount, setAmount] = useState(1000);
  const [custom, setCustom] = useState("");
  const [method, setMethod] = useState(config.methods[0]?.method || "");
  const [dep, setDep] = useState(null);
  const [account, setAccount] = useState(null);
  const [reference, setReference] = useState("");
  const [sender, setSender] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const rupees = custom !== "" ? Math.floor(Number(custom)) : amount;
  const valid = Number.isInteger(rupees) && rupees >= config.min && rupees <= config.max;

  const start = async () => {
    setBusy(true); setError("");
    try {
      const r = await api.depositStart(rupees, method);
      setDep(r.deposit); setAccount(r.account); setStep("pay");
    } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const send = async () => {
    setBusy(true); setError("");
    try {
      const r = await api.depositProof(dep.id, reference.trim(), sender.trim() || undefined);
      setDep(r.deposit); setStep("sent");
    } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const cancel = async () => { try { if (dep) await api.depositCancel(dep.id); } catch (_) {} onBack(); };

  if (config.methods.length === 0) {
    return <div className="panel"><div className="panel-body"><div className="empty">Add Money is not switched on yet. The owner must add the EasyPaisa / JazzCash account number first.</div></div></div>;
  }

  if (step === "sent") {
    return (
      <div className="panel wl-fade"><div className="panel-body wl-center">
        <div className="wl-icon wl-icon-gold"><Clock size={34} /></div>
        <h2 className="disp">Payment received for checking</h2>
        <p style={{ maxWidth: 420 }}>We are checking your {METHOD_LABEL[dep.method]} payment of <b>{fmt(dep.amount)}</b>. Your balance is added as soon as it is confirmed. You get a notification.</p>
        <p className="row-sub">Receipt {dep.receiptNo}</p>
        <button className="btn btn-primary" onClick={onDone}>Back to wallet</button>
      </div></div>
    );
  }

  if (step === "pay") {
    return (
      <div className="panel wl-fade">
        <div className="panel-head"><h3>Step 2 of 2: Send the money</h3></div>
        <div className="panel-body" style={{ padding: 20 }}>
          <div className="wl-order">
            <div className="wl-kv"><span>Amount to send</span><b className="mono">{fmt(dep.amount)}</b></div>
            <div className="wl-kv"><span>Fee</span><b>Rs 0.00</b></div>
            <div className="wl-kv"><span>You will get in balance</span><b className="mono" style={{ color: "var(--mint)" }}>{fmt(dep.amount)}</b></div>
          </div>
          <div className="wl-account">
            <div className="row-sub">Send exactly {fmt(dep.amount)} by {account.label} to</div>
            <div className="wl-acc-num mono">{account.accountNumber} <button className="btn btn-ghost btn-sm" onClick={() => copyText(account.accountNumber)}><Copy size={13} /> Copy</button></div>
            <div>{account.accountName}{account.bankName ? ` · ${account.bankName}` : ""}</div>
          </div>
          <p className="row-sub" style={{ margin: "14px 0" }}>After you send, type the Transaction ID from your payment message. Do not press the button before you have paid.</p>
          <div className="field"><label>Transaction ID</label><input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="e.g. 31245678901" /></div>
          <div className="field"><label>Your {METHOD_LABEL[dep.method]} number (optional)</label><input value={sender} onChange={(e) => setSender(e.target.value)} placeholder="03xx xxxxxxx" inputMode="tel" /></div>
          {error && <div className="auth-error" style={{ marginBottom: 12 }}>{error}</div>}
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <button className="btn btn-primary" disabled={busy || reference.trim().length < 6} onClick={send}>{busy ? "Sending…" : "I have paid"}</button>
            <button className="btn btn-ghost" onClick={cancel}>Cancel</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="panel wl-fade">
      <div className="panel-head"><h3>Step 1 of 2: Choose amount</h3></div>
      <div className="panel-body" style={{ padding: 20 }}>
        <div className="wl-chips">
          {config.presets.map((p) => (
            <button key={p} className={`wl-chip ${custom === "" && amount === p ? "on" : ""}`} onClick={() => { setAmount(p); setCustom(""); }}>Rs {p.toLocaleString()}</button>
          ))}
        </div>
        <div className="field" style={{ maxWidth: 260, marginTop: 14 }}>
          <label>Or type your own amount (Rs {config.min} to Rs {config.max.toLocaleString()})</label>
          <input type="number" min={config.min} max={config.max} value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="e.g. 1500" inputMode="numeric" />
        </div>
        <h4 style={{ margin: "18px 0 10px" }}>Payment method</h4>
        <div className="wl-methods">
          {config.methods.map((m) => {
            const Icon = METHOD_ICON[m.method] || Smartphone;
            return (
              <button key={m.method} className={`wl-method ${method === m.method ? "on" : ""}`} onClick={() => setMethod(m.method)}>
                <Icon size={22} /><b>{m.label}</b><span className="row-sub">No fee</span>
              </button>
            );
          })}
        </div>
        <div className="wl-order" style={{ marginTop: 18 }}>
          <div className="wl-kv"><span>Amount</span><b className="mono">{valid ? fmt(rupees) : "-"}</b></div>
          <div className="wl-kv"><span>Fee</span><b>Rs 0.00</b></div>
          <div className="wl-kv"><span>Added to balance</span><b className="mono" style={{ color: "var(--mint)" }}>{valid ? fmt(rupees) : "-"}</b></div>
        </div>
        {error && <div className="auth-error" style={{ marginTop: 12 }}>{error}</div>}
        <div style={{ display: "flex", gap: 10, marginTop: 16 }}>
          <button className="btn btn-primary" disabled={!valid || !method || busy} onClick={start}>{busy ? "Please wait…" : "Continue"}</button>
          <button className="btn btn-ghost" onClick={onBack}><ArrowLeft size={14} /> Back</button>
        </div>
        <p className="row-sub" style={{ marginTop: 14 }}><ShieldCheck size={13} style={{ verticalAlign: -2 }} /> Your balance is only added after we confirm the money arrived.</p>
      </div>
    </div>
  );
}

function RefundBox({ balance, onDone, methods }) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("EASYPAISA");
  const [name, setName] = useState("");
  const [num, setNum] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true); setErr("");
    try { await api.refundRequest({ amount: Math.floor(Number(amount)), method, accountName: name || undefined, accountNumber: num }); setOpen(false); setAmount(""); onDone(); }
    catch (e) { setErr(e.message); }
    setBusy(false);
  };
  if (!open) return <button className="btn btn-ghost btn-sm" disabled={balance < 100} onClick={() => setOpen(true)}><RotateCcw size={14} /> Request refund</button>;
  return (
    <div className="wl-order" style={{ marginTop: 12 }}>
      <p className="row-sub" style={{ marginBottom: 10 }}>The amount leaves your balance now. The admin sends it back to your account by hand. If it is rejected, it returns to your balance.</p>
      <div className="field"><label>Amount (Rs)</label><input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={`Max ${Math.floor(balance)}`} /></div>
      <div className="field"><label>Send to</label>
        <select value={method} onChange={(e) => setMethod(e.target.value)}>{Object.entries(METHOD_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
      <div className="field"><label>Account name</label><input value={name} onChange={(e) => setName(e.target.value)} /></div>
      <div className="field"><label>Account number</label><input value={num} onChange={(e) => setNum(e.target.value)} inputMode="tel" /></div>
      {err && <div className="auth-error" style={{ marginBottom: 10 }}>{err}</div>}
      <div style={{ display: "flex", gap: 10 }}>
        <button className="btn btn-primary btn-sm" disabled={busy || !amount || num.length < 6} onClick={submit}>Send request</button>
        <button className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </div>
  );
}

export default function AddMoney({ startAdding = false }) {
  const [data, setData] = useState(null);
  const [config, setConfig] = useState(null);
  const [view, setView] = useState(startAdding ? "add" : "home");
  const [tab, setTab] = useState("deposits");
  const [receipt, setReceipt] = useState(null);
  const [err, setErr] = useState("");

  const load = useCallback(() => api.depositsWallet().then(setData).catch((e) => setErr(e.message)), []);
  useEffect(() => { load(); api.depositsConfig().then(setConfig).catch((e) => setErr(e.message)); }, [load]);

  if (!data || !config) return <div className="empty">{err || "Loading wallet…"}</div>;
  if (view === "add") return <AddFlow config={config} onDone={() => { setView("home"); load(); }} onBack={() => { setView("home"); load(); }} />;

  return (
    <>
      <div className="wl-hero wl-fade">
        <div>
          <div className="wl-hero-lbl"><WalletIcon size={15} /> Available balance</div>
          <div className="wl-hero-val mono">{fmt(data.balance)}</div>
          <div className="wl-hero-sub">{data.pending > 0 ? `${fmt(data.pending)} is being checked` : "Use it to pay for campaigns and follower orders"}</div>
        </div>
        <button className="btn btn-primary wl-hero-btn" onClick={() => setView("add")}><Plus size={17} /> Add Money</button>
      </div>

      <div className="stat-grid" style={{ marginTop: 16 }}>
        <div className="stat-card"><div className="stat-val">{fmt(data.totalAdded)}</div><div className="stat-lbl">Total added</div></div>
        <div className="stat-card"><div className="stat-val">{fmt(data.totalSpent)}</div><div className="stat-lbl">Total spent</div></div>
        <div className="stat-card"><div className="stat-val">{fmt(data.pending)}</div><div className="stat-lbl">Pending</div></div>
      </div>

      <div className="panel" style={{ marginTop: 18 }}>
        <div className="panel-head" style={{ gap: 8, flexWrap: "wrap" }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {[["deposits", "Payments"], ["billing", "Billing history"], ["refunds", "Refunds"]].map(([k, l]) => (
              <button key={k} className={`btn btn-sm ${tab === k ? "btn-primary" : "btn-ghost"}`} onClick={() => setTab(k)}>{l}</button>
            ))}
          </div>
        </div>
        <div className="panel-body">
          {tab === "deposits" && (data.deposits.length === 0 ? <div className="empty">No payments yet. Press Add Money to start.</div> : data.deposits.map((d) => (
            <div className="row" key={d.id}>
              <div>
                <div className="row-title">{fmt(d.amount)} · {METHOD_LABEL[d.method]}</div>
                <div className="row-sub">{when(d.createdAt)} · {d.receiptNo}</div>
                {d.failureReason && <div className="row-sub" style={{ color: "var(--coral)" }}>{d.failureReason}</div>}
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <span className={`badge ${STATUS_BADGE[d.status]}`}>{d.statusLabel}</span>
                {d.status === "AWAITING_PAYMENT" && <button className="btn btn-ghost btn-sm" onClick={async () => { await api.depositCancel(d.id).catch(() => {}); load(); }}>Cancel</button>}
                <button className="btn btn-ghost btn-sm" onClick={() => setReceipt(d)}><Receipt size={13} /> Receipt</button>
              </div>
            </div>
          )))}
          {tab === "billing" && (data.ledger.length === 0 ? <div className="empty">No activity yet.</div> : data.ledger.map((l) => (
            <div className="row" key={l.id}>
              <div><div className="row-title">{REASON_TEXT[l.reason] || l.reason}</div><div className="row-sub">{when(l.createdAt)} · Balance after: {fmt(l.balanceAfter)}</div></div>
              <div className="mono" style={{ color: l.direction === "CREDIT" ? "var(--mint)" : "var(--text-dim)" }}>{l.direction === "CREDIT" ? "+" : "-"}{fmt(l.amount)}</div>
            </div>
          )))}
          {tab === "refunds" && (
            <div style={{ padding: 16 }}>
              <RefundBox balance={data.balance} onDone={load} />
              {data.refunds.length === 0 ? <div className="empty">No refund requests.</div> : data.refunds.map((r) => (
                <div className="row" key={r.id}>
                  <div><div className="row-title">{fmt(r.amount)} to {METHOD_LABEL[r.method]} {r.accountNumber}</div><div className="row-sub">{when(r.createdAt)}{r.note ? ` · ${r.note}` : ""}</div></div>
                  <span className={`badge ${r.status === "PAID" ? "badge-mint" : r.status === "REJECTED" ? "badge-red" : "badge-gold"}`}>{r.status === "PAID" ? "Sent" : r.status === "REJECTED" ? "Returned" : "Pending"}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      {receipt && <Receipt_ d={receipt} onClose={() => setReceipt(null)} />}
    </>
  );
}
