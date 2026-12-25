// frontend/src/pages/InsightsPage.jsx — Financial insights: what to do now, cash flow forecast,
// who to chase, should we take a new apartment, and room pricing.
import { useState, useEffect, useMemo } from 'react';
import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, ReferenceLine } from 'recharts';
import { t } from '../lib/i18n';
import { useScope } from '../lib/scope';
import { useApi, useSticky } from '../lib/hooks';
import { qs } from '../lib/api';
import { money as fmtMoney, pct, shortDate, monthLabel, L } from '../lib/format';
import { Spinner, ErrorBox, Stat, Tabs, Badge, Empty, Field } from '../components/ui';

// whole dirhams are enough for planning
const money = v => fmtMoney(v === null || v === undefined ? v : Math.round(v));

const TONE = { danger: 'red', warn: 'amber', info: 'blue', ok: 'green' };
const ICON = { danger: '⚠', warn: '●', info: 'ℹ', ok: '✓' };
const names = list => (list || []).join('، ');

// One sentence per decision, filled in with its numbers
const DECISION = {
  CASH_SHORT: v => t('Short by {amount} on {date} for cheque {cheque} to {party} ({unit}). {count} cheque(s) can\'t be covered.', { amount: money(v.amount), date: shortDate(v.date), cheque: v.cheque, party: v.party || '—', unit: v.unit || '—', count: v.count }),
  CASH_NEEDED: v => t('You need {amount} in the bank today to cover everything until {date}. Enter your bank balance to see exactly which cheques are at risk.', { amount: money(v.amount), date: shortDate(v.date) }),
  CASH_OK: v => t('Cash covers the next {months} months. Projected balance at the end: {amount}.', { months: v.months, amount: money(v.amount) }),
  CHEQUES_OVERDUE: v => t('{count} landlord cheque(s) are past their date and still pending ({amount}). Mark them paid or postponed.', { count: v.count, amount: money(v.amount) }),
  CHASE_HIGH: v => t('Call {count} high-risk tenant(s) now: {amount} owed. Start with {names}.', { count: v.count, amount: money(v.amount), names: names(v.names) }),
  CHASE_OTHERS: v => t('Send reminders to {count} more tenant(s): {amount} owed.', { count: v.count, amount: money(v.amount) }),
  LIKELY_LATE: v => t('{count} tenant(s) usually pay late and haven\'t paid this month yet: {names}.', { count: v.count, names: names(v.names) }),
  FILL_ROOMS: v => t('{count} empty room(s) are costing {amount} a month.', { count: v.count, amount: money(v.amount) }),
  LOWER_PRICES: v => t('{count} empty room(s) are priced above similar rooms. Lowering the price would help fill them.', { count: v.count }),
  RAISE_PRICES: v => t('{count} room(s) are below market: about {amount} more a month at renewal.', { count: v.count, amount: money(v.amount) }),
  UNIT_LOSING: v => t('{unit} lost {amount} over the last 3 months. Review the rent, the costs or the landlord deal.', { unit: v.unit, amount: money(v.amount) }),
  ENTER_CHEQUES: v => t('No landlord cheques entered for {count} flat(s) ({units}). The forecast is estimating their rent.', { count: v.count, units: names(v.units) }),
};
const RISK_REASON = {
  MONTHS_OWED: v => t('{value} months owed', { value: v }),
  DAYS_LATE: v => t('{value} days late', { value: v }),
  PAYS_LATE: v => t('usually pays {value} days late', { value: v }),
  OVER_DEPOSIT: v => t('owes more than the deposit ({value})', { value: money(v) }),
  NO_DEPOSIT: () => t('no deposit held'),
};
const UNIT_REASON = {
  LOSS: v => t('Loses {value} a month even at the expected occupancy.', { value: money(Math.abs(v)) }),
  BREAKEVEN_TOO_HIGH: v => t('Needs {value} of the rooms let just to break even.', { value: pct(v) }),
  BREAKEVEN_HIGH: v => t('Needs {value} occupancy to break even, so there is little room for empty months.', { value: pct(v) }),
  SLOW_PAYBACK: v => t('Setup costs take {value} months to earn back.', { value: v }),
  BELOW_PORTFOLIO: v => t('Earns well below your other flats (they make {value} a room a month).', { value: money(v) }),
  YEAR_ONE_LOSS: v => t('The first year ends at {value} after setup costs.', { value: money(v) }),
  HEALTHY: v => t('Makes {value} a month once full, with a safe margin.', { value: money(v) }),
};
const VERDICT = {
  GO: [t('Take it'), 'green'], RISKY: [t('Risky: negotiate first'), 'amber'], NO: [t("Don't take it"), 'red'], INCOMPLETE: [t('Enter the rent, rooms and price'), ''],
};
const ADVICE = {
  LOWER_TO_MARKET: v => t('Lower to {value} (similar rooms)', { value: money(v) }),
  LOWER_LONG_VACANT: v => t('Empty a long time: try {value}', { value: money(v) }),
  BELOW_MARKET: v => t('Pays below market: {value} at renewal', { value: money(v) }),
  LIST_BELOW_MARKET: v => t('List price below market: {value} for the next tenant', { value: money(v) }),
};
const KIND = { RENT: 'Rent', CHEQUE_OUT: 'Landlord cheque', CHEQUE_IN: 'Tenant cheque', LANDLORD_ESTIMATE: 'Landlord rent (estimated)', EXPENSE: 'Running cost', OTHER_INCOME: 'Other income' };

