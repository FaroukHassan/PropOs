// frontend/src/components/TenantFile.jsx — documents (tenancy contracts, ID, passport…) and sub-lease contracts in a tenant's file;
// UnitDocuments shows the same files on an apartment's page
import { useState } from 'react';
import { t } from '../lib/i18n';
import { useApi } from '../lib/hooks';
import { api, openFile, fileToBase64 } from '../lib/api';
import { useAuth } from '../lib/auth';
import { date, L } from '../lib/format';
import { contractFields } from '../lib/forms';
import { Badge, Modal, FormModal, Field, useToast } from './ui';
import SignaturePad from './SignaturePad';

const kb = n => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

// "920 · P3 · 1 Jan 2027 – 28 Feb 2027"
export const leaseLabel = l => (l ? [l.unit?.number, l.space?.code, `${date(l.startDate)} – ${l.endDate ? date(l.endDate) : t('open-ended')}`].filter(Boolean).join(' · ') : '');

function DocRow({ d, showTenant, onDeleted }) {
  const { can } = useAuth();
  const toast = useToast();
  const soon = d.expiresAt && new Date(d.expiresAt) < new Date(Date.now() + 30 * 864e5);
  return (
    <div className="list-item">
      <div>
        <div className="bold">
          {L.docKind[d.kind]}{d.number && <span className="muted"> · <bdi dir="ltr">{d.number}</bdi></span>}
          {showTenant && d.tenant && <span className="muted"> · {d.tenant.name}</span>}
        </div>
        {d.lease && <div className="small">{t("Tenancy")}: {leaseLabel(d.lease)}</div>}
        <div className="tiny faint">{d.fileName} · {kb(d.size)}{d.expiresAt && <> · <span className={soon ? 'text-red' : ''}>{t("expires")} {date(d.expiresAt)}</span></>}{d.uploadedBy && <> · {t("uploaded by {0}", [d.uploadedBy])}</>}</div>
      </div>
      <div className="row">
        <button className="btn btn-sm" onClick={() => openFile(`/tenant-documents/${d.id}/file`, d.fileName).catch(e => toast(e.message, 'error'))}>{t("View")}</button>
        {can.write && <button className="btn btn-sm btn-ghost" aria-label={t("Delete")} onClick={async () => {
          if (!confirm(t("Delete this document?"))) return;
          await api.del(`/tenant-documents/${d.id}`); onDeleted();
        }}>✕</button>}
      </div>
    </div>
  );
}

export function TenantDocuments({ tenant, onChanged }) {
  const { can } = useAuth();
  const toast = useToast();
  const { data: docs, refetch } = useApi(`/tenant-documents?tenantId=${tenant.id}`);
  const [adding, setAdding] = useState(null);
  const leases = (tenant.leases || []).map(l => ({ ...l, tenant: l.tenant || { id: tenant.id, name: tenant.name } }));

  return (
    <>
      <div className="section-title row" style={{ justifyContent: 'space-between' }}>
        <span>{t("Documents & tenancy contracts")}</span>
        {can.write && <div className="row">
          {leases.length > 0 && <button className="btn btn-sm" onClick={() => setAdding('TENANCY_CONTRACT')}>{t("+ Tenancy contract")}</button>}
          <button className="btn btn-sm" onClick={() => setAdding('EMIRATES_ID')}>{t("+ Upload")}</button>
        </div>}
      </div>
      {docs && docs.length === 0 && <p className="small muted">{t("No documents uploaded yet.")}</p>}
      {(docs || []).map(d => <DocRow key={d.id} d={d} onDeleted={refetch} />)}
      {adding && <UploadDocModal tenantId={tenant.id} leases={leases} defaultKind={adding} onClose={() => setAdding(null)} onDone={() => { setAdding(null); refetch(); onChanged?.(); toast(t("Uploaded")); }} />}
    </>
  );
}

