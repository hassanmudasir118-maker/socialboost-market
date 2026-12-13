import React, { useState, useEffect } from "react";
import { Check, Crown, Receipt, Printer, RefreshCw, Sparkles } from "lucide-react";
import { api } from "./api";
import { fmt } from "./shared";

const when = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "-");
const daysLeft = (iso) => Math.max(0, Math.ceil((new Date(iso) - Date.now()) / 86400000));
const BILLING_LABEL = { MONTHLY: "Monthly", ANNUAL: "Yearly" };

function Invoice({ id, onClose }) {
  const [inv, setInv] = useState(null);
  const [err, setErr] = useState("");
  useEffect(() => { api.membershipInvoice(id).then((r) => setInv(r.invoice)).catch((e) => setErr(e.message)); }, [id]);
  return (
    <div className="wl-overlay" onClick={onClose}>
      <div className="wl-receipt" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()} id="wl-receipt-print">
        {!inv ? <div className="empty">{err || "Loading…"}</div> : (
          <>
            <div className="wl-receipt-head">
              <Receipt size={22} />
              <div><div className="disp" style={{ fontSize: 18, fontWeight: 600 }}>SocialBoost Market</div><div className="row-sub">Invoice {inv.invoiceNo}</div></div>
            </div>
            <div className="wl-receipt-amount mono">{fmt(inv.amount)}</div>
            <div style={{ textAlign: "center", marginBottom: 14 }}><span className="badge badge-mint">Paid</span></div>
            {[
              ["Billed to", inv.billedTo.name], ["Email", inv.billedTo.email],
              ["Plan", `${inv.planName} (${BILLING_LABEL[inv.billing]})`],
              ["Period", `${when(inv.periodStart)} to ${when(inv.periodEnd)}`],
              ["Paid with", inv.paidVia === "BALANCE" ? "Account balance" : "EasyPaisa / JazzCash"],
              ["Reference", inv.paidVia === "BALANCE" ? "-" : inv.reference],
              ["Issued", when(inv.issuedAt)], ["Fee / tax", "Rs 0.00"],
            ].map(([k, v]) => <div className="wl-kv" key={k}><span>{k}</span><b>{v}</b></div>)}
            <div style={{ display: "flex", gap: 10, marginTop: 18, justifyContent: "center" }} className="wl-noprint">
              <button className="btn btn-primary btn-sm" onClick={() => window.print()}><Printer size={14} /> Print / Save as PDF</button>
              <button className="btn btn-ghost btn-sm" onClick={onClose}>Close</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// Advertiser membership page: plans, monthly/yearly billing, pay by balance or
// EasyPaisa/JazzCash, renewal control and invoices. The only real benefit of a
// plan is a lower commission, which the server applies at checkout.
export default function Membership({ onNavigate }) {
  const [data, setData] = useState(null);
  const [invoices, setInvoices] = useState([]);
  const [billing, setBilling] = useState("MONTHLY");
  const [planId, setPlanId] = useState(null);
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [openInvoice, setOpenInvoice] = useState(null);

  const load = () => {
    api.getMembership().then(setData).catch((e) => setMsg({ type: "err", text: e.message }));
    api.membershipInvoices().then((r) => setInvoices(r.invoices)).catch(() => {});
  };
  useEffect(() => { load(); }, []);

  if (!data) return <div className="empty">{msg ? msg.text : "Loading…"}</div>;

  const current = data.current.plan;
  const paid = current.id !== "FREE";
  const chosen = data.plans.find((p) => p.id === planId);
  const priceOf = (p) => (billing === "ANNUAL" ? p.priceAnnual : p.price);
  const amount = chosen ? priceOf(chosen) : 0;
  const days = billing === "ANNUAL" ? 365 : 30;
  const sameAsCurrent = chosen && chosen.id === current.id;
  const canUseBalance = chosen && data.balance >= amount;

  const run = async (fn, okText) => {
    setBusy(true); setMsg(null);
    try { await fn(); setMsg({ type: "ok", text: okText }); setPlanId(null); setReference(""); load(); }
    catch (e) { setMsg({ type: "err", text: e.message }); }
    setBusy(false);
  };

  return (
    <>
      <div className="wl-hero wl-fade">
        <div>
          <div className="wl-hero-lbl"><Crown size={15} /> Your plan</div>
          <div className="wl-hero-val disp">{current.name}</div>
          <div className="wl-hero-sub">
            {paid ? `Active until ${when(data.current.expiresAt)} (${daysLeft(data.current.expiresAt)} days left). ${data.current.autoRenew ? "We will remind you before it ends." : "Renewal reminders are off."}` : "Upgrade to pay less commission on every campaign."}
          </div>
          {data.pendingRequest && <div className="wl-hero-sub" style={{ marginTop: 6 }}>Your {data.pendingRequest.planId} payment is waiting for the admin to check.</div>}
        </div>
        {paid && (
          <button className="btn btn-ghost btn-sm" onClick={() => run(() => api.setAutoRenew(!data.current.autoRenew), data.current.autoRenew ? "Renewal reminders are off. Your plan stays active until the end date." : "Renewal reminders are on.")}>
            <RefreshCw size={14} /> {data.current.autoRenew ? "Stop renewal reminders" : "Turn reminders on"}
          </button>
        )}
      </div>

      <div style={{ display: "flex", justifyContent: "center", margin: "22px 0 14px" }}>
        <div className="bill-toggle">
          {["MONTHLY", "ANNUAL"].map((b) => (
            <button key={b} className={billing === b ? "on" : ""} onClick={() => setBilling(b)}>
              {BILLING_LABEL[b]}{b === "ANNUAL" && <span className="bill-save"> 2 months free</span>}
            </button>
          ))}
        </div>
      </div>

      <div className="plan-grid">
        {data.plans.map((p) => {
          const isCurrent = p.id === current.id;
          const popular = p.id === "VIP";
          return (
            <div key={p.id} className={`plan-card ${planId === p.id ? "sel" : ""} ${popular ? "pop" : ""}`}>
              {popular && <div className="plan-pop"><Sparkles size={12} /> Most popular</div>}
              <div className="disp plan-name">{p.name}</div>
              <div className="plan-price mono">{p.price === 0 ? "Free" : fmt(priceOf(p))}<span>{p.price === 0 ? "" : billing === "ANNUAL" ? " / year" : " / month"}</span></div>
              <ul className="plan-feat">{p.features.map((f) => <li key={f}><Check size={14} /> {f}</li>)}</ul>
              <div style={{ marginTop: "auto", paddingTop: 14 }}>
                {isCurrent ? <span className="badge badge-mint">Your plan</span>
                  : p.price === 0 ? <span className="row-sub">Starting plan</span>
                  : <button className="btn btn-primary btn-sm" disabled={!!data.pendingRequest} onClick={() => { setPlanId(p.id); setMsg(null); }}>{paid && p.price < current.price ? "Switch to" : paid ? "Upgrade to" : "Choose"} {p.name}</button>}
                {isCurrent && p.price > 0 && <button className="btn btn-ghost btn-sm" style={{ marginLeft: 8 }} onClick={() => { setPlanId(p.id); setMsg(null); }}>Renew</button>}
              </div>
            </div>
          );
        })}
      </div>

      {chosen && (
        <div className="panel wl-fade" style={{ marginTop: 18 }}>
          <div className="panel-head"><h3>Checkout: {chosen.name} ({BILLING_LABEL[billing]})</h3></div>
          <div className="panel-body" style={{ padding: 20 }}>
            <div className="wl-order">
              <div className="wl-kv"><span>Plan</span><b>{chosen.name} · {BILLING_LABEL[billing]}</b></div>
              <div className="wl-kv"><span>Lasts</span><b>{days} days{sameAsCurrent ? " (added on top of your current end date)" : " from today"}</b></div>
              <div className="wl-kv"><span>Fee / tax</span><b>Rs 0.00</b></div>
              <div className="wl-kv"><span>Total</span><b className="mono" style={{ color: "var(--mint)" }}>{fmt(amount)}</b></div>
            </div>
            {paid && !sameAsCurrent && <p className="row-sub" style={{ marginTop: 10 }}>Changing plan starts the new plan today. The days left on your current plan are not carried over.</p>}

            <h4 style={{ margin: "18px 0 8px" }}>Option 1: pay from your balance (instant)</h4>
            {canUseBalance
              ? <button className="btn btn-primary" disabled={busy} onClick={() => run(() => api.buyMembershipFromBalance(chosen.id, billing), "Your plan is active. Your invoice is below.")}>{busy ? "Please wait…" : `Pay ${fmt(amount)} from balance (${fmt(data.balance)})`}</button>
              : <p className="row-sub">Your balance is {fmt(data.balance)}. Add money first to pay instantly. {onNavigate && <button className="btn btn-ghost btn-sm" onClick={() => onNavigate("addmoney")}>Add Money</button>}</p>}

            <h4 style={{ margin: "18px 0 8px" }}>Option 2: send by EasyPaisa / JazzCash</h4>
            <p>1. Send <b>{fmt(amount)}</b> to:</p>
            <div style={{ margin: "8px 0 14px" }}>
              {data.payTo.map((a) => <div key={a.method} className="row-sub" style={{ marginBottom: 4 }}>{a.method}: <b>{a.accountNumber}</b> ({a.accountName})</div>)}
            </div>
            <div className="field">
              <label>2. Transaction ID from your payment message</label>
              <input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="e.g. 31245678901" />
            </div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <button className="btn btn-primary" disabled={busy || reference.trim().length < 6} onClick={() => run(() => api.requestMembership(chosen.id, reference.trim(), billing), "Request sent. The admin will check your payment and activate your plan.")}>Send for approval</button>
              <button className="btn btn-ghost" onClick={() => setPlanId(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {msg && <p style={{ marginTop: 14, color: msg.type === "ok" ? "var(--mint)" : "var(--coral)" }}>{msg.text}</p>}

      <div className="panel" style={{ marginTop: 18 }}>
        <div className="panel-head"><h3>Invoices</h3><span className="badge badge-muted">{invoices.length}</span></div>
        <div className="panel-body">
          {invoices.length === 0 ? <div className="empty">No invoices yet. One is created every time a plan payment is confirmed.</div> : invoices.map((i) => (
            <div className="row" key={i.id}>
              <div><div className="row-title">{i.planName} · {BILLING_LABEL[i.billing]} · {fmt(i.amount)}</div><div className="row-sub">{i.invoiceNo} · {when(i.issuedAt)}</div></div>
              <button className="btn btn-ghost btn-sm" onClick={() => setOpenInvoice(i.id)}><Receipt size={13} /> View / Download</button>
            </div>
          ))}
        </div>
      </div>
      {openInvoice && <Invoice id={openInvoice} onClose={() => setOpenInvoice(null)} />}
    </>
  );
}
