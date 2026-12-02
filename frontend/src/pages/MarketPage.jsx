// frontend/src/pages/MarketPage.jsx — Dubai market: homes the team sources from partners, landlords and
// developers (shown by Sukna on sakanly.com), and Dubai Land Department price data behind Sukna's price guide.
import { t } from '../lib/i18n';
import { useState, useMemo } from 'react';
import { useApi } from '../lib/hooks';
import { api, API_BASE, tokenStore } from '../lib/api';
import { useAuth } from '../lib/auth';
import { money, date } from '../lib/format';
import { Spinner, ErrorBox, Empty, FormModal, Badge, Tabs, Stat, useToast } from '../components/ui';

const TYPES = ['apartment', 'studio', 'villa', 'townhouse', 'penthouse', 'room', 'partition', 'bed', 'office', 'shop'];
const TYPE_LABEL = { apartment: 'Apartment', studio: 'Studio', villa: 'Villa', townhouse: 'Townhouse', penthouse: 'Penthouse', room: 'Room', partition: 'Partition', bed: 'Bed space', office: 'Office', shop: 'Shop' };
const PERIOD = { YEAR: 'a year', MONTH: 'a month', NIGHT: 'a night', TOTAL: '' };
const KIND = { RENT: 'Rents (Ejari)', SALE_READY: 'Sales — ready', SALE_OFFPLAN: 'Sales — off-plan' };
const ROOMS = { studio: 'Studio', 1: '1 BR', 2: '2 BR', 3: '3 BR', '4+': '4+ BR', any: 'All' };

const listingFields = [
  { name: 'purpose', label: t('For'), type: 'select', required: true, default: 'RENT', options: [{ value: 'RENT', label: t('Rent') }, { value: 'SALE', label: t('Sale') }] },
  { name: 'offPlan', label: t('Off-plan (sold by the developer before handover)'), type: 'checkbox', show: v => v.purpose === 'SALE' },
  { name: 'type', label: t('Type'), type: 'select', required: true, default: 'apartment', options: TYPES.map(x => ({ value: x, label: t(TYPE_LABEL[x]) })) },
  { name: 'bedrooms', label: t('Bedrooms (0 = studio)'), type: 'number' },
  { name: 'bathrooms', label: t('Bathrooms'), type: 'number' },
  { name: 'area', label: t('Area'), required: true, placeholder: 'JVC, Dubai Marina, Business Bay…' },
  { name: 'building', label: t('Building / project'), placeholder: 'Binghatti Hills' },
  { name: 'developer', label: t('Developer'), show: v => v.purpose === 'SALE' },
  { name: 'price', label: t('Price (AED)'), type: 'number', required: true },
  { name: 'pricePeriod', label: t('Price is'), type: 'select', required: true, default: 'YEAR', show: v => v.purpose !== 'SALE',
    options: [{ value: 'YEAR', label: t('Per year') }, { value: 'MONTH', label: t('Per month') }, { value: 'NIGHT', label: t('Per night') }] },
  { name: 'cheques', label: t('Cheques'), type: 'number', show: v => v.purpose !== 'SALE' },
  { name: 'sizeSqft', label: t('Size (sq ft)'), type: 'number' },
  { name: 'furnished', label: t('Furnished'), type: 'checkbox' },
  { name: 'handover', label: t('Handover'), placeholder: 'Q4 2028', show: v => v.purpose === 'SALE' && v.offPlan },
  { name: 'paymentPlan', label: t('Payment plan'), placeholder: '60/40, 1% monthly…', show: v => v.purpose === 'SALE' && v.offPlan },
  { name: 'availableFrom', label: t('Available from'), type: 'date', show: v => v.purpose !== 'SALE' },
  { name: 'title', label: t('Headline on the website'), full: true, placeholder: t('Bright 1BR with balcony, 5 min to metro') },
  { name: 'description', label: t('Description'), type: 'textarea' },
  { name: 'photoUrls', label: t('Photo links (https, one per line)'), type: 'textarea' },
  { name: 'source', label: t('Source (partner agency, landlord, developer)') },
  { name: 'contactName', label: t('Contact name — internal only') },
  { name: 'contactPhone', label: t('Contact phone — internal only') },
  { name: 'onWebsite', label: t('Show on sakanly.com (Sukna)'), type: 'checkbox', default: true },
  { name: 'active', label: t('Still available'), type: 'checkbox', default: true },
  { name: 'expiresAt', label: t('Hide after'), type: 'date', hint: t('Optional. Sukna stops showing it after this date.') },
  { name: 'notes', label: t('Notes — internal only'), type: 'textarea' },
];

const priceText = l => `${money(l.price)}${PERIOD[l.pricePeriod] ? ` ${t(PERIOD[l.pricePeriod])}` : ''}`;

export default function MarketPage() {
  const [tab, setTab] = useState('listings');
  return (
    <>
      <div className="toolbar"><Tabs value={tab} onChange={setTab} items={[['listings', t('Partner listings')], ['data', t('DLD market prices')]]} /></div>
      {tab === 'listings' ? <Listings /> : <MarketData />}
    </>
  );
}