// On an apartment's page: every tenancy contract and document filed against its tenancies
export function UnitDocuments({ unit }) {
  const { can } = useAuth();
  const toast = useToast();
  const { data: docs, refetch } = useApi(`/tenant-documents?unitId=${unit.id}`);
  const [adding, setAdding] = useState(false);
  const leases = unit.leases || [];
  return (
    <>
      <div className="card-head">
        <div className="card-title">{t("Contracts & documents")}</div>
        {can.write && leases.length > 0 && <button className="btn btn-sm" onClick={() => setAdding(true)}>{t("+ Upload contract")}</button>}
      </div>
      {docs && docs.length === 0 && <p className="small muted">{leases.length ? t("No contract uploaded yet. Upload the signed tenancy or Ejari contract (PDF or photo) and link it to the tenancy.") : t("Add a tenancy first, then upload its contract.")}</p>}
      {(docs || []).map(d => <DocRow key={d.id} d={d} showTenant onDeleted={refetch} />)}
      {adding && <UploadDocModal leases={leases} defaultKind="TENANCY_CONTRACT" onClose={() => setAdding(false)} onDone={() => { setAdding(false); refetch(); toast(t("Uploaded")); }} />}
    </>
  );
}

// tenantId: when uploading from a tenant's file. leases: tenancies a contract can be linked to (each with .tenant)
function UploadDocModal({ tenantId, leases = [], defaultKind = 'EMIRATES_ID', onClose, onDone }) {
  const [kind, setKind] = useState(defaultKind);
  const [leaseId, setLeaseId] = useState(() => (leases.find(l => l.status !== 'ENDED') || leases[0])?.id || '');
  const [file, setFile] = useState(null);
  const [number, setNumber] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const contract = kind === 'TENANCY_CONTRACT';
  const kinds = Object.entries(L.docKind).filter(([k]) => tenantId || k === 'TENANCY_CONTRACT');
  const save = async () => {
    if (contract && !leaseId) return setError(t("Choose the tenancy this contract is for"));
    if (!file) return setError(t("Choose a photo or PDF"));
    if (file.size > 8 * 1024 * 1024) return setError(t("The file is larger than 8 MB"));
    setBusy(true); setError(null);
    try {
      await api.post('/tenant-documents', {
        tenantId: tenantId || undefined, leaseId: contract || (!tenantId && leaseId) ? leaseId : undefined,
        kind, fileName: file.name, data: await fileToBase64(file), number: number || null, expiresAt: expiresAt || null,
      });
      onDone();
    } catch (e) { setError(e.message); setBusy(false); }
  };
  return (
    <Modal title={contract ? t("Upload tenancy contract") : t("Upload a document")} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>{t("Cancel")}</button><button className="btn btn-primary" disabled={busy} onClick={save}>{busy ? t("Uploading…") : t("Upload")}</button></>}>
      {error && <div className="alert alert-error">{error}</div>}
      <div className="field-grid">
        <Field label={t("Document")}>
          <select className="input" value={kind} onChange={e => setKind(e.target.value)}>
            {kinds.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Field>
        {contract && <Field label={t("Tenancy")}>
          <select className="input" value={leaseId} onChange={e => setLeaseId(e.target.value)}>
            {!leaseId && <option value="">{t("Choose…")}</option>}
            {leases.map(l => <option key={l.id} value={l.id}>{tenantId ? '' : `${l.tenant?.name || ''} · `}{leaseLabel(l)}</option>)}
          </select>
        </Field>}
        <Field label={t("File (photo or PDF)")}>
          <input className="input" type="file" accept="image/*,application/pdf" capture="environment" onChange={e => setFile(e.target.files[0] || null)} />
        </Field>
        <Field label={contract ? t("Ejari / contract number") : t("Document number")}><input className="input" value={number} onChange={e => setNumber(e.target.value)} dir="ltr" /></Field>
        <Field label={contract ? t("Contract ends") : t("Expiry date")}><input className="input" type="date" value={expiresAt} onChange={e => setExpiresAt(e.target.value)} /></Field>
      </div>
      <p className="tiny faint">{contract ? t("The contract shows in the tenant's file and on the apartment page. Unsigned drafts are fine; upload the signed copy when you have it.") : t("Photos from the phone camera work. Max 8 MB.")}</p>
    </Modal>
  );
}

