// backend/src/routes/website.js — what sakanly.com reads and sends: rooms and homes available
// right now (no tenant data), and enquiries that land in Leasing as new leads.
const express = require('express');
const cors = require('cors');
const prisma = require('../db');
const { ah, HttpError } = require('../middleware/errorHandler');
const saka = require('../lib/saka');
const marketLib = require('../lib/market');

const router = express.Router();
router.use(cors()); // the public website may call these from any origin

let orgCache;
async function orgId() {
  if (orgCache) return orgCache;
  const org = process.env.WEBSITE_ORG_SLUG
    ? await prisma.org.findUnique({ where: { slug: process.env.WEBSITE_ORG_SLUG } })
    : await prisma.org.findFirst({ orderBy: { createdAt: 'asc' } });
  if (!org) throw new HttpError(503, 'Not set up yet');
  orgCache = org.id;
  return orgCache;
}

const slug = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const cacheFor = (res, seconds) => res.setHeader('Cache-Control', `public, max-age=${seconds}`);

// Shared-living rooms and beds free now (or soon), with their real prices
async function roomsNow(org) {
  const spaces = await prisma.space.findMany({
    where: { orgId: org, status: 'AVAILABLE', unit: { is: { active: true, onWebsite: true, mode: 'PARTITIONS' } } },
    include: {
      unit: { include: { building: true, photos: { where: { kind: 'PHOTO' }, select: { id: true, spaceId: true, cover: true, kind: true }, orderBy: [{ cover: 'desc' }, { sort: 'asc' }] } } },
    },
    orderBy: [{ monthlyRate: 'asc' }],
  });
  return spaces.map(s => ({
    id: s.id, code: s.code, kind: s.kind, price: s.monthlyRate, coupleRate: s.coupleRate || null, deposit: s.deposit, capacity: s.capacity,
    availableFrom: s.availableFrom && s.availableFrom > new Date() ? s.availableFrom.toISOString().slice(0, 10) : null,
    amenities: s.amenities || s.unit.amenities || null,
    apartment: s.unit.number, occupancy: s.unit.occupancy,
    building: s.unit.building.name, buildingSlug: slug(s.unit.building.name), area: s.unit.building.area || null,
    // this room's own photos first, then the apartment's shared photos
    photos: [...s.unit.photos.filter(p => p.spaceId === s.id), ...s.unit.photos.filter(p => !p.spaceId)].slice(0, 12).map(p => p.id),
  }));
}
router.get('/rooms', ah(async (req, res) => {
  cacheFor(res, 120);
  res.json(await roomsNow(await orgId()));
}));

// Holiday homes listed on the website
async function homesNow(org) {
  const units = await prisma.unit.findMany({
    where: { orgId: org, active: true, onWebsite: true, mode: 'HOLIDAY' },
    include: { building: true, photos: { where: { kind: 'PHOTO' }, select: { id: true }, orderBy: [{ cover: 'desc' }, { sort: 'asc' }], take: 20 } },
    orderBy: [{ nightlyRate: 'asc' }],
  });
  return units.map(u => ({
    id: u.id, building: u.building.name, buildingSlug: slug(u.building.name), area: u.building.area || null,
    bedrooms: u.bedrooms, bathrooms: u.bathrooms, nightlyRate: u.nightlyRate, monthlyRent: u.monthlyRent,
    amenities: u.amenities || null, airbnbUrl: u.airbnbUrl || null, bookingUrl: u.bookingUrl || null,
    photos: u.photos.map(p => p.id),
  }));
}
router.get('/homes', ah(async (req, res) => {
  cacheFor(res, 300);
  res.json(await homesNow(await orgId()));
}));

// Whole apartments for monthly or yearly rent with nobody in them
async function flatsNow(org) {
  const units = await prisma.unit.findMany({
    where: { orgId: org, active: true, onWebsite: true, mode: 'LONG_TERM', leases: { none: { status: { in: ['ACTIVE', 'NOTICE'] } } } },
    include: { building: true, photos: { where: { kind: 'PHOTO' }, select: { id: true }, orderBy: [{ cover: 'desc' }, { sort: 'asc' }], take: 20 } },
  });
  return units.map(u => ({
    id: u.id, building: u.building.name, buildingSlug: slug(u.building.name), area: u.building.area || null, apartment: u.number,
    bedrooms: u.bedrooms, bathrooms: u.bathrooms, monthlyRent: u.monthlyRent, amenities: u.amenities || null, occupancy: null,
    photos: u.photos.map(p => p.id),
  }));
}