export default function InsightsPage() {
  const [tab, setTab] = useSticky('ins_tab', 'decisions');
  const [months, setMonths] = useSticky('ins_months', 3);
  const [opening, setOpening] = useSticky('ins_opening', '');
  const [rate, setRate] = useSticky('ins_rate', '');
  const { scoped } = useScope();
  const cashParams = { months, opening: opening === '' ? undefined : opening, rate: rate === '' ? undefined : Number(rate) / 100 };

  return (
    <div className="stack">
      <div className="toolbar" style={{ marginBottom: 0, flexWrap: 'wrap', gap: 10 }}>
        <Tabs value={tab} onChange={setTab} items={[
          ['decisions', t('What to do now')], ['cash', t('Cash flow')], ['collections', t('Collections')], ['unit', t('New apartment?')], ['pricing', t('Prices & occupancy')],
        ]} />
        <div className="grow" />
        {['decisions', 'cash'].includes(tab) && <>
          <label className="small row" style={{ gap: 6 }}>{t('Bank balance today')}
            <input className="input" style={{ width: 120 }} type="number" inputMode="decimal" placeholder={t('optional')} value={opening} onChange={e => setOpening(e.target.value)} />
          </label>
          <div className="chip-set">
            {[3, 6, 12].map(m => <button key={m} className={months === m ? 'on' : ''} onClick={() => setMonths(m)}>{t('{0} months', [m])}</button>)}
          </div>
        </>}
      </div>
      {tab === 'decisions' && <Decisions path={scoped('/reports/insights/decisions', cashParams)} go={setTab} />}
      {tab === 'cash' && <CashFlow path={scoped('/reports/insights/cashflow', cashParams)} rate={rate} setRate={setRate} />}
      {tab === 'collections' && <Collections path={scoped('/reports/insights/collections')} />}
      {tab === 'unit' && <NewUnit />}
      {tab === 'pricing' && <Pricing path={scoped('/reports/insights/pricing')} />}
    </div>
  );
}

