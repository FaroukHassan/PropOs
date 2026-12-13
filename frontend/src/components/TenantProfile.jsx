// frontend/src/components/TenantProfile.jsx — everything we hold on one tenant, in a side drawer:
// contact details, every tenancy, every payment, documents and contracts. Opens from the Tenants
// page and from Rent collection (click the tenant's name).
import { useEffect, useState } from 'react';
import { t, isAr } from '../lib/i18n';
import { api } from '../lib/api';
import { useApi } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { money, date, monthLabel, L } from '../lib/format';
import { tenantFields } from '../lib/forms';
import { Spinner, FormModal, Badge, Drawer, useToast } from './ui';
import { TenantDocuments, TenantContracts } from './TenantFile';

export default function TenantProfile({ tenantId, onClose, onChanged }) {
  const { can } = useAuth();
  const toast = useToast();
  const { data: tn, error, refetch } = useApi(`/tenants/${tenantId}`);
  const [payments, setPayments] = useState(null);
  const [editing, setEditing] = useState(false);

  // every payment on any of this tenant's tenancies (rent, deposit, booking…)
  useEffect(() => {
    if (!tn) return;
    let live = true;
    Promise.all(tn.leases.map(l => api.get(`/transactions?leaseId=${l.id}&limit=500`).then(rows => rows.map(r => ({ ...r, _lease: l })))))
      .then(all => { if (live) setPayments(all.flat().sort((a, b) => b.date.localeCompare(a.date))); })
      .catch(() => live && setPayments([]));
    return () => { live = false; };
  }, [tn]);

  if (error) return <Drawer title={t("Tenant")} onClose={onClose}><p className="small muted">{error}</p></Drawer>;
  if (!tn) return <Drawer title={t("Tenant")} onClose={onClose}><Spinner /></Drawer>;

  const current = tn.leases.find(l => l.status !== 'ENDED');
  const income = (payments || []).filter(p => p.type === 'INCOME');
  const paidRent = income.filter(p => p.category === 'RENT').reduce((a, p) => a + p.amount, 0);
  const deposits = (payments || []).filter(p => p.category === 'DEPOSIT').reduce((a, p) => a + (p.type === 'INCOME' ? p.amount : -p.amount), 0);
  const where = l => `${l.unit.building.name} ${l.unit.number}${l.space ? ` · ${l.space.code}` : ''}`;

  return (
    <>
      <Drawer title={tn.name} subtitle={current ? where(current) : (tn.phone && <bdi dir="ltr">{tn.phone}</bdi>)} onClose={onClose}
        actions={can.write && <button className="btn btn-sm" onClick={() => setEditing(true)}>{t("Edit")}</button>}>
        {current && <div className="grid g3" style={{ marginBottom: 14 }}>
          <div className="stat"><div className="stat-label">{t("Rent")}</div><div className="stat-value small-value">{money(current.rent)}</div><div className="stat-sub">{t("since {0}", [date(current.startDate)])}</div></div>
          <div className="stat"><div className="stat-label">{t("Rent paid (all time)")}</div><div className="stat-value small-value">{payments ? money(paidRent) : '…'}</div><div className="stat-sub">{payments ? t("{0} payments", [income.length]) : ''}</div></div>
          <div className="stat"><div className="stat-label">{t("Deposit held")}</div><div className="stat-value small-value">{payments ? money(Math.max(deposits, current.depositPaid || 0)) : '…'}</div><div className="stat-sub"><Badge value={current.status} map={L.leaseStatus} /></div></div>
        </div>}

        <dl className="kv">
          {tn.phone && <><dt>{t("WhatsApp")}</dt><dd><a href={`https://wa.me/${tn.phone.replace(/\D/g, '')}`} target="_blank" rel="noreferrer" dir="ltr">{tn.phone}</a></dd></>}
          {tn.secondPhone && <><dt>{t("Second phone")}</dt><dd><a href={`tel:${tn.secondPhone.replace(/[^\d+]/g, '')}`} dir="ltr">{tn.secondPhone}</a></dd></>}
          {tn.email && <><dt>{t("Email")}</dt><dd><a href={`mailto:${tn.email}`}>{tn.email}</a></dd></>}
          {(tn.emergencyName || tn.emergencyPhone) && <><dt>{t("Emergency contact")}</dt><dd>{tn.emergencyName}{tn.emergencyRelation && <span className="muted"> ({tn.emergencyRelation})</span>}{tn.emergencyPhone && <> · <a href={`tel:${tn.emergencyPhone.replace(/[^\d+]/g, '')}`} dir="ltr">{tn.emergencyPhone}</a></>}</dd></>}
          {tn.nationality && <><dt>{t("Nationality")}</dt><dd>{tn.nationality}</dd></>}
          {tn.idNumber && <><dt>{t("ID no.")}</dt><dd>{tn.idNumber}</dd></>}
          {tn.notes && <><dt>{t("Notes")}</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{tn.notes}</dd></>}
        </dl>

        <div className="section-title">{t("Tenancies")}</div>
        {tn.leases.length === 0 && <p className="small muted">{t("None.")}</p>}
        {tn.leases.map(l => (
          <div key={l.id} className="list-item">
            <div><div className="bold">{where(l)}</div>
              <div className="tiny faint">{date(l.startDate)} {isAr ? '←' : '→'} {l.endDate ? date(l.endDate) : t("ongoing")} {t("· deposit")} {money(l.depositPaid)}</div></div>
            <div className="right"><div className="num">{money(l.rent)}</div><Badge value={l.status} map={L.leaseStatus} /></div>
          </div>
        ))}

        <div className="section-title">{t("Payments")}</div>
        {!payments ? <Spinner /> : payments.length === 0 ? <p className="small muted">{t("No payments recorded yet.")}</p> : (
          <div className="table-wrap">
            <table className="table table-compact">
              <thead><tr><th>{t("Date")}</th><th>{t("What")}</th><th>{t("For")}</th><th>{t("Method")}</th><th className="num">{t("Amount")}</th></tr></thead>
              <tbody>
                {payments.map(p => (
                  <tr key={p.id}>
                    <td className="small nowrap">{date(p.date)}</td>
                    <td className="small">{t(L.category[p.category] || p.category)}<div className="tiny faint">{p.description}</div></td>
                    <td className="small nowrap">{p.periodMonth ? monthLabel(p.periodMonth) : where(p._lease)}</td>
                    <td className="small">{t(L.method[p.method] || p.method)}</td>
                    <td className={`num ${p.type === 'EXPENSE' ? 'neg' : ''}`}>{p.type === 'EXPENSE' ? '−' : ''}{money(p.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <TenantDocuments key={`d-${tn.id}`} tenant={tn} onChanged={refetch} />
        <TenantContracts key={`c-${tn.id}`} tenant={tn} />
      </Drawer>

      {editing && (
        <FormModal title={t("Edit tenant")} fields={tenantFields} initial={tn} onClose={() => setEditing(false)}
          onSubmit={async v => { await api.patch(`/tenants/${tn.id}`, v); toast(t("Saved")); setEditing(false); refetch(); onChanged?.(); }} />
      )}
    </>
  );
}