export function TenantContracts({ tenant }) {
  const { can, user } = useAuth();
  const toast = useToast();
  const { data: contracts, refetch } = useApi(`/contracts?tenantId=${tenant.id}`);
  const [drawing, setDrawing] = useState(null);   // new / edit
  const [signing, setSigning] = useState(null);   // { contract, who }
  const [uploading, setUploading] = useState(null);
  const leases = tenant.leases || [];
  const link = c => `${window.location.origin}${window.location.pathname}#/sign/${c.signToken}`;
  const fail = e => toast(e.message, 'error');

  const share = async c => {
    const url = link(c);
    const text = `${t("Hello")} ${tenant.name}, ${t("please read and sign your Sakanly sub-lease contract here:")} ${url}`;
    try { await navigator.clipboard.writeText(url); toast(t("Signing link copied")); } catch { /* clipboard blocked */ }
    if (tenant.phone) window.open(`https://wa.me/${tenant.phone.replace(/\D/g, '')}?text=${encodeURIComponent(text)}`, '_blank');
  };

  return (
    <>
      <div className="section-title row" style={{ justifyContent: 'space-between' }}>
        <span>{t("Contracts")}</span>
        {can.write && leases.length > 0 && <button className="btn btn-sm" onClick={() => setDrawing({})}>{t("+ Sub-lease contract")}</button>}
      </div>
      {contracts && contracts.length === 0 && <p className="small muted">{leases.length ? t("No contract yet. Draw one up from the tenancy, sign it, and send the tenant a link to sign.") : t("Add a tenancy first.")}</p>}
      {(contracts || []).map(c => (
        <div key={c.id} className="contract-card">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div>
              <div className="bold"><bdi dir="ltr">{c.number}</bdi></div>
              <div className="tiny faint">{c.terms.premises.building} {c.terms.premises.unit}{c.terms.premises.space ? ` · ${c.terms.premises.space}` : ''} · {t("from")} {date(c.terms.startDate)}</div>
            </div>
            <Badge value={c.status} map={L.contractStatus} />
          </div>
          <div className="contract-steps">
            <span className={c.companySigned ? 'done' : ''}>{c.companySigned ? '✓' : '○'} {t("Sakanly")}{c.companySignedBy ? ` (${c.companySignedBy})` : ''}</span>
            <span className={c.tenantSigned ? 'done' : ''}>{c.tenantSigned ? '✓' : '○'} {t("Tenant")}{c.tenantSignedIp ? ` · ${t("online")}` : ''}</span>
            {c.hasScan && <span className="done">✓ {t("Signed copy uploaded")}</span>}
          </div>
          <div className="row wrap" style={{ gap: 6 }}>
            <button className="btn btn-sm" onClick={() => openFile(`/contracts/${c.id}/pdf`, `${c.number}.pdf`).catch(fail)}>{t("PDF")}</button>
            <button className="btn btn-sm" onClick={() => openFile(`/contracts/${c.id}/pdf`, `${c.number}.pdf`, { download: true }).catch(fail)}>{t("Download")}</button>
            {c.hasScan && <button className="btn btn-sm" onClick={() => openFile(`/contracts/${c.id}/pdf?original=1`, `${c.number}-signed.pdf`).catch(fail)}>{t("Signed copy")}</button>}
            {can.write && c.status !== 'VOID' && <>
              {!c.companySigned && <button className="btn btn-sm btn-primary" onClick={() => setSigning({ contract: c, who: 'company' })}>{t("Sign for Sakanly")}</button>}
              {!c.tenantSigned && <button className="btn btn-sm" onClick={() => setSigning({ contract: c, who: 'tenant' })}>{t("Tenant signs here")}</button>}
              {!c.tenantSigned && <button className="btn btn-sm" onClick={() => share(c)}>{t("Send signing link")}</button>}
              {!c.hasScan && <button className="btn btn-sm" onClick={() => setUploading(c)}>{t("Upload signed copy")}</button>}
              {!c.companySigned && !c.tenantSigned && !c.hasScan && <button className="btn btn-sm btn-ghost" onClick={() => setDrawing({ contract: c })}>{t("Edit terms")}</button>}
              <button className="btn btn-sm btn-ghost" onClick={async () => {
                if (!confirm(t("Void this contract? It stays in the file marked VOID."))) return;
                await api.post(`/contracts/${c.id}/void`).catch(fail); refetch();
              }}>{t("Void")}</button>
            </>}
          </div>
        </div>
      ))}

      {drawing && (
        <FormModal wide title={drawing.contract ? t("Edit contract terms") : t("New sub-lease contract")}
          fields={drawing.contract ? contractFields(leases).slice(1) : contractFields(leases)}
          initial={drawing.contract ? { ...drawing.contract.terms, specialTerms: drawing.contract.terms.specialTerms || '', specialTermsAr: drawing.contract.terms.specialTermsAr || '' } : { leaseId: (leases.find(l => l.status !== 'ENDED') || leases[0])?.id, noticeDays: 30 }}
          intro={<p className="small muted">{t("Sakanly Stay Vacation Homes Rental L.L.C and the tenant. The contract is in English and Arabic; parties, apartment and money come from the tenancy and the tenant's details.")}</p>}
          submitLabel={drawing.contract ? t("Save") : t("Draw up contract")}
          onClose={() => setDrawing(null)}
          onSubmit={async v => {
            if (drawing.contract) await api.patch(`/contracts/${drawing.contract.id}`, v);
            else await api.post('/contracts', v);
            toast(t("Saved")); setDrawing(null); refetch();
          }} />
      )}
      {signing && <SignModal {...signing} defaultName={signing.who === 'company' ? user.name : tenant.name}
        onClose={() => setSigning(null)} onDone={() => { setSigning(null); refetch(); toast(t("Signed")); }} />}
      {uploading && <UploadScanModal contract={uploading} onClose={() => setUploading(null)} onDone={() => { setUploading(null); refetch(); toast(t("Uploaded")); }} />}
    </>
  );
}