// ─── What to do now ─────────────────────────────────────────────────────────
function Decisions({ path, go }) {
  const { data, error, refetch } = useApi(path);
  if (error) return <ErrorBox error={error} retry={refetch} />;
  if (!data) return <Spinner />;
  const h = data.headline;
  return (
    <>
      <div className="grid g4">
        {h.cashNeeded !== null
          ? <Stat accent label={t('Cash needed in the bank')} value={money(h.cashNeeded)} sub={h.lowestDate ? t('lowest point on {0}', [shortDate(h.lowestDate)]) : ''} onClick={() => go('cash')} />
          : <Stat accent label={t('Lowest projected balance')} value={money(h.lowest)} sub={h.lowestDate ? shortDate(h.lowestDate) : ''} onClick={() => go('cash')} />}
        <Stat label={t('Rent owed to us')} value={money(h.outstanding)} sub={t('{0} high-risk tenant(s)', [h.highRisk])} onClick={() => go('collections')} />
        <Stat label={t('Room occupancy')} value={pct(h.occupancy)} progress={h.occupancy} onClick={() => go('pricing')} />
        <Stat label={t('Lost to empty rooms')} value={money(h.lostPerMonth)} sub={t('a month')} onClick={() => go('pricing')} />
      </div>
      <div className="card">
        <div className="card-head"><div className="card-title">{t('Decisions for this week')}</div><span className="small faint">{t('Updated {0}', [shortDate(data.asOf)])}</span></div>
        {data.items.length === 0 && <p className="small muted">{t('Nothing needs your attention.')}</p>}
        <div className="stack" style={{ gap: 8 }}>
          {data.items.map((it, i) => (
            <button key={i} type="button" onClick={() => go(it.tab)} className="row" style={{ textAlign: 'start', gap: 10, padding: '10px 12px', border: '1px solid var(--line)', borderRadius: 10, background: '#fff', cursor: 'pointer', font: 'inherit', width: '100%' }}>
              <Badge tone={TONE[it.level]}>{ICON[it.level]}</Badge>
              <span className="grow">{DECISION[it.code] ? DECISION[it.code](it.values) : it.code}</span>
              <span className="small faint">›</span>
            </button>
          ))}
        </div>
      </div>
      <p className="small muted">{t('Forecasts use your last three finished months: how much rent actually came in, running costs and other income. They are estimates to plan with, not promises.')}</p>
    </>
  );
}

