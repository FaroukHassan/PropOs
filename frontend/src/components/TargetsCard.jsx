// frontend/src/components/TargetsCard.jsx — the leasing team's monthly targets on the dashboard.
// Progress = agency fee of deals each agent signed that month. Super admins edit the targets here.
import { useState, Fragment } from 'react';
import { Link } from 'react-router-dom';
import { t, isAr } from '../lib/i18n';
import { api } from '../lib/api';
import { useApi } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { money, pct, monthKey, monthLabel, shortDate } from '../lib/format';
import { Modal, Badge, useToast } from './ui';

const tone = p => (p === null ? 'pending' : p >= 1 ? 'green' : p >= 0.5 ? 'amber' : 'red');

// Share of the month gone by, so the team can see if they're ahead or behind
function monthElapsed(month) {
  const now = new Date(), key = monthKey(now);
  if (month < key) return 1;
  if (month > key) return 0;
  const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  return now.getDate() / days;
}

export default function TargetsCard({ month }) {
  const { can } = useAuth();
  const toast = useToast();
  const { data: d, error, refetch } = useApi(`/targets?month=${month}`);
  const [editing, setEditing] = useState(false);
  if (error) return <div className="card"><div className="card-title">{t("Leasing targets")}</div><p className="small muted">{error}</p></div>;
  if (!d) return null;
  const elapsed = monthElapsed(month);
  const team = d.team;

  return (
    <div className="card">
      <div className="card-head">
        <div className="card-title">{t("Leasing targets · {0}", [monthLabel(month)])}</div>
        <div className="row">
          <Link to="/leasing" className="btn btn-sm">{t("Deals")}</Link>
          {can.admin && <button className="btn btn-sm" onClick={() => setEditing(true)}>{d.targets.length ? t("Edit targets") : t("Set targets")}</button>}
        </div>
      </div>

      {d.targets.length === 0 ? <p className="muted small">{t("No targets set for this month.")}</p> : <>
        <div className="target-team">
          <div>
            <div className="small muted">{t("Team")}</div>
            <div className="target-big">{money(team.achieved)} <span className="muted small">{t("of {0}", [money(team.target)])}</span></div>
          </div>
          <div className="right">
            <Badge tone={tone(team.progress)}>{pct(team.progress)}</Badge>
            <div className="tiny faint" style={{ marginTop: 4 }}>{t("{0} deals signed · {1} left to reach target", [team.signed, money(Math.max(0, team.target - team.achieved))])}</div>
          </div>
        </div>
        <TargetBar progress={team.progress} elapsed={elapsed} big />

        <div className="target-rows">
          {d.targets.map(r => (
            <div key={r.id} className="target-row">
              <div className="row-between">
                <div className="grow">
                  <div className="bold">{r.agent}</div>
                  <div className="tiny faint">{r.line || '—'}{r.deals ? ` · ${t("{0} of {1} deals", [r.signed, r.deals])}` : ` · ${t("{0} deals", [r.signed])}`}</div>
                  {r.open && r.open.LEAD + r.open.VIEWING + r.open.RESERVED > 0 && <div className="tiny" style={{ marginTop: 2 }}>{t("Pipeline: {0} leads · {1} viewings · {2} reserved", [r.open.LEAD, r.open.VIEWING, r.open.RESERVED])}{r.open.fees ? ` · ${money(r.open.fees)}` : ''}</div>}
                </div>
                <div className="right">
                  <div className="num bold">{money(r.achieved)} {r.amount > 0 && <span className="tiny faint">/ {money(r.amount)}</span>}</div>
                  {r.amount > 0 ? <Badge tone={tone(r.progress)}>{pct(r.progress)}</Badge> : <span className="tiny faint">{t("No personal target")}</span>}
                </div>
              </div>
              {r.amount > 0 && <TargetBar progress={r.progress} elapsed={elapsed} />}
              {r.notes && <div className="tiny faint" style={{ marginTop: 4 }}>{r.notes}</div>}
            </div>
          ))}
        </div>
        {(d.otherPipeline || []).length > 0 && <div className="target-other">
          <div className="small muted" style={{ marginBottom: 4 }}>{t("Outside the target")}</div>
          {d.otherPipeline.map(a => (
            <div key={a.agent || 'none'} className="list-item">
              <div className="grow">
                <div className="bold">{a.agent || t("No agent")}</div>
                <div className="tiny faint">{t("{0} leads · {1} viewings · {2} reserved", [a.LEAD, a.VIEWING, a.RESERVED])}{a.fees ? ` · ${money(a.fees)}` : ''}</div>
              </div>
              <div className="right">
                <div className="num bold">{money(a.achieved)}</div>
                <div className="tiny faint">{t("{0} deals", [a.signed])}{a.achieved > a.collected ? ` · ${t("{0} to collect", [money(a.achieved - a.collected)])}` : ''}</div>
              </div>
            </div>
          ))}
        </div>}
        {elapsed > 0 && elapsed < 1 && <div className="tiny faint" style={{ marginTop: 8 }}>{t("The line on each bar marks where the team should be today ({0} of the month gone).", [pct(elapsed)])}</div>}
        {d.unassigned.deals > 0 && <div className="alert alert-info" style={{ marginTop: 10, marginBottom: 0 }}>
          {t("{0} signed deals this month ({1}) have no agent. Add the agent's name on each deal so it counts.", [d.unassigned.deals, money(d.unassigned.fees)])}
        </div>}
      </>}

      {editing && <EditTargets month={month} rows={d.targets} onClose={() => setEditing(false)}
        onSaved={() => { setEditing(false); refetch(); toast(t("Targets saved")); }} />}
    </div>
  );
}