// ── Sukna (سكنة): search in plain words ──
const askHits = new Map();
function tooManyAsks(ip) {
  const now = Date.now();
  const list = (askHits.get(ip) || []).filter(t => now - t < 3600e3);
  list.push(now);
  askHits.set(ip, list);
  if (askHits.size > 5000) askHits.clear();
  return list.length > 60;
}
// Homes the team lists for partners, landlords and developers (never the owner's contact details)
async function marketNow(org) {
  const now = new Date();
  const rows = await prisma.marketListing.findMany({
    where: { orgId: org, active: true, onWebsite: true, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
    orderBy: { updatedAt: 'desc' }, take: 400,
  });
  return rows.map(m => ({
    id: `m-${m.id}`, listing: 'market', purpose: m.purpose, offPlan: m.offPlan, type: m.type, bedrooms: m.bedrooms, bathrooms: m.bathrooms,
    area: m.area, building: m.building, developer: m.developer, price: m.price, pricePeriod: m.pricePeriod, cheques: m.cheques,
    sizeSqft: m.sizeSqft, furnished: m.furnished, handover: m.handover, paymentPlan: m.paymentPlan, title: m.title,
    description: m.description, photos: Array.isArray(m.photoUrls) ? m.photoUrls : [], availableFrom: m.availableFrom,
    code: m.title || m.building || m.area,
  }));
}
// DLD price figures, cached for a few minutes since they change monthly
let statsCache = { at: 0, org: null, v: -1, rows: [] };
async function statsNow(org) {
  const v = marketLib.getVersion();
  if (statsCache.org === org && statsCache.v === v && Date.now() - statsCache.at < 300e3) return statsCache.rows;
  const rows = await prisma.marketStat.findMany({ where: { orgId: org } });
  statsCache = { at: Date.now(), org, v, rows };
  return rows;
}

router.post('/saka', ah(async (req, res) => {
  const q = String(req.body?.q || '').trim().slice(0, 400);
  const lang = req.body?.lang === 'ar' ? 'ar' : 'en';
  if (tooManyAsks(req.ip)) throw new HttpError(429, lang === 'ar' ? 'أسئلة كثيرة في وقت قصير، حاول بعد قليل أو راسلنا على واتساب' : 'Too many questions in a short time — try again soon or WhatsApp us');
  const org = await orgId();
  const [rooms, homes, flats, market, stats] = await Promise.all([roomsNow(org), homesNow(org), flatsNow(org), marketNow(org), statsNow(org)]);
  const listings = [
    ...rooms.map(r => ({ ...r, listing: 'room' })),
    ...flats.map(f => ({ ...f, listing: 'flat' })),
    ...homes.map(h => ({ ...h, listing: 'home' })),
    ...market,
  ];
  const base = saka.search(listings, q, lang, { stats });
  const history = Array.isArray(req.body?.history) ? req.body.history : [];
  const out = (q && (await saka.withClaude(listings, q, lang, history, base))) || base;
  res.json({
    reply: out.reply, filters: out.filters, relaxed: out.relaxed, more: out.more, ai: !!out.ai,
    guide: out.guide || null, offerRequest: !!out.offerRequest,
    results: out.results.map(l => ({ ...l, type: saka.typeOf(l)[0] })),
  });
}));

// ── Enquiries → Leasing (status Lead, source Website) ──
const TYPES = {
  rent: 'Rent a home', shared: 'Shared living', stay: 'Holiday stay', owner: 'Owner — rental estimate',
  buy: 'Buy', offplan: 'Buy off-plan', sukna: 'Sukna request — find it for me', contact: 'Contact form', careers: 'Careers',
};
const hits = new Map();
function tooMany(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter(t => now - t < 3600e3);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return list.length > 12;
}
const clip = (v, n = 200) => (v === undefined || v === null || v === '' ? null : String(v).trim().slice(0, n));

router.post('/leads', ah(async (req, res) => {
  const b = req.body || {};
  if (b.website) return res.json({ ok: true }); // honeypot field filled by bots
  if (tooMany(req.ip)) throw new HttpError(429, 'Too many requests, please try again later or message us on WhatsApp');
  const type = TYPES[b.type] ? b.type : 'contact';
  const name = clip(b.name, 120);
  const phone = clip(b.phone, 40);
  if (!name || name.length < 2) throw new HttpError(422, 'Please tell us your name');
  if (!phone || phone.replace(/\D/g, '').length < 7) throw new HttpError(422, 'Please add a phone or WhatsApp number');
  const d = b.details && typeof b.details === 'object' ? b.details : {};
  const lines = Object.entries(d).filter(([, v]) => v !== '' && v != null).slice(0, 20).map(([k, v]) => `${k}: ${clip(v, 300)}`);
  const notes = [`Website enquiry — ${TYPES[type]}`, ...lines, clip(b.message, 2000) && `Message: ${clip(b.message, 2000)}`, clip(b.page, 200) && `Page: ${clip(b.page, 200)}`, b.lang === 'ar' && 'Language: Arabic']
    .filter(Boolean).join('\n');
  const id = await orgId();
  const months = Number(d.months) || null;
  const data = {
    orgId: id, status: 'LEAD', source: 'Website', clientName: name, clientPhone: phone, clientEmail: clip(b.email, 120),
    contractType: d.term === 'yearly' || ['owner', 'buy', 'offplan'].includes(type) || (type === 'sukna' && (d.purpose === 'buy' || Number(d.budget) >= 20000)) ? 'YEARLY' : 'SHORT_TERM',
    property: clip(d.building || d.property || d.home, 120), area: clip(d.area, 80), unitType: clip(d.unitType || d.room, 60),
    rent: Number(d.budget) && Number(d.budget) < 1e7 ? Number(d.budget) : null, months: months && months > 0 && months < 13 ? months : null,
    moveIn: d.moveIn && !Number.isNaN(new Date(d.moveIn).getTime()) ? new Date(d.moveIn) : null,
    followUpAt: new Date(), notes,
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    const last = await prisma.leasingDeal.findFirst({ where: { orgId: id }, orderBy: { number: 'desc' }, select: { number: true } });
    try {
      await prisma.leasingDeal.create({ data: { ...data, number: (last?.number || 0) + 1 } });
      return res.status(201).json({ ok: true });
    } catch (e) { if (e.code !== 'P2002') throw e; }
  }
  throw new HttpError(503, 'Please try again');
}));

module.exports = router;