function Listings() {
  const { can } = useAuth();
  const toast = useToast();
  const [purpose, setPurpose] = useState('');
  const [q, setQ] = useState('');
  const { data, loading, error, refetch } = useApi('/market/listings');
  const [modal, setModal] = useState(null);
  const rows = useMemo(() => (data || []).filter(l => (!purpose || (purpose === 'OFFPLAN' ? l.offPlan : l.purpose === purpose && !(purpose === 'SALE' && l.offPlan)))
    && (!q || `${l.area} ${l.building || ''} ${l.developer || ''} ${l.title || ''} ${l.source || ''}`.toLowerCase().includes(q.toLowerCase()))), [data, purpose, q]);
  if (error) return <ErrorBox error={error} retry={refetch} />;
  const live = (data || []).filter(l => l.active && l.onWebsite).length;
  return (
    <>
      <div className="toolbar">
        <select className="input" style={{ width: 'auto' }} value={purpose} onChange={e => setPurpose(e.target.value)}>
          <option value="">{t('Rent and sale')}</option><option value="RENT">{t('For rent')}</option><option value="SALE">{t('For sale — ready')}</option><option value="OFFPLAN">{t('Off-plan')}</option>
        </select>
        <input className="input" style={{ maxWidth: 260 }} placeholder={t('Search area, building, source…')} value={q} onChange={e => setQ(e.target.value)} />
        <div className="grow" />
        <span className="small muted">{t('{0} live on the website', [live])}</span>
        {can.write && <button className="btn btn-primary" onClick={() => setModal({})}>{t('+ Listing')}</button>}
      </div>
      <div className="alert alert-info small" style={{ marginBottom: 12 }}>
        {t('Homes added here appear in Sukna’s answers on sakanly.com next to Sakanly’s own rooms and apartments. Visitors never see the contact name, phone or notes; they reach your leasing team.')}
      </div>
      {loading && !data ? <Spinner /> : !rows.length ? (
        <Empty icon="⌖" title={t('No partner listings yet')}>{t('Add homes your brokers source from partner agencies, landlords and developers so Sukna can offer them.')}</Empty>
      ) : (
        <div className="card" style={{ padding: 0 }}>
          <table className="table">
            <thead><tr><th>{t('Home')}</th><th>{t('Area')}</th><th>{t('For')}</th><th className="right">{t('Price')}</th><th>{t('Source')}</th><th>{t('Status')}</th><th>{t('Updated')}</th></tr></thead>
            <tbody>
              {rows.map(l => (
                <tr key={l.id} className={can.write ? 'clickable' : ''} onClick={() => can.write && setModal({ listing: l })}>
                  <td><div className="bold">{l.title || `${l.bedrooms === 0 ? t('Studio') : l.bedrooms ? t('{0} BR', [l.bedrooms]) : ''} ${t(TYPE_LABEL[l.type] || l.type)}`}</div><div className="small muted">{[l.building, l.developer].filter(Boolean).join(' · ')}</div></td>
                  <td>{l.area}</td>
                  <td><Badge tone={l.purpose === 'SALE' ? (l.offPlan ? 'blue' : 'sand') : 'green'}>{l.purpose === 'SALE' ? (l.offPlan ? t('Off-plan') : t('Sale')) : t('Rent')}</Badge></td>
                  <td className="right nowrap">{priceText(l)}</td>
                  <td className="small">{l.source || '—'}{l.contactPhone && <div className="faint"><bdi dir="ltr">{l.contactPhone}</bdi></div>}</td>
                  <td>{!l.active ? <Badge tone="">{t('Gone')}</Badge> : l.expiresAt && new Date(l.expiresAt) < new Date() ? <Badge tone="">{t('Expired')}</Badge> : l.onWebsite ? <Badge tone="green">{t('On website')}</Badge> : <Badge tone="sand">{t('Internal')}</Badge>}</td>
                  <td className="small nowrap">{date(l.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {modal && (
        <FormModal wide title={modal.listing ? t('Edit listing') : t('New listing')} fields={listingFields}
          initial={modal.listing ? { ...modal.listing, photoUrls: (modal.listing.photoUrls || []).join('\n'), availableFrom: modal.listing.availableFrom?.slice(0, 10), expiresAt: modal.listing.expiresAt?.slice(0, 10) } : {}}
          onClose={() => setModal(null)}
          onDelete={modal.listing ? async () => { await api.del(`/market/listings/${modal.listing.id}`); toast(t('Deleted')); setModal(null); refetch(); } : undefined}
          onSubmit={async v => {
            const body = { ...v, photoUrls: v.photoUrls ? String(v.photoUrls).split(/\s+/).filter(Boolean) : null };
            if (body.purpose === 'SALE') body.pricePeriod = 'TOTAL'; else body.offPlan = false;
            if (modal.listing) await api.patch(`/market/listings/${modal.listing.id}`, body); else await api.post('/market/listings', body);
            toast(t('Saved')); setModal(null); refetch();
          }} />
      )}
    </>
  );
}

function MarketData() {
  const { can } = useAuth();
  const toast = useToast();
  const [kind, setKind] = useState('RENT');
  const [q, setQ] = useState('');
  const [rooms, setRooms] = useState('');
  const [busy, setBusy] = useState('');
  const path = `/market/stats?kind=${kind}${q ? `&q=${encodeURIComponent(q)}` : ''}${rooms ? `&rooms=${encodeURIComponent(rooms)}` : ''}&take=300`;
  const { data, loading, error, refetch } = useApi(path);
  const sum = Object.fromEntries((data?.summary || []).map(s => [s.kind, s]));

  const upload = async file => {
    if (!file) return;
    setBusy(t('Reading {0} ({1} MB)… large files take a few minutes', [file.name, (file.size / 1e6).toFixed(1)]));
    try {
      const res = await fetch(`${API_BASE}/market/import?name=${encodeURIComponent(file.name)}`, { method: 'POST', headers: { 'Content-Type': 'text/csv', Authorization: `Bearer ${tokenStore.get()}` }, body: file });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || `Upload failed (${res.status})`);
      toast(t('{0}: {1} records used, {2} price groups', [out.file === 'rent' ? t('Rents (Ejari)') : t('Sales'), Number(out.rowsUsed).toLocaleString('en'), out.groups]));
      setKind(out.file === 'sale' ? 'SALE_READY' : 'RENT');
      refetch();
    } catch (e) { toast(e.message, 'error'); } finally { setBusy(''); }
  };

  if (error) return <ErrorBox error={error} retry={refetch} />;
  return (
    <>
      <div className="grid g3" style={{ marginBottom: 14 }}>
        {Object.entries(KIND).map(([k, label]) => (
          <Stat key={k} label={t(label)} active={kind === k} onClick={() => setKind(k)}
            value={sum[k] ? Number(sum[k]._sum.count).toLocaleString('en') : '—'}
            sub={sum[k] ? t('records up to {0} · loaded {1}', [date(sum[k]._max.toDate), date(sum[k]._max.importedAt)]) : t('Not loaded yet')} />
        ))}
      </div>
      {can.write && (
        <div className="card" style={{ marginBottom: 14 }}>
          <div className="row-between" style={{ gap: 12, flexWrap: 'wrap' }}>
            <div className="grow">
              <div className="bold">{t('Update prices from Dubai Land Department')}</div>
              <div className="small muted">{t('Once a month, download the Rents and the Transactions files (CSV, last 12 months) from dubailand.gov.ae → Open Data, then upload each here. Sukna uses them to tell visitors what homes usually cost in each area.')}</div>
            </div>
            <label className="btn btn-primary" aria-disabled={!!busy}>
              {busy ? t('Uploading…') : t('Upload DLD CSV')}
              <input type="file" accept=".csv,text/csv" hidden disabled={!!busy} onChange={e => { upload(e.target.files[0]); e.target.value = ''; }} />
            </label>
          </div>
          {busy && <div className="small" style={{ marginTop: 8 }}>{busy}</div>}
        </div>
      )}
      <div className="toolbar">
        <input className="input" style={{ maxWidth: 260 }} placeholder={t('Area (JVC, Marina, Al Barsha…)')} value={q} onChange={e => setQ(e.target.value)} />
        <select className="input" style={{ width: 'auto' }} value={rooms} onChange={e => setRooms(e.target.value)}>
          <option value="">{t('Any size')}</option>{Object.entries(ROOMS).map(([v, l]) => <option key={v} value={v}>{t(l)}</option>)}
        </select>
      </div>
      {loading && !data ? <Spinner /> : !data.rows.length ? (
        <Empty icon="◔" title={t('No price data here yet')}>{t('Upload the DLD files above to fill this table.')}</Empty>
      ) : (
        <div className="card" style={{ padding: 0 }}>
          <table className="table">
            <thead><tr><th>{t('Area')}</th><th>{t('Type')}</th><th>{t('Size')}</th><th className="right">{t('Records')}</th><th className="right">{t('Typical range')}</th><th className="right">{t('Median')}</th>{kind !== 'RENT' && <th className="right">{t('Per m²')}</th>}</tr></thead>
            <tbody>
              {data.rows.map(r => (
                <tr key={r.id}>
                  <td>{r.areaLabel}</td><td>{t(TYPE_LABEL[r.propertyType] || r.propertyType)}</td><td>{t(ROOMS[r.rooms] || r.rooms)}</td>
                  <td className="right">{r.count.toLocaleString('en')}</td>
                  <td className="right nowrap">{money(r.p25)} – {money(r.p75)}</td>
                  <td className="right nowrap bold">{money(r.median)}</td>
                  {kind !== 'RENT' && <td className="right nowrap">{r.medianSqm ? money(r.medianSqm) : '—'}</td>}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="small faint" style={{ padding: 10 }}>{kind === 'RENT' ? t('Annual rent from registered Ejari contracts, last 12 months.') : t('Registered sale prices, last 12 months.')} {t('Source: Dubai Land Department open data.')}</div>
        </div>
      )}
    </>
  );
}
