// backend/src/routes/market.js — Dubai market data for Sukna:
// price stats from Dubai Land Department open data, and listings the team sources beyond Sakanly's rooms.
const express = require('express');
const prisma = require('../db');
const { crudRouter } = require('../lib/crud');
const { ah, HttpError } = require('../middleware/errorHandler');
const market = require('../lib/market');
const { Prisma } = require('@prisma/client');

const router = express.Router();

// Upload a DLD / Dubai Pulse CSV (rent contracts or transactions) as the request body.
// The figures of that kind are replaced by the new ones.
router.post('/import', ah(async (req, res) => {
  const name = String(req.query.name || 'DLD open data').slice(0, 120);
  let result;
  try {
    result = await market.importCsv(req, { source: name });
  } catch (e) {
    throw new HttpError(e.status || 422, e.message);
  }
  const kinds = result.kind === 'rent' ? ['RENT'] : ['SALE_READY', 'SALE_OFFPLAN'];
  const org = req.user.orgId;
  await prisma.$transaction(async tx => {
    await tx.marketStat.deleteMany({ where: { orgId: org, kind: { in: kinds } } });
    for (let i = 0; i < result.stats.length; i += 1000) {
      await tx.marketStat.createMany({ data: result.stats.slice(i, i + 1000).map(s => ({ ...s, orgId: org })) });
    }
  }, { timeout: 120000 });
  const byKind = {};
  for (const s of result.stats) if (s.rooms === 'any') byKind[s.kind] = (byKind[s.kind] || 0) + s.count;
  market.bump();
  res.status(201).json({ file: result.kind, rowsRead: result.rows, rowsUsed: result.kept, groups: result.stats.length, contracts: byKind });
}));

router.get('/stats', ah(async (req, res) => {
  const where = { orgId: req.user.orgId };
  if (req.query.kind) where.kind = String(req.query.kind);
  if (req.query.q) {
    const known = market.areasFor(String(req.query.q)); // "JVC" → "al barsha south fourth"
    where.OR = [{ area: { contains: market.normText(req.query.q) } }, { areaLabel: { contains: String(req.query.q), mode: 'insensitive' } }, ...(known.length ? [{ area: { in: known } }] : [])];
  }
  if (req.query.rooms) where.rooms = String(req.query.rooms);
  const rows = await prisma.marketStat.findMany({ where, orderBy: [{ count: 'desc' }], take: Math.min(Number(req.query.take) || 300, 1000) });
  const summary = await prisma.marketStat.groupBy({ by: ['kind'], where: { orgId: req.user.orgId, rooms: 'any' }, _sum: { count: true }, _max: { toDate: true, importedAt: true } });
  res.json({ rows, summary });
}));

const listings = crudRouter({
  model: 'marketListing',
  spec: {
    purpose: 'enum', offPlan: 'bool', type: { type: 'string', required: true }, bedrooms: 'int', bathrooms: 'int',
    area: { type: 'string', required: true }, building: 'string', developer: 'string',
    price: { type: 'number', required: true }, pricePeriod: 'string', cheques: 'int', sizeSqft: 'number', furnished: 'bool',
    handover: 'string', paymentPlan: 'string', title: 'string', description: 'string', photoUrls: 'json',
    availableFrom: 'date', source: 'string', contactName: 'string', contactPhone: 'string',
    onWebsite: 'bool', active: 'bool', expiresAt: 'date', notes: 'string',
  },
  filters: ['purpose', 'type'],
  search: ['area', 'building', 'developer', 'title', 'source'],
  orderBy: { updatedAt: 'desc' },
  beforeSave: async data => {
    if (data.price !== undefined && !(data.price > 0)) throw new HttpError(422, 'Price must be more than 0');
    if (data.pricePeriod && !['YEAR', 'MONTH', 'NIGHT', 'TOTAL'].includes(data.pricePeriod)) throw new HttpError(422, 'Price period must be YEAR, MONTH, NIGHT or TOTAL');
    if (data.photoUrls === null) data.photoUrls = Prisma.DbNull;
    else if (data.photoUrls !== undefined) {
      const list = Array.isArray(data.photoUrls) ? data.photoUrls : String(data.photoUrls).split(/\s+|,/);
      data.photoUrls = list.map(s => String(s).trim()).filter(u => /^https:\/\/\S+$/.test(u)).slice(0, 20);
    }
    if (data.purpose === 'SALE' && !data.pricePeriod) data.pricePeriod = 'TOTAL';
    return data;
  },
});
router.use('/listings', listings);

module.exports = router;