function SignModal({ contract, who, defaultName, onClose, onDone }) {
  const [sig, setSig] = useState(null);
  const [name, setName] = useState(defaultName || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const save = async () => {
    if (!sig) return setError(t("Please sign first"));
    setBusy(true);
    try { await api.post(`/contracts/${contract.id}/sign-${who}`, { signature: sig, name }); onDone(); } catch (e) { setError(e.message); setBusy(false); }
  };
  return (
    <Modal title={who === 'company' ? t("Sign for Sakanly") : t("Tenant signature")} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>{t("Cancel")}</button><button className="btn btn-primary" disabled={busy} onClick={save}>{t("Sign")}</button></>}>
      {error && <div className="alert alert-error">{error}</div>}
      <p className="small muted">{who === 'tenant' ? t("Hand the screen to the tenant. By signing they agree to all the terms of contract") : t("You are signing contract")} <bdi dir="ltr">{contract.number}</bdi>.</p>
      <Field label={t("Full name")}><input className="input" value={name} onChange={e => setName(e.target.value)} /></Field>
      <SignaturePad onChange={setSig} />
    </Modal>
  );
}

function UploadScanModal({ contract, onClose, onDone }) {
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const save = async () => {
    if (!file) return setError(t("Choose the signed PDF"));
    setBusy(true);
    try { await api.post(`/contracts/${contract.id}/upload`, { fileName: file.name, data: await fileToBase64(file) }); onDone(); } catch (e) { setError(e.message); setBusy(false); }
  };
  return (
    <Modal title={t("Upload signed copy")} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>{t("Cancel")}</button><button className="btn btn-primary" disabled={busy} onClick={save}>{busy ? t("Uploading…") : t("Upload")}</button></>}>
      {error && <div className="alert alert-error">{error}</div>}
      <p className="small muted">{t("Printed, signed by both sides and scanned? Upload it here as a PDF (max 10 MB). It is kept with the contract and marks it as signed.")}</p>
      <input className="input" type="file" accept="application/pdf" onChange={e => setFile(e.target.files[0] || null)} />
    </Modal>
  );
}
