// frontend/src/pages/ForecastPage.jsx — where the money is heading (next 6 months) and an AI
// advisor that answers decision questions from the live numbers.
import { Fragment, useEffect, useRef, useState } from 'react';
import { ComposedChart, Bar, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Legend, ReferenceLine } from 'recharts';
import { t, isAr } from '../lib/i18n';
import { api } from '../lib/api';
import { useApi } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { money, pct, monthLabel, date, L } from '../lib/format';
import { Spinner, ErrorBox, Badge, Modal, useToast } from '../components/ui';

const sumObj = o => Object.values(o || {}).reduce((a, v) => a + v, 0);

export default function ForecastPage() {
  const { data: f, error, refetch } = useApi('/forecast?months=6');
  const { can } = useAuth();
  const [cashOpen, setCashOpen] = useState(false);
  if (error) return <ErrorBox error={error} retry={refetch} />;
  if (!f) return <Spinner />;

  const ms = f.months;
  const chart = ms.map(m => ({ label: monthLabel(m.month).split(' ')[0], in: m.expected.totalIn, out: m.expected.totalOut, cash: m.cashEnd ?? null }));
  const hasCash = f.cash.amount !== null && f.cash.amount !== undefined;
  const lowest = hasCash ? ms.reduce((a, m) => (m.cashEnd < a.cashEnd ? m : a), ms[0]) : null;
  const net6 = ms.reduce((a, m) => a + m.expected.net, 0);

  return (
    <div className="stack">
      <div className="grid g4">
        <div className="stat accent">
          <div className="stat-label">{t("Cash today")}</div>
          <div className="stat-value">{hasCash ? money(f.cash.amount) : '—'}</div>
          <div className="stat-sub">{hasCash ? t("entered {0}", [date(f.cash.asOf)]) : t("Enter your bank + cash balance")}
            {can.admin && <> · <button type="button" className="link-btn" onClick={() => setCashOpen(true)}>{hasCash ? t("Update") : t("Enter")}</button></>}</div>
        </div>
        <div className="stat"><div className="stat-label">{t("Expected net, next 6 months")}</div><div className={`stat-value ${net6 < 0 ? 'neg' : ''}`}>{money(net6)}</div><div className="stat-sub">{t("money in minus money out")}</div></div>
        <div className="stat"><div className="stat-label">{t("Lowest cash point")}</div><div className={`stat-value ${lowest && lowest.cashEnd < 0 ? 'neg' : ''}`}>{lowest ? money(lowest.cashEnd) : '—'}</div><div className="stat-sub">{lowest ? t("end of {0}", [monthLabel(lowest.month)]) : t("needs the cash balance")}</div></div>
        <div className="stat"><div className="stat-label">{t("Rent collection rate")}</div><div className="stat-value">{pct(f.basis.collectionRate)}</div><div className="stat-sub">{t("last 3 months, used for future rent")}</div></div>
      </div>

      {f.risks.length > 0 && <div className="card">
        <div className="card-title" style={{ marginBottom: 6 }}>{t("Watch out")}</div>
        {f.risks.map((r, i) => <div key={i} className="list-item small">
          <span>{r.kind === 'negative' ? t("{0}: more money going out than coming in", [monthLabel(r.month)])
            : r.kind === 'cash_below_zero' ? t("{0}: cash goes below zero", [monthLabel(r.month)])
            : r.kind === 'big_cheques' ? t("{0}: {1} big landlord cheques", [monthLabel(r.month), r.count])
            : t("Only {0} of rent is being collected", [pct(r.rate)])}</span>
          {r.amount !== undefined && <span className="num bold neg">{money(r.amount)}</span>}
        </div>)}
      </div>}

      <div className="card">
        <div className="card-head"><div className="card-title">{t("Next 6 months")}</div><div className="tiny faint">{t("Estimate · updated {0}", [date(f.generatedAt)])}</div></div>
        <div style={{ height: 260 }}>
          <ResponsiveContainer>
            <ComposedChart data={chart} margin={{ left: 0, right: 8, top: 4 }}>
              <CartesianGrid vertical={false} stroke="#eceae4" />
              <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={12} reversed={isAr} />
              <YAxis tickFormatter={v => `${Math.round(v / 1000)}k`} tickLine={false} axisLine={false} fontSize={12} width={44} orientation={isAr ? 'right' : 'left'} />
              <Tooltip formatter={v => money(v)} cursor={{ fill: '#f6f5f2' }} />
              <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
              <ReferenceLine y={0} stroke="#c0392b" strokeDasharray="3 3" />
              <Bar dataKey="in" name={t("Money in")} fill="#101e37" radius={[4, 4, 0, 0]} />
              <Bar dataKey="out" name={t("Money out")} fill="#c9a46a" radius={[4, 4, 0, 0]} />
              {hasCash && <Line dataKey="cash" name={t("Cash at month end")} stroke="#2f855a" strokeWidth={2.5} dot={{ r: 3 }} />}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        <ForecastTable months={ms} hasCash={hasCash} />
        <p className="tiny faint" style={{ marginTop: 10 }}>
          {t("How it's worked out: rent from every active tenancy × the {0} collection rate; landlord cheques as scheduled; landlord transfers, running costs and leasing commission at the average of {1}. This month shows only what is still to come.", [pct(f.basis.collectionRate), f.basis.months.map(m => monthLabel(m)).join(', ')])}
        </p>
      </div>

      <Advisor />
      {cashOpen && <CashModal current={f.cash.amount} onClose={() => setCashOpen(false)} onSaved={() => { setCashOpen(false); refetch(); }} />}
    </div>
  );
}