// ─── Cash flow ──────────────────────────────────────────────────────────────
function CashFlow({ path, rate, setRate }) {
  const { data, error, refetch } = useApi(path);
  const [showAll, setShowAll] = useState(false);
  if (error) return <ErrorBox error={error} retry={refetch} />;
  if (!data) return <Spinner />;
  // one point per day: the balance at the end of that day
  const perDay = {};
  for (const e of data.events) perDay[String(e.date).slice(0, 10)] = e.balance;
  const chart = Object.entries(perDay).map(([d, balance]) => ({ day: shortDate(d), balance }));
  const flagged = data.opening === null ? data.needs : data.shortfalls;
  const events = showAll ? data.events : data.events.filter(e => Math.abs(e.amount) >= 1000 || e.kind === 'CHEQUE_OUT');
  return (
    <>
      <div className="grid g4">
        {data.opening === null
          ? <Stat accent label={t('Cash needed in the bank')} value={money(data.cashNeeded)} sub={t('to cover everything until {0}', [shortDate(data.lowestDate)])} />
          : <Stat accent label={t('Lowest balance')} value={money(data.lowest)} sub={shortDate(data.lowestDate)} />}
        <Stat label={t('Expected in')} value={money(data.months.reduce((s, m) => s + m.inflow, 0))} />
        <Stat label={t('Expected out')} value={money(data.months.reduce((s, m) => s + m.outflow, 0))} />
        <Stat label={t('Rent collection rate used')} value={pct(data.collectionRate)} sub={data.rateOverridden ? t('your figure (measured {0})', [pct(data.measuredRate)]) : data.collectionMeasured ? t('measured over the last 3 months') : t('default, not enough history')} />
      </div>

      {flagged.length > 0 && (
        <div className="card">
          <div className="card-title" style={{ marginBottom: 10 }}>{data.opening === null ? t('Cash each landlord cheque needs in the bank today') : t('Cheques your balance cannot cover')}</div>
          <div className="table-wrap"><table className="table">
            <thead><tr><th>{t('Date')}</th><th>{t('Cheque')}</th><th>{t('To')}</th><th>{t('Apartment')}</th><th className="num">{t('Amount')}</th><th className="num">{data.opening === null ? t('Needed by then') : t('Short by')}</th></tr></thead>
            <tbody>{flagged.map((s, i) => (
              <tr key={i}><td>{shortDate(s.date)}{s.overdue && <> <Badge tone="red">{t('overdue')}</Badge></>}</td><td>{s.number}</td><td>{s.party || '—'}</td><td>{s.unit || '—'}</td><td className="num">{money(s.amount)}</td><td className="num bold" style={{ color: 'var(--red)' }}>{money(s.short)}</td></tr>
            ))}</tbody>
          </table></div>
        </div>
      )}

      <div className="card">
        <div className="card-title" style={{ marginBottom: 10 }}>{data.opening === null ? t('Net cash from today') : t('Projected bank balance')}</div>
        <div style={{ width: '100%', height: 240 }}>
          <ResponsiveContainer>
            <AreaChart data={chart} margin={{ left: 8, right: 8, top: 4 }}>
              <CartesianGrid vertical={false} stroke="#eceae4" />
              <XAxis dataKey="day" tick={{ fontSize: 11 }} interval="preserveStartEnd" minTickGap={30} />
              <YAxis tick={{ fontSize: 11 }} width={48} tickFormatter={v => `${Math.round(v / 1000)}k`} />
              <Tooltip formatter={v => money(v)} />
              <ReferenceLine y={0} stroke="#c0392b" strokeDasharray="4 4" />
              <Area type="stepAfter" dataKey="balance" name={t('Balance')} stroke="#1d2b4a" fill="#d9c7a3" fillOpacity={0.35} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div className="card card-flush">
        <div className="card-head"><div className="card-title">{t('By month')}</div></div>
        <div className="table-wrap"><table className="table">
          <thead><tr><th>{t('Month')}</th><th className="num">{t('Rent expected')}</th><th className="num">{t('Tenant cheques')}</th><th className="num">{t('Other income')}</th><th className="num">{t('Landlord cheques')}</th><th className="num">{t('Running costs')}</th><th className="num">{t('Net')}</th></tr></thead>
          <tbody>{data.months.map(m => (
            <tr key={m.month}>
              <td className="bold">{monthLabel(m.month)}</td>
              <td className="num">{money(m.rent)}<div className="tiny faint">{t('of {0} due', [money(m.rentContracted)])}</div></td>
              <td className="num">{money(m.chequesIn)}</td><td className="num">{money(m.otherIncome)}</td>
              <td className="num">{money(m.landlord + m.landlordEstimated)}{m.landlordEstimated > 0 && <div className="tiny faint">{t('{0} estimated', [money(m.landlordEstimated)])}</div>}</td>
              <td className="num">{money(m.running)}</td>
              <td className="num bold" style={{ color: m.net < 0 ? 'var(--red)' : 'var(--green)' }}>{money(m.net)}</td>
            </tr>
          ))}</tbody>
        </table></div>
      </div>

      <div className="card card-flush">
        <div className="card-head">
          <div className="card-title">{t('Every expected movement')}</div>
          <button className="btn btn-sm" onClick={() => setShowAll(s => !s)}>{showAll ? t('Only big items') : t('Show all')}</button>
        </div>
        <div className="table-wrap"><table className="table">
          <thead><tr><th>{t('Date')}</th><th>{t('Type')}</th><th>{t('Details')}</th><th className="num">{t('Amount')}</th><th className="num">{t('Balance')}</th></tr></thead>
          <tbody>{events.map((e, i) => (
            <tr key={i}>
              <td>{shortDate(e.date)}</td>
              <td>{t(KIND[e.kind])}{e.overdue && <> <Badge tone="red">{t('overdue')}</Badge></>}{e.estimated && <> <Badge>{t('estimate')}</Badge></>}</td>
              <td>{e.category ? L.category[e.category] : e.label}{e.unit && e.kind !== 'LANDLORD_ESTIMATE' && <div className="tiny faint">{e.unit}</div>}</td>
              <td className="num" style={{ color: e.amount < 0 ? 'var(--red)' : 'var(--green)' }}>{money(e.amount)}</td>
              <td className="num bold" style={{ color: e.balance < 0 ? 'var(--red)' : undefined }}>{money(e.balance)}</td>
            </tr>
          ))}</tbody>
        </table></div>
      </div>

      <div className="card">
        <div className="card-title" style={{ marginBottom: 6 }}>{t('How this is worked out')}</div>
        <ul className="small muted" style={{ margin: 0, paddingInlineStart: 18, lineHeight: 1.7 }}>
          <li>{t('Rent: every monthly tenancy on its due day, times the share of rent that actually came in over the last 3 months. Arrears from earlier months are not counted as coming in.')}</li>
          <li>{t('Landlord and tenant cheques: from the cheque register, on their date (or the postponed date).')}</li>
          <li>{t('Running costs and other income: the monthly average of the last 3 months. This month only counts what has not been spent yet.')}</li>
          {data.estimatedLandlordUnits.length > 0 && <li>{t('No future cheques entered for {0}, so a twelfth of the yearly rent is counted each month.', [names(data.estimatedLandlordUnits)])}</li>}
        </ul>
        <div className="row" style={{ gap: 8, marginTop: 10 }}>
          <label className="small">{t('Use my own collection rate (%)')}</label>
          <input className="input" type="number" min="0" max="100" style={{ width: 90 }} placeholder={pct(data.measuredRate)} value={rate} onChange={e => setRate(e.target.value)} />
          {rate !== '' && <button className="btn btn-sm btn-ghost" onClick={() => setRate('')}>{t('Use measured')}</button>}
        </div>
      </div>
    </>
  );
}