export function TargetBar({ progress, elapsed, big }) {
  const w = Math.max(0, Math.min(100, (progress || 0) * 100));
  return (
    <div className={`bar target-bar ${big ? 'big' : ''}`}>
      <div style={{ width: `${w}%` }} className={progress >= 1 ? 'done' : ''} />
      {elapsed > 0 && elapsed < 1 && <span className="pace" style={{ [isAr ? 'right' : 'left']: `${elapsed * 100}%` }} />}
    </div>
  );
}

const blank = { agent: '', line: '', amount: '', deals: '', notes: '' };

function EditTargets({ month, rows, onClose, onSaved }) {
  const [list, setList] = useState(() => rows.length ? rows.map(r => ({ agent: r.agent, line: r.line || '', amount: r.amount, deals: r.deals ?? '', notes: r.notes || '' })) : [{ ...blank }]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const set = (i, k, v) => setList(l => l.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const total = list.reduce((a, r) => a + (Number(r.amount) || 0), 0);

  const copyLast = async () => {
    const prev = await api.get(`/targets?month=${shiftKey(month, -1)}`).catch(() => null);
    if (prev?.targets?.length) setList(prev.targets.map(r => ({ agent: r.agent, line: r.line || '', amount: r.amount, deals: r.deals ?? '', notes: '' })));
    else setErr(t("No targets last month to copy."));
  };
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      await api.put('/targets', { month, targets: list.filter(r => r.agent.trim()).map(r => ({ ...r, amount: Number(r.amount) || 0, deals: r.deals === '' ? null : Number(r.deals) })) });
      onSaved();
    } catch (e) { setErr(e.message); setBusy(false); }
  };

  return (
    <Modal wide title={t("Targets · {0}", [monthLabel(month)])} onClose={onClose}
      footer={<>
        <button type="button" className="btn" style={{ marginInlineEnd: 'auto' }} onClick={copyLast}>{t("Copy last month")}</button>
        <button type="button" className="btn" onClick={onClose}>{t("Cancel")}</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={save}>{busy ? t("Saving…") : t("Save")}</button>
      </>}>
      <p className="small muted">{t("Write each agent's name the way it's written on their deals. Progress is the agency fee of deals they sign this month.")}</p>
      {err && <div className="alert alert-error">{err}</div>}
      <div className="target-edit">
        <div className="target-edit-row head tiny faint">
          <span>{t("Agent")}</span><span>{t("Line")}</span><span>{t("Target (AED)")}</span><span>{t("Deals (optional)")}</span><span>{t("Note")}</span><span />
        </div>
        {list.map((r, i) => (
          <div key={i} className="target-edit-row">
            <input className="input" value={r.agent} onChange={e => set(i, 'agent', e.target.value)} placeholder={t("Agent name")} />
            <input className="input" value={r.line} onChange={e => set(i, 'line', e.target.value)} placeholder={t("Short term + Holiday homes")} />
            <input className="input" type="number" min="0" value={r.amount} onChange={e => set(i, 'amount', e.target.value)} />
            <input className="input" type="number" min="0" value={r.deals} onChange={e => set(i, 'deals', e.target.value)} />
            <input className="input" value={r.notes} onChange={e => set(i, 'notes', e.target.value)} />
            <button type="button" className="btn btn-ghost btn-icon" aria-label={t("Remove")} onClick={() => setList(l => l.filter((_, j) => j !== i))}>✕</button>
          </div>
        ))}
      </div>
      <div className="row-between" style={{ marginTop: 10 }}>
        <button type="button" className="btn btn-sm" onClick={() => setList(l => [...l, { ...blank }])}>+ {t("Agent")}</button>
        <div className="small">{t("Team total")}: <b>{money(total)}</b></div>
      </div>
    </Modal>
  );
}