function ForecastTable({ months, hasCash }) {
  const [open, setOpen] = useState(null);
  const rows = [
    ['in', t("Rent (expected)"), m => m.expected.rent],
    ['in', t("Holiday homes"), m => m.expected.holiday],
    ['in', t("Leasing commission"), m => m.expected.commission],
    ['in', t("Cheques from tenants"), m => m.expected.chequesIn],
    ['in', t("Other income"), m => m.expected.otherIncome],
    ['tin', t("Money in"), m => m.expected.totalIn],
    ['out', t("Landlord cheques"), m => m.expected.landlordCheques, 'cheques'],
    ['out', t("Landlord rent by transfer"), m => m.expected.landlordTransfers],
    ['out', t("Running costs"), m => sumObj(m.expected.recurring), 'costs'],
    ['tout', t("Money out"), m => m.expected.totalOut],
    ['net', t("Net"), m => m.expected.net],
    ...(hasCash ? [['cash', t("Cash at month end"), m => m.cashEnd]] : []),
  ];
  return (
    <div className="table-wrap forecast-table" style={{ marginTop: 12 }}>
      <table className="table">
        <thead><tr><th />{months.map(m => <th key={m.month} className="num">{monthLabel(m.month)}{m.current && <span className="tiny faint"> · {t("rest of month")}</span>}</th>)}</tr></thead>
        <tbody>
          {rows.map(([kind, label, get, detail]) => (
            <Fragment key={label}>
              <tr className={`fc-${kind} ${detail ? 'clickable' : ''}`} onClick={() => detail && setOpen(open === detail ? null : detail)}>
                <td className="nowrap">{label}{detail && <span className="tiny faint"> {open === detail ? '▴' : '▾'}</span>}</td>
                {months.map(m => { const v = get(m); return <td key={m.month} className={`num nowrap ${v < 0 ? 'neg' : ''}`}>{v ? money(v) : '—'}</td>; })}
              </tr>
              {open === 'costs' && detail === 'costs' && Object.keys(months[1]?.expected.recurring || {}).map(c => (
                <tr key={c} className="fc-sub"><td className="tiny">{t(L.category[c] || c)}</td>{months.map(m => <td key={m.month} className="num tiny">{money(m.expected.recurring[c] || 0)}</td>)}</tr>
              ))}
              {open === 'cheques' && detail === 'cheques' && <tr className="fc-sub"><td colSpan={months.length + 1}>
                {months.flatMap(m => m.cheques).length === 0 ? <span className="tiny faint">{t("No landlord cheques scheduled.")}</span> :
                  months.flatMap(m => m.cheques).map((c, i) => <div key={i} className="row-between tiny" style={{ padding: '3px 0' }}>
                    <span>{date(c.date)} · {c.unit || c.to || '—'} · #{c.number}{c.late && <Badge tone="red"> {t("late")}</Badge>}</span><span className="num">{money(c.amount)}</span></div>)}
              </td></tr>}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CashModal({ current, onClose, onSaved }) {
  const [v, setV] = useState(current ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const save = async () => {
    setBusy(true); setErr(null);
    try { await api.put('/forecast/cash', { amount: v === '' ? null : Number(v) }); onSaved(); } catch (e) { setErr(e.message); setBusy(false); }
  };
  return (
    <Modal title={t("Cash today")} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>{t("Cancel")}</button><button className="btn btn-primary" disabled={busy} onClick={save}>{t("Save")}</button></>}>
      <p className="small muted">{t("Bank balance (Mashreq) plus the cash the team is holding today. The forecast projects forward from this number.")}</p>
      {err && <div className="alert alert-error">{err}</div>}
      <input className="input" type="number" inputMode="decimal" autoFocus value={v} onChange={e => setV(e.target.value)} placeholder="0" />
    </Modal>
  );
}

// ─── AI advisor ──────────────────────────────────────────────────────────────
const SUGGEST_EN = ["Which month will be tightest for cash, and why?", "Can we afford to take one more shared apartment at AED 90,000 a year?", "Where can we cut costs without hurting income?", "Should we pay the next landlord cheques on time or ask to postpone?"];
const SUGGEST_AR = ["أي شهر هيكون أصعب في الكاش وليه؟", "نقدر ناخد شقة مشاركة جديدة بإيجار 90,000 في السنة؟", "إزاي نقلل المصاريف من غير ما الدخل يتأثر؟", "ندفع شيكات الملاك الجاية في ميعادها ولا نطلب تأجيل؟"];

function Advisor() {
  const { data: status } = useApi('/advisor/status');
  const toast = useToast();
  const [msgs, setMsgs] = useState([]);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef(null);
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, [msgs, busy]);

  const ask = async text => {
    const question = (text ?? q).trim();
    if (!question || busy) return;
    const history = msgs.map(m => ({ role: m.role, content: m.content }));
    setMsgs(m => [...m, { role: 'user', content: question }]); setQ(''); setBusy(true);
    try {
      const r = await api.post('/advisor', { question, history });
      setMsgs(m => [...m, { role: 'assistant', content: r.answer }]);
    } catch (e) { setMsgs(m => [...m, { role: 'error', content: e.message }]); }
    setBusy(false);
  };

  return (
    <div className="card advisor">
      <div className="card-head">
        <div><div className="card-title">{t("AI financial advisor")}</div>
          <div className="tiny faint">{t("Ask about any decision. It answers from today's numbers: forecast, income and costs, rent, rooms and leasing.")}</div></div>
        {msgs.length > 0 && <button className="btn btn-sm" onClick={() => setMsgs([])}>{t("New conversation")}</button>}
      </div>
      {status && !status.enabled && <div className="alert alert-info">{t("The advisor is ready but not switched on: an Anthropic API key needs to be added on the server.")}</div>}
      <div className="advisor-log">
        {msgs.length === 0 && <div className="advisor-suggest">{(isAr ? SUGGEST_AR : SUGGEST_EN).map(s => <button key={s} className="chip" disabled={!status?.enabled || busy} onClick={() => ask(s)}>{s}</button>)}</div>}
        {msgs.map((m, i) => <div key={i} dir="auto" className={`advisor-msg ${m.role}`}>{m.role === 'assistant' ? <Markdown text={m.content} /> : m.content}
          {m.role === 'assistant' && <button className="link-btn tiny" onClick={() => { navigator.clipboard?.writeText(m.content); toast(t("Copied")); }}>{t("Copy")}</button>}</div>)}
        {busy && <div className="advisor-msg assistant muted">{t("Thinking through the numbers…")}</div>}
        <div ref={end} />
      </div>
      <form className="advisor-ask" onSubmit={e => { e.preventDefault(); ask(); }}>
        <textarea dir="auto" className="input" rows={2} value={q} disabled={!status?.enabled} placeholder={t("e.g. Should we hire one more leasing agent next month?")}
          onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); } }} />
        <button className="btn btn-primary" disabled={!q.trim() || busy || !status?.enabled}>{t("Ask")}</button>
      </form>
      <div className="tiny faint" style={{ marginTop: 6 }}>{t("AI advice based on estimates. Check important decisions with your accountant.")}</div>
    </div>
  );
}

// Small markdown: headings, bold, bullets, numbered lists and tables
function Markdown({ text }) {
  const lines = text.split('\n');
  const out = []; let i = 0;
  const inline = s => s.split(/(\*\*[^*]+\*\*)/g).map((p, k) => p.startsWith('**') && p.endsWith('**') ? <b key={k}>{p.slice(2, -2)}</b> : p);
  while (i < lines.length) {
    const l = lines[i];
    if (/^\s*\|/.test(l)) {
      const tb = []; while (i < lines.length && /^\s*\|/.test(lines[i])) tb.push(lines[i++]);
      const cells = r => r.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
      const body = tb.filter(r => !/^\s*\|?\s*:?-{2,}/.test(r));
      out.push(<div key={i} className="table-wrap"><table className="table table-compact"><thead><tr>{cells(body[0]).map((c, k) => <th key={k}>{inline(c)}</th>)}</tr></thead>
        <tbody>{body.slice(1).map((r, k) => <tr key={k}>{cells(r).map((c, j) => <td key={j}>{inline(c)}</td>)}</tr>)}</tbody></table></div>);
      continue;
    }
    if (/^\s*([-*•]|\d+\.)\s+/.test(l)) {
      const items = []; const ordered = /^\s*\d+\./.test(l);
      while (i < lines.length && /^\s*([-*•]|\d+\.)\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*•]|\d+\.)\s+/, ''));
      const Tag = ordered ? 'ol' : 'ul';
      out.push(<Tag key={i}>{items.map((x, k) => <li key={k}>{inline(x)}</li>)}</Tag>);
      continue;
    }
    if (/^#{1,4}\s/.test(l)) out.push(<div key={i} className="bold" style={{ marginTop: 8 }}>{inline(l.replace(/^#+\s/, ''))}</div>);
    else if (l.trim()) out.push(<p key={i}>{inline(l)}</p>);
    i++;
  }
  return <div className="md">{out}</div>;
}
