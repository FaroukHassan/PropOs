// backend/src/lib/market.js — Dubai market prices from Dubai Land Department open data.
// Reads a DLD / Dubai Pulse CSV export (rent contracts or sale transactions) as a stream, keeps the
// last 12 months, and works out the median and middle range by area, property type and rooms.
// Sukna uses these to tell visitors what a place usually costs.

const readline = require('readline');

// DLD names areas as Dubai Municipality does; people use community names. Both point at one key.
const AREA_ALIASES = [
  ['al barsha south fourth', ['jvc', 'jumeirah village circle', 'قريه جميرا', 'قرية جميرا', 'جي في سي']],
  ['al barsha south fifth', ['jvt', 'jumeirah village triangle', 'جي في تي']],
  ['al barsha south third', ['arjan', 'ارجان', 'أرجان']],
  ['marsa dubai', ['dubai marina', 'marina', 'jbr', 'jumeirah beach residence', 'مارينا', 'دبي مارينا']],
  ['burj khalifa', ['downtown', 'downtown dubai', 'داون تاون', 'داونتاون', 'برج خليفه']],
  ['al thanyah fifth', ['jlt', 'jumeirah lake towers', 'jumeirah lakes towers', 'ابراج بحيرات جميرا']],
  ['al thanyah first', ['barsha heights', 'tecom', 'تيكوم', 'برشا هايتس', 'تيكم']],
  ['nadd hessa', ['dubai silicon oasis', 'silicon oasis', 'dso', 'واحه السيليكون', 'سيليكون']],
  ['warsan first', ['international city', 'المدينه العالميه', 'انترناشونال سيتي']],
  ['al hebiah fourth', ['dubai sports city', 'sports city', 'المدينه الرياضيه']],
  ['al hebiah first', ['motor city', 'موتور سيتي']],
  ['hadaeq sheikh mohammed bin rashid', ['dubai hills', 'dubai hills estate', 'دبي هيلز']],
  ['jabal ali first', ['discovery gardens', 'al furjan', 'furjan', 'ديسكفري جاردنز', 'الفرجان']],
  ['business bay', ['business bay', 'بيزنس باي', 'بزنس باي', 'الخليج التجاري']],
  ['palm jumeirah', ['palm jumeirah', 'the palm', 'نخله جميرا', 'النخله']],
  ['al barsha first', ['al barsha', 'barsha', 'البرشاء', 'البرشا']],
  ['madinat al mataar', ['dubai south', 'دبي الجنوب', 'دبي ساوث']],
];
const AR = { 'إ': 'ا', 'أ': 'ا', 'آ': 'ا', 'ة': 'ه', 'ى': 'ي' };
const normText = s => String(s || '').toLowerCase().replace(/[إأآةى]/g, c => AR[c]).replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();
const areaKey = name => normText(name).replace(/\balbarsha/g, 'al barsha').replace(/\bbarshaa\b/g, 'barsha');
// What a visitor typed → the DLD area keys it may mean
function areasFor(text) {
  const t = ` ${normText(text)} `;
  const out = [];
  for (const [key, names] of AREA_ALIASES) if (names.some(n => t.includes(` ${normText(n)} `))) out.push(key);
  return out;
}
// The common name to show beside a DLD area
function areaLabel(key, fallback) {
  const hit = AREA_ALIASES.find(([k]) => k === key);
  if (!hit) return fallback || key;
  const common = hit[1].find(n => /^[a-z ]+$/.test(n) && n.length > 3);
  return common ? common.replace(/\b\w/g, c => c.toUpperCase()) : fallback || key;
}

function propertyType(s) {
  const t = normText(s);
  if (/villa/.test(t)) return 'villa';
  if (/town ?house/.test(t)) return 'townhouse';
  if (/office/.test(t)) return 'office';
  if (/shop|retail|showroom/.test(t)) return 'shop';
  if (/flat|apartment|unit|hotel apartment|studio|penthouse|duplex/.test(t)) return 'apartment';
  return 'other';
}
function roomsOf(s) {
  const t = normText(s);
  if (!t) return null;
  if (/studio|^0$/.test(t)) return 'studio';
  const n = parseInt((t.match(/\d+/) || [])[0], 10);
  if (!n) return null;
  return n >= 4 ? '4+' : String(n);
}
// Dates in DLD files: 2026-03-15, 15-03-2026, 15/03/2026 or 2026-03-15 00:00:00
function dateOf(s) {
  const v = String(s || '').trim();
  let m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  m = v.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (m) return new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
  return null;
}
const num = s => { const n = Number(String(s || '').replace(/[^\d.-]/g, '')); return Number.isFinite(n) ? n : null; };

function splitCsv(line) {
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out;
}