function shiftKey(key, n) {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

// ─── Leasing page › Agents: each agent's target in detail ───────────────────
export function AgentTargets({ month, fallback }) {
  const { can } = useAuth();
  const toast = useToast();
  const { data: d, error, refetch } = useApi(`/targets?month=${month}`);
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState(null);
  if (error) return <div className="alert alert-error">{error}</div>;
  if (!d) return null;
  const elapsed = monthElapsed(month);
  const team = d.team;
  const head = (
    <div className="card-head">
      <div className="card-title">{t("Targets by agent · {0}", [monthLabel(month)])}</div>
      {can.admin && <button className="btn btn-sm" onClick={() => setEditing(true)}>{d.targets.length ? t("Edit targets") : t("Set targets")}</button>}
    </div>
  );

  return (
    <div className="stack">
      {d.targets.length === 0 ? <div className="card">{head}<p className="muted small">{t("No targets set for this month.")}</p></div> : <>
        <div className="grid g4">
          <div className="stat accent">
            <div className="stat-label">{t("Team target")}</div>
            <div className="stat-value">{pct(team.progress)}</div>
            <div className="stat-sub">{t("{0} of {1}", [money(team.achieved), money(team.target)])}</div>
            <TargetBar progress={team.progress} elapsed={elapsed} />
          </div>
          <div className="stat"><div className="stat-label">{t("Left to reach target")}</div><div className="stat-value">{money(Math.max(0, team.target - team.achieved))}</div>
            <div className="stat-sub">{elapsed > 0 && elapsed < 1 ? t("{0} of the month gone", [pct(elapsed)]) : ''}</div></div>
          <div className="stat"><div className="stat-label">{t("Deals signed")}</div><div className="stat-value">{team.signed}</div>
            <div className="stat-sub">{t("{0} fees collected", [money(d.targets.reduce((a, r) => a + r.collected, 0))])}</div></div>
          <div className="stat"><div className="stat-label">{t("In the pipeline")}</div>
            <div className="stat-value">{d.targets.reduce((a, r) => a + r.open.LEAD + r.open.VIEWING + r.open.RESERVED, 0)}</div>
            <div className="stat-sub">{t("{0} in fees if they sign", [money(d.targets.reduce((a, r) => a + r.open.fees, 0))])}</div></div>
        </div>

        <div className="card card-flush">
          {head}
          <div className="table-wrap">
            <table className="table">
              <thead><tr>
                <th>{t("Agent")}</th><th style={{ minWidth: 180 }}>{t("Progress")}</th><th className="num">{t("Target")}</th><th className="num">{t("Achieved")}</th>
                <th className="num">{t("Left")}</th><th className="num">{t("Deals signed")}</th><th className="num">{t("Collected")}</th><th className="num">{t("Agent commission")}</th><th>{t("Pipeline")}</th>
              </tr></thead>
              <tbody>
                {d.targets.map(r => <Fragment key={r.id}>
                  <tr className="clickable" onClick={() => setOpen(open === r.id ? null : r.id)}>
                    <td><div className="bold">{r.agent}</div><div className="tiny faint">{r.line || '—'}{r.notes ? ` · ${r.notes}` : ''}</div></td>
                    <td>{r.amount > 0 ? <><div className="row-between small"><Badge tone={tone(r.progress)}>{pct(r.progress)}</Badge></div><TargetBar progress={r.progress} elapsed={elapsed} /></> : <span className="tiny faint">{t("Counts toward the team target")}</span>}</td>
                    <td className="num nowrap">{r.amount > 0 ? money(r.amount) : t("No personal target")}</td>
                    <td className="num bold nowrap">{money(r.achieved)}</td>
                    <td className="num nowrap">{r.amount > 0 ? money(Math.max(0, r.amount - r.achieved)) : '—'}</td>
                    <td className="num">{r.deals ? t("{0} of {1}", [r.signed, r.deals]) : r.signed}<div className="tiny faint">{t("{0} short · {1} yearly", [r.shortTerm, r.yearly])}</div></td>
                    <td className="num">{money(r.collected)}{r.outstanding > 0 && <div className="tiny faint">{t("{0} to collect", [money(r.outstanding)])}</div>}</td>
                    <td className="num">{money(r.commission)}</td>
                    <td className="small nowrap">{t("{0} leads · {1} viewings · {2} reserved", [r.open.LEAD, r.open.VIEWING, r.open.RESERVED])}</td>
                  </tr>
                  {open === r.id && <tr key={`${r.id}-deals`}><td colSpan={9} style={{ background: 'var(--bg-2, #faf9f6)' }}>
                    {r.dealList.length === 0 ? <span className="small muted">{t("No signed deals for {0} this month.", [r.agent])}</span> :
                      r.dealList.map(x => (
                        <div key={x.id} className="list-item">
                          <div className="grow"><b>#{x.number}</b> {x.clientName}<div className="tiny faint">{x.where || '—'} · {x.contractType === 'YEARLY' ? t('Yearly') : t('Short term')}</div></div>
                          <div className="small">{shortDate(x.signedAt)}</div><div className="num bold">{money(x.fee)}</div>
                        </div>
                      ))}
                  </td></tr>}
                </Fragment>)}
              </tbody>
            </table>
          </div>
          <div className="tiny faint" style={{ padding: '8px 16px 14px' }}>{t("Click an agent to see the deals they signed this month. Achieved = agency fee of deals signed this month.")}</div>
        </div>
        {d.unassigned.deals > 0 && <div className="alert alert-info">
          {t("{0} signed deals this month ({1}) have no agent. Add the agent's name on each deal so it counts.", [d.unassigned.deals, money(d.unassigned.fees)])}
        </div>}
      </>}
      {fallback}
      {editing && <EditTargets month={month} rows={d.targets} onClose={() => setEditing(false)}
        onSaved={() => { setEditing(false); refetch(); toast(t("Targets saved")); }} />}
    </div>
  );
}