// ─── Collections ────────────────────────────────────────────────────────────
const waLink = r => {
  const msg = t('Hello {name}, a friendly reminder from Sakanly: {amount} rent is outstanding for {unit}. Please let us know when you can pay. Thank you.', { name: r.tenant, amount: money(r.outstanding), unit: `${r.unit}${r.space ? ` ${r.space}` : ''}` });
  return `https://wa.me/${(r.phone || '').replace(/\D/g, '')}?text=${encodeURIComponent(msg)}`;
};
const RISK_TONE = { HIGH: 'red', MEDIUM: 'amber', LOW: '' };
const ACTION = { CALL_NOW: 'Call now', REMIND: 'Send a reminder', WATCH: 'Watch' };

function Collections({ path }) {
  const { data, error, refetch } = useApi(path);
  if (error) return <ErrorBox error={error} retry={refetch} />;
  if (!data) return <Spinner />;
  const tt = data.totals;
  return (
    <>
      <div className="grid g4">
        <Stat accent label={t('Rent owed to us')} value={money(tt.outstanding)} sub={t('{0} tenant(s)', [tt.tenants])} />
        <Stat label={t('High risk')} value={money(tt.highAmount)} sub={t('{0} tenant(s) to call now', [tt.high])} />
        <Stat label={t('Not covered by deposits')} value={money(tt.notCovered)} sub={t('what we lose if they leave')} />
        <Stat label={t('Likely late this month')} value={data.likelyLate.length} sub={t('pay late but nothing owed yet')} />
      </div>
      {data.rows.length === 0 ? <Empty icon="✓" title={t('Nobody owes rent')} /> : (
        <div className="card card-flush">
          <div className="card-head"><div className="card-title">{t('Who to chase, riskiest first')}</div></div>
          <div className="table-wrap"><table className="table">
            <thead><tr><th>{t('Risk')}</th><th>{t('Tenant')}</th><th className="num">{t('Owed')}</th><th className="num">{t('Days late')}</th><th className="num">{t('Deposit')}</th><th>{t('Why')}</th><th /></tr></thead>
            <tbody>{data.rows.map(r => (
              <tr key={r.leaseId}>
                <td><Badge tone={RISK_TONE[r.level]}>{r.score}</Badge><div className="tiny faint">{t(ACTION[r.action])}</div></td>
                <td className="bold">{r.tenant}<div className="tiny faint">{r.building} {r.unit}{r.space ? ` · ${r.space}` : ''}{r.leaseStatus === 'NOTICE' ? ` · ${t('on notice')}` : ''}</div></td>
                <td className="num bold">{money(r.outstanding)}<div className="tiny faint">{t('{0} month(s)', [r.monthsOwed])}</div></td>
                <td className="num">{r.daysLate}</td>
                <td className="num">{money(r.depositPaid)}</td>
                <td className="small">{r.reasons.map(x => RISK_REASON[x.code]?.(x.value)).filter(Boolean).join(' · ')}</td>
                <td>{r.phone && <a className="btn btn-sm" href={waLink(r)} target="_blank" rel="noreferrer">WhatsApp</a>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        </div>
      )}
      {data.likelyLate.length > 0 && (
        <div className="card">
          <div className="card-title" style={{ marginBottom: 8 }}>{t('Usually late: remind them before the due date')}</div>
          {data.likelyLate.map(r => <div key={r.leaseId} className="row-between small" style={{ padding: '4px 0' }}><span>{r.tenant} · {r.unit}{r.space ? ` ${r.space}` : ''}</span><span className="faint">{t('usually pays {value} days late', { value: r.avgLate })}</span></div>)}
        </div>
      )}
      <p className="small muted">{t('Risk score (0–100) weighs how much is owed against the monthly rent, how old the oldest unpaid month is, how late they usually pay, and whether the deposit covers it. Looks back 6 months.')}</p>
    </>
  );
}

// ─── New apartment check ────────────────────────────────────────────────────
const FIELDS = [
  ['annualRent', 'Yearly rent to the landlord'], ['cheques', 'Number of cheques'], ['rooms', 'Rooms / partitions'], ['rate', 'Average rent per room (monthly)'],
  ['occupancy', 'Expected occupancy (%)'], ['monthlyCosts', 'Running costs a month (DEWA, internet, cleaning)'], ['setupCost', 'Setup: furniture and partitions'],
  ['fees', 'Fees: agency, Ejari, DEWA connection'], ['securityDeposit', 'Security deposit to landlord (refundable)'], ['fillMonths', 'Months to fill it'],
];

function NewUnit() {
  const bench = useApi('/reports/insights/benchmarks');
  const [form, setForm] = useSticky('ins_unit', { annualRent: '', cheques: 4, rooms: '', rate: '', occupancy: '', monthlyCosts: '', setupCost: '', fees: '', securityDeposit: '', fillMonths: 1 });
  const [query, setQuery] = useState('');
  useEffect(() => {
    const id = setTimeout(() => {
      const p = { ...form };
      if (p.occupancy !== '') p.occupancy = Number(p.occupancy) / 100;
      Object.keys(p).forEach(k => p[k] === '' && delete p[k]);
      setQuery(qs(p));
    }, 350);
    return () => clearTimeout(id);
  }, [form]);
  const res = useApi(`/reports/insights/new-unit${query}`);
  const b = bench.data;
  const placeholder = useMemo(() => (b ? {
    cheques: 4, rooms: Math.round(b.roomsPerUnit), rate: Math.round(b.avgLeaseRent || b.avgListRate), occupancy: Math.round(b.occupancy * 100),
    monthlyCosts: Math.round(b.monthlyCosts), annualRent: Math.round(b.avgLandlordRent), fillMonths: 1,
  } : {}), [b]);
  const r = res.data;
  const [label, tone] = r ? VERDICT[r.verdict] : ['', ''];
  return (
    <div className="grid g2" style={{ alignItems: 'start' }}>
      <div className="card">
        <div className="card-title" style={{ marginBottom: 10 }}>{t('The apartment')}</div>
        {FIELDS.map(([k, lbl]) => (
          <Field key={k} label={t(lbl)}>
            <input className="input" type="number" inputMode="decimal" value={form[k]} placeholder={placeholder[k] !== undefined ? String(placeholder[k]) : ''} onChange={e => setForm({ ...form, [k]: e.target.value })} />
          </Field>
        ))}
        {b && <p className="small muted">{t('Grey numbers are your portfolio averages (last 3 months): {0} rooms a flat, {1} average rent, {2} occupancy, {3} running costs a flat. Empty fields use them.', [b.roomsPerUnit, money(b.avgLeaseRent || b.avgListRate), pct(b.occupancy), money(b.monthlyCosts)])}</p>}
        <button className="btn btn-sm btn-ghost" onClick={() => setForm({ annualRent: '', cheques: 4, rooms: '', rate: '', occupancy: '', monthlyCosts: '', setupCost: '', fees: '', securityDeposit: '', fillMonths: 1 })}>{t('Clear')}</button>
      </div>
      <div className="stack">
        {res.error && <ErrorBox error={res.error} />}
        {!r ? <Spinner /> : <>
          <div className="card" style={{ textAlign: 'center' }}>
            <div className="small faint">{t('Verdict')}</div>
            <div style={{ fontSize: 26, fontWeight: 700, margin: '6px 0' }}><Badge tone={tone}><span style={{ fontSize: 18, padding: '2px 6px' }}>{label}</span></Badge></div>
            <ul className="small" style={{ textAlign: 'start', margin: '8px 0 0', paddingInlineStart: 18, lineHeight: 1.7 }}>
              {r.reasons.map((x, i) => <li key={i}>{UNIT_REASON[x.code]?.(x.value)}</li>)}
            </ul>
          </div>
          {r.verdict !== 'INCOMPLETE' && <>
            <div className="grid g2">
              <Stat accent label={t('Profit a month once full')} value={money(r.monthly.net)} sub={t('{0} a room', [money(r.monthly.netPerRoom)])} />
              <Stat label={t('First-year profit')} value={money(r.year.profit)} sub={t('after setup and fees')} />
              <Stat label={t('Break-even occupancy')} value={r.breakEvenOccupancy === null ? '—' : pct(r.breakEvenOccupancy)} sub={r.breakEvenRate ? t('or {0} a room at your occupancy', [money(r.breakEvenRate)]) : ''} />
              <Stat label={t('Cash needed upfront')} value={money(r.cashUpfront)} sub={r.paybackMonths ? t('setup paid back in {0} months', [r.paybackMonths]) : t('never pays back')} />
            </div>
            <div className="card">
              <div className="card-title" style={{ marginBottom: 8 }}>{t('Each month')}</div>
              {[[t('All rooms let'), r.monthly.gross], [t('Expected rent in'), r.monthly.income], [t('Landlord rent'), -r.monthly.landlord], [t('Running costs'), -r.monthly.costs]].map(([k, v]) => (
                <div key={k} className="row-between small" style={{ padding: '3px 0' }}><span>{k}</span><span className="num">{money(v)}</span></div>
              ))}
              <div className="row-between" style={{ borderTop: '1px solid var(--line)', paddingTop: 6, marginTop: 4 }}><b>{t('Profit')}</b><b className="num" style={{ color: r.monthly.net < 0 ? 'var(--red)' : 'var(--green)' }}>{money(r.monthly.net)}</b></div>
            </div>
            <div className="card">
              <div className="card-title" style={{ marginBottom: 8 }}>{t('If things go worse')}</div>
              {[[t('As expected'), r.scenarios.expected], [t('10% fewer rooms let'), r.scenarios.occupancyDown10], [t('Rents 10% lower'), r.scenarios.rateDown10], [t('Both'), r.scenarios.both]].map(([k, v]) => (
                <div key={k} className="row-between small" style={{ padding: '3px 0' }}><span>{k}</span><span className="num bold" style={{ color: v < 0 ? 'var(--red)' : 'var(--green)' }}>{money(v)} {t('a month')}</span></div>
              ))}
            </div>
          </>}
        </>}
      </div>
    </div>
  );
}

// ─── Prices & occupancy ─────────────────────────────────────────────────────
function Pricing({ path }) {
  const { data, error, refetch } = useApi(path);
  const [onlyAdvice, setOnlyAdvice] = useSticky('ins_only_advice', true);
  if (error) return <ErrorBox error={error} retry={refetch} />;
  if (!data) return <Spinner />;
  const tt = data.totals;
  const rooms = onlyAdvice ? data.rooms.filter(r => r.advice || ['AVAILABLE', 'NOT_READY'].includes(r.status)) : data.rooms;
  return (
    <>
      <div className="grid g4">
        <Stat accent label={t('Room occupancy')} value={pct(tt.occupancy)} progress={tt.occupancy} sub={t('{0} of {1} rooms empty', [tt.vacant, tt.rooms])} />
        <Stat label={t('Lost to empty rooms')} value={money(tt.lostPerMonth)} sub={t('a month')} />
        <Stat label={t('Flats losing money now')} value={tt.losingUnits} sub={t('current tenants vs landlord rent and costs')} />
        <Stat label={t('Price suggestions')} value={tt.advice} />
      </div>
      <div className="card card-flush">
        <div className="card-head"><div className="card-title">{t('Each apartment, worst margin first')}</div></div>
        <div className="table-wrap"><table className="table">
          <thead><tr><th>{t('Apartment')}</th><th className="num">{t('Occupancy')}</th><th className="num">{t('Rent now')}</th><th className="num">{t('If full')}</th><th className="num">{t('Landlord / month')}</th><th className="num">{t('Running costs')}</th><th className="num">{t('Margin now')}</th><th className="num">{t('Break-even')}</th></tr></thead>
          <tbody>{data.units.map(u => (
            <tr key={u.unitId}>
              <td className="bold">{u.building} {u.unit}<div className="tiny faint">{t('{0} of {1} rooms let', [u.occupied, u.rooms])}</div></td>
              <td className="num">{pct(u.occupancy)}</td><td className="num">{money(u.actual)}</td><td className="num">{money(u.potential)}</td>
              <td className="num">{money(u.landlordMonthly)}</td><td className="num">{money(u.runningMonthly)}</td>
              <td className="num bold" style={{ color: u.marginNow < 0 ? 'var(--red)' : 'var(--green)' }}>{money(u.marginNow)}</td>
              <td className="num">{u.breakEvenOccupancy === null ? '—' : pct(u.breakEvenOccupancy)}</td>
            </tr>
          ))}</tbody>
        </table></div>
      </div>
      <div className="card card-flush">
        <div className="card-head">
          <div className="card-title">{t('Rooms')}</div>
          <label className="small row" style={{ gap: 6 }}><input type="checkbox" checked={onlyAdvice} onChange={e => setOnlyAdvice(e.target.checked)} />{t('Only empty rooms and suggestions')}</label>
        </div>
        <div className="table-wrap"><table className="table">
          <thead><tr><th>{t('Room')}</th><th>{t('Status')}</th><th className="num">{t('List price')}</th><th className="num">{t('Tenant pays')}</th><th className="num">{t('Similar rooms')}</th><th className="num">{t('Days empty')}</th><th>{t('Suggestion')}</th></tr></thead>
          <tbody>{rooms.map(r => (
            <tr key={r.spaceId}>
              <td className="bold">{r.building} {r.unit} · {r.code}</td>
              <td><Badge value={r.status} map={L.spaceStatus} /></td>
              <td className="num">{money(r.monthlyRate)}</td><td className="num">{r.leaseRent ? money(r.leaseRent) : '—'}</td>
              <td className="num">{r.peerRate ? money(r.peerRate) : '—'}</td>
              <td className="num">{r.vacantDays || '—'}</td>
              <td className="small">{r.advice ? ADVICE[r.advice.code](r.advice.suggested) : ''}</td>
            </tr>
          ))}</tbody>
        </table></div>
      </div>
    </>
  );
}