// Column names differ between the DLD website export and Dubai Pulse
const COLS = {
  rent: {
    date: ['registration_date', 'Registration Date', 'contract_start_date', 'Start Date'],
    area: ['area_name_en', 'Area'],
    amount: ['annual_amount', 'Annual Amount', 'contract_amount', 'Contract Amount'],
    type: ['ejari_property_type_en', 'ejari_bus_property_type_en', 'Property Sub Type', 'Property Type'],
    rooms: ['ejari_property_sub_type_en', 'Number of Rooms', 'rooms_en', 'Room(s)'],
    usage: ['property_usage_en', 'Usage'],
    project: ['project_name_en', 'master_project_en', 'Project', 'Master Project'],
  },
  sale: {
    date: ['instance_date', 'Transaction Date'],
    area: ['area_name_en', 'Area'],
    amount: ['actual_worth', 'Amount'],
    size: ['procedure_area', 'Property Size (sq.m)', 'Transaction Size (sq.m)'],
    type: ['property_sub_type_en', 'Property Sub Type', 'property_type_en', 'Property Type'],
    rooms: ['rooms_en', 'Room(s)'],
    usage: ['property_usage_en', 'Usage'],
    group: ['trans_group_en', 'Transaction Type'],
    reg: ['reg_type_en', 'Registration type', 'Registration Type'],
    project: ['project_name_en', 'master_project_en', 'Project', 'Master Project'],
  },
};
function detect(header) {
  const h = header.map(x => x.trim().toLowerCase());
  if (h.includes('annual_amount') || h.includes('annual amount') || h.includes('ejari contract number')) return 'rent';
  if (h.includes('actual_worth') || h.includes('transaction number') || h.includes('trans_group_en')) return 'sale';
  return null;
}
function indexer(header, spec) {
  const h = header.map(x => x.trim().toLowerCase());
  const idx = {};
  for (const [k, names] of Object.entries(spec)) {
    idx[k] = names.map(n => h.indexOf(n.toLowerCase())).find(i => i >= 0);
  }
  return idx;
}

const quantile = (sorted, q) => {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return Math.round(sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo));
};

// Reads the CSV stream; returns { kind, rows, kept, stats: [...] }
async function importCsv(stream, { source = 'DLD open data', months = 12, minCount = 5 } = {}) {
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let header = null, kind = null, idx = null, rows = 0;
  const kept = [];
  for await (const raw of rl) {
    const line = raw.replace(/^﻿/, '');
    if (!line.trim()) continue;
    if (!header) {
      header = splitCsv(line);
      kind = detect(header);
      if (!kind) throw Object.assign(new Error('This does not look like a DLD rents or transactions file'), { status: 422 });
      idx = indexer(header, COLS[kind]);
      if (idx.amount === undefined || idx.area === undefined || idx.date === undefined) {
        throw Object.assign(new Error('The file is missing the area, amount or date column'), { status: 422 });
      }
      continue;
    }
    rows++;
    const c = splitCsv(line);
    const get = k => (idx[k] === undefined ? '' : c[idx[k]]);
    const usage = normText(get('usage'));
    if (usage && !/resid/.test(usage)) continue; // homes only
    if (kind === 'sale') {
      const group = normText(get('group'));
      if (group && !/sale/.test(group)) continue; // skip mortgages, gifts
    }
    const amount = num(get('amount'));
    const date = dateOf(get('date'));
    const areaName = get('area').trim();
    if (!amount || amount < 1000 || !date || !areaName) continue;
    const type = propertyType(get('type'));
    if (type === 'other' || type === 'office' || type === 'shop') continue;
    const k = kind === 'rent' ? 'RENT' : /off/i.test(get('reg')) ? 'SALE_OFFPLAN' : 'SALE_READY';
    const size = kind === 'sale' ? num(get('size')) : null;
    kept.push({ k, area: areaKey(areaName), label: areaName, project: get('project').trim(), type, rooms: roomsOf(get('rooms')) || (/studio/.test(normText(get('type'))) ? 'studio' : null), amount, date: +date, sqm: size && size > 10 ? amount / size : null });
  }
  if (!kind) throw Object.assign(new Error('The file is empty'), { status: 422 });
  // the last 12 months of what the file holds
  const latest = kept.reduce((m, r) => Math.max(m, r.date), 0);
  const cutoff = latest - months * 30.5 * 864e5;
  const groups = new Map();
  const add = (key, r) => { let g = groups.get(key); if (!g) groups.set(key, g = { ...r, values: [], sqm: [], from: r.date, to: r.date }); g.values.push(r.amount); if (r.sqm) g.sqm.push(r.sqm); g.from = Math.min(g.from, r.date); g.to = Math.max(g.to, r.date); };
  for (const r of kept) {
    if (r.date < cutoff) continue;
    const keys = [[r.k, r.area, r.type, r.rooms || 'any'], [r.k, r.area, r.type, 'any']];
    // projects people know by name (e.g. "Jumeirah Village Circle") become searchable areas too
    if (r.project && areaKey(r.project) !== r.area) keys.push([r.k, areaKey(r.project), r.type, r.rooms || 'any'], [r.k, areaKey(r.project), r.type, 'any']);
    for (const key of new Set(keys.map(k => k.join('|')))) add(key, { ...r, area: key.split('|')[1], label: key.split('|')[1] === r.area ? r.label : r.project });
  }
  const stats = [];
  for (const [key, g] of groups) {
    if (g.values.length < minCount) continue;
    const [k, area, type, rooms] = key.split('|');
    const v = g.values.sort((a, b) => a - b);
    const s = g.sqm.sort((a, b) => a - b);
    stats.push({
      kind: k, area, areaLabel: g.label, propertyType: type, rooms, count: v.length,
      median: quantile(v, 0.5), p25: quantile(v, 0.25), p75: quantile(v, 0.75),
      medianSqm: s.length >= minCount ? quantile(s, 0.5) : null,
      fromDate: new Date(g.from), toDate: new Date(g.to), source,
    });
  }
  return { kind, rows, kept: kept.filter(r => r.date >= cutoff).length, stats };
}

// bumped after every import so cached price figures are reloaded
let version = 0;
const bump = () => { version += 1; };
const getVersion = () => version;

module.exports = { bump, getVersion, importCsv, areasFor, areaKey, areaLabel, normText, propertyType, roomsOf, splitCsv };
