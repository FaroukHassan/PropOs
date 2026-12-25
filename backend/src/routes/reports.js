// backend/src/routes/reports.js — dashboard and monthly reports
const express = require('express');
const prisma = require('../db');
const { ah, HttpError } = require('../middleware/errorHandler');
const { monthRange, lastMonths, startOfDay, addDays, nightsWithin, monthKey, periodFrom, previousPeriod } = require('../lib/dates');
const { unitScope, unitWhere, isScoped } = require('../lib/scope');

const sum = (rows, f = r => r.amount) => rows.reduce((s, r) => s + (f(r) || 0), 0);
const round = n => Math.round(n * 100) / 100;

// Monthly leases that owe rent for the month, with what has been collected against them
// The rent a tenancy owed for a month: rent changes apply from their month on
function rentFor(l, key) {
  const changes = Array.isArray(l.rentChanges) ? [...l.rentChanges].sort((a, b) => a.from.localeCompare(b.from)) : [];
  if (!changes.length) return l.rent;
  let rent = changes[0].previous ?? l.rent;
  for (const c of changes) if (c.from <= key) rent = c.rent;
  return rent;
}

async function rentCollection(orgId, key, q = {}) {
  const { start, end } = monthRange(key);
  const leases = await prisma.lease.findMany({
    where: {
      orgId, ...unitScope(q), rentPeriod: 'MONTHLY', startDate: { lt: end },
      OR: [{ endDate: null }, { endDate: { gte: start } }],
      status: { in: ['ACTIVE', 'NOTICE', 'ENDED'] },
    },
    include: { tenant: true, space: true, unit: { include: { building: true } } },
  });
  const paid = await prisma.transaction.groupBy({
    by: ['leaseId'],
    where: { orgId, category: 'RENT', periodMonth: key, leaseId: { in: leases.map(l => l.id) } },
    _sum: { amount: true },
  });
  const paidBy = Object.fromEntries(paid.map(p => [p.leaseId, p._sum.amount]));
  const today = startOfDay();
  return leases
    // an ended lease only owes for months it was active in at least partly
    .filter(l => l.status !== 'ENDED' || (l.endDate && l.endDate >= start))
    .map(l => {
      const collected = paidBy[l.id] || 0;
      const due = rentFor(l, key);
      // never due before the tenant moved in
      const nominal = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), l.dueDay));
      const dueDate = l.startDate > nominal ? l.startDate : nominal;
      const balance = round(due - collected);
      const status = balance <= 0 ? 'PAID' : collected > 0 ? 'PARTIAL' : dueDate < today ? 'OVERDUE' : 'DUE';
      return {
        month: key, leaseId: l.id, tenantId: l.tenantId, tenant: l.tenant.name, phone: l.tenant.phone,
        building: l.unit.building.name, unit: l.unit.number, unitId: l.unitId, space: l.space?.code || null,
        due, collected, balance: Math.max(balance, 0), dueDate, status,
      };
    })
    .sort((a, b) => a.building.localeCompare(b.building) || a.unit.localeCompare(b.unit, undefined, { numeric: true }) || String(a.space).localeCompare(String(b.space), undefined, { numeric: true }));
}

// Holiday-home occupancy and revenue earned within a month (pro-rated by night)
// Every monthly rent instalment due inside a period (whole months, a quarter, a year or any dates)
async function rentCollectionFor(orgId, period, q = {}) {
  const perMonth = await Promise.all(period.keys.slice(-36).map(k => rentCollection(orgId, k, q)));
  return perMonth.flat().filter(r => r.dueDate >= period.start && r.dueDate < period.end);
}

async function holidayStats(orgId, { start, end }, q = {}) {
  // Each bookable thing counts once: a holiday flat, or each partition of a partitioned holiday flat
  const homes = await prisma.unit.findMany({ where: { orgId, ...unitWhere(q), mode: 'HOLIDAY', active: true }, include: { _count: { select: { spaces: true } } } });
  const units = homes.reduce((n, u) => n + (u._count.spaces || 1), 0);
  const bookings = await prisma.booking.findMany({
    where: { orgId, ...unitScope(q), status: { notIn: ['CANCELLED', 'INQUIRY'] }, checkIn: { lt: end }, checkOut: { gt: start } },
  });
  const daysInMonth = Math.round((end - start) / 86400000); // days in the period
  let bookedNights = 0, revenue = 0;
  for (const b of bookings) {
    const n = nightsWithin(b.checkIn, b.checkOut, start, end);
    const total = Math.max(1, Math.round((b.checkOut - b.checkIn) / 86400000));
    bookedNights += n;
    revenue += ((b.totalAmount - b.channelFee) * n) / total;
  }
  // a holiday home let to a monthly tenant is occupied too (nights not already covered by a booking)
  const nightlyNights = bookedNights;
  const leases = await prisma.lease.findMany({
    where: { orgId, AND: [unitScope(q), { unit: { is: { mode: 'HOLIDAY', active: true } } }], status: { in: ['ACTIVE', 'NOTICE', 'ENDED'] }, startDate: { lt: end }, OR: [{ endDate: null }, { endDate: { gte: start } }] },
    select: { unitId: true, spaceId: true, startDate: true, endDate: true, status: true },
  });
  let leasedNights = 0;
  for (const l of leases) {
    const to = l.endDate ? addDays(startOfDay(l.endDate), 1) : end;
    if (l.status === 'ENDED' && !l.endDate) continue;
    const mine = bookings.filter(b => b.unitId === l.unitId && (!l.spaceId || !b.spaceId || b.spaceId === l.spaceId));
    let n = nightsWithin(l.startDate, to, start, end);
    for (const b of mine) n -= nightsWithin(b.checkIn < l.startDate ? l.startDate : b.checkIn, b.checkOut > to ? to : b.checkOut, start, end);
    leasedNights += Math.max(0, n);
  }
  bookedNights = Math.min(bookedNights + leasedNights, units * daysInMonth);
  const available = units * daysInMonth;
  return {
    units, bookings: bookings.length, bookedNights, leasedNights, availableNights: available,
    occupancy: available ? bookedNights / available : 0,
    adr: nightlyNights ? Math.round(revenue / nightlyNights) : 0, netRevenue: round(revenue),
  };
}

const router = express.Router();

// ─── Dashboard ───────────────────────────────────────────────────────────────
router.get('/dashboard', ah(async (req, res) => {
  const orgId = req.user.orgId;
  const period = periodFrom(req.query, HttpError);
  const { start, end } = period;
  const prev = previousPeriod(period);
  const today = startOfDay();
  const in14 = addDays(today, 14);
  // trend: the period's own months when it spans 3+, otherwise the 6 months up to it
  const months = period.keys.length >= 3 ? period.keys.slice(-24) : lastMonths(6, period.keys[period.keys.length - 1]);
  const sixStart = monthRange(months[0]).start;
  const trendEnd = monthRange(months[months.length - 1]).end;
  const q = req.query, scope = unitScope(q);

  const [monthTx, prevTx, trendTx, spaces, collection, holiday, chequesDue, bounced, openMaint, arrivals, departures] = await Promise.all([
    prisma.transaction.findMany({ where: { orgId, ...scope, date: { gte: start, lt: end } }, select: { type: true, category: true, amount: true } }),
    prisma.transaction.groupBy({ by: ['type'], where: { orgId, ...scope, date: { gte: prev.start, lt: prev.end } }, _sum: { amount: true } }),
    prisma.transaction.findMany({ where: { orgId, ...scope, date: { gte: sixStart, lt: trendEnd } }, select: { type: true, amount: true, date: true } }),
    prisma.space.groupBy({ by: ['status'], where: { orgId, unit: { active: true, ...unitWhere(q) } }, _count: true }),
    rentCollectionFor(orgId, period, q),
    holidayStats(orgId, period, q),
    prisma.cheque.findMany({
      where: {
        orgId, ...scope,
        OR: [
          { status: 'PENDING', dueDate: { lte: in14 } },
          { status: 'POSTPONED', OR: [{ postponedTo: { lte: in14 } }, { postponedTo: null, dueDate: { lte: in14 } }] },
        ],
      },
      include: { unit: { include: { building: true } } }, orderBy: { dueDate: 'asc' }, take: 10,
    }),
    prisma.cheque.groupBy({ by: ['status'], where: { orgId, ...scope, status: { in: ['BOUNCED', 'POSTPONED'] } }, _count: true }),
    prisma.maintenanceRequest.findMany({
      where: { orgId, ...scope, status: { not: 'RESOLVED' } }, include: { unit: { include: { building: true } } },
      orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }], take: 6,
    }),
    prisma.booking.findMany({
      where: { orgId, ...scope, status: { in: ['CONFIRMED'] }, checkIn: { gte: today, lt: addDays(today, 7) } },
      include: { unit: { include: { building: true } } }, orderBy: { checkIn: 'asc' },
    }),
    prisma.booking.findMany({
      where: { orgId, ...scope, status: { in: ['CHECKED_IN', 'CONFIRMED'] }, checkOut: { gte: today, lt: addDays(today, 7) } },
      include: { unit: { include: { building: true } } }, orderBy: { checkOut: 'asc' },
    }),
  ]);

  const spaceCount = Object.fromEntries(spaces.map(s => [s.status, s._count]));
  const totalSpaces = sum(spaces, s => s._count);
  const income = sum(monthTx.filter(t => t.type === 'INCOME'));
  const expenses = sum(monthTx.filter(t => t.type === 'EXPENSE'));
  const rentDue = sum(collection, c => c.due);
  const rentCollected = sum(collection, c => Math.min(c.collected, c.due));

  const pIn = prevTx.find(t => t.type === 'INCOME')?._sum.amount || 0;
  const pOut = prevTx.find(t => t.type === 'EXPENSE')?._sum.amount || 0;
  res.json({
    from: start, to: addDays(end, -1), days: period.days,
    money: { income: round(income), expenses: round(expenses), net: round(income - expenses) },
    previous: { from: prev.start, to: addDays(prev.end, -1), income: round(pIn), expenses: round(pOut), net: round(pIn - pOut) },
    partitions: {
      total: totalSpaces, occupied: spaceCount.OCCUPIED || 0, available: spaceCount.AVAILABLE || 0,
      reserved: spaceCount.RESERVED || 0, notReady: spaceCount.NOT_READY || 0,
      occupancy: totalSpaces ? (spaceCount.OCCUPIED || 0) / totalSpaces : 0,
    },
    rent: {
      due: round(rentDue), collected: round(rentCollected), outstanding: round(rentDue - rentCollected),
      rate: rentDue ? rentCollected / rentDue : 0,
      // overdue first, then biggest balance
      unpaid: collection.filter(c => c.status !== 'PAID').sort((a, b) => (b.status === 'OVERDUE') - (a.status === 'OVERDUE') || b.balance - a.balance).slice(0, 8),
    },
    holiday,
    cheques: {
      dueSoon: chequesDue,
      bounced: bounced.find(b => b.status === 'BOUNCED')?._count || 0,
      postponed: bounced.find(b => b.status === 'POSTPONED')?._count || 0,
    },
    maintenance: openMaint,
    arrivals, departures,
    trend: months.map(m => {
      const { start: s, end: e } = monthRange(m);
      const rows = trendTx.filter(t => t.date >= s && t.date < e);
      const inc = sum(rows.filter(t => t.type === 'INCOME'));
      const exp = sum(rows.filter(t => t.type === 'EXPENSE'));
      return { month: m, income: round(inc), expenses: round(exp), net: round(inc - exp) };
    }),
  });
}));

// ─── Reports ─────────────────────────────────────────────────────────────────
// Rent due in a period: ?month=2026-11, or ?from=…&to=… (a quarter, a year, any dates).
// Can be narrowed to an apartment or building with the app-wide filter.
router.get('/reports/rent-collection', ah(async (req, res) => {
  const period = periodFrom(req.query, HttpError);
  const rows = await rentCollectionFor(req.user.orgId, period, req.query);
  const key = period.keys.length === 1 && !req.query.from ? period.keys[0] : null;
  const { from = null, to = null } = req.query;
  res.json({
    month: key, from: from || null, to: to || null, rows,
    totals: { due: round(sum(rows, r => r.due)), collected: round(sum(rows, r => r.collected)), outstanding: round(sum(rows, r => r.balance)) },
  });
}));

router.get('/reports/pnl', ah(async (req, res) => {
  const { start, end } = periodFrom(req.query, HttpError);
  const key = req.query.month || null;
  const rows = await prisma.transaction.groupBy({
    by: ['type', 'category'], where: { orgId: req.user.orgId, ...unitScope(req.query), date: { gte: start, lt: end } }, _sum: { amount: true },
  });
  const pick = t => rows.filter(r => r.type === t).map(r => ({ category: r.category, total: round(r._sum.amount) })).sort((a, b) => b.total - a.total);
  const income = pick('INCOME'), expenses = pick('EXPENSE');
  const ti = sum(income, r => r.total), te = sum(expenses, r => r.total);
  res.json({ month: key, income, expenses, totalIncome: round(ti), totalExpenses: round(te), net: round(ti - te), margin: ti ? (ti - te) / ti : null });
}));

// Profit per apartment, like the "Revenue by Apartment" sheet but with costs too
router.get('/reports/units', ah(async (req, res) => {
  const { start, end } = periodFrom(req.query, HttpError);
  const key = req.query.month || null;
  const orgId = req.user.orgId;
  const [units, grouped] = await Promise.all([
    prisma.unit.findMany({ where: { orgId, ...unitWhere(req.query) }, include: { building: true, landlord: true, _count: { select: { spaces: true } } } }),
    prisma.transaction.groupBy({ by: ['unitId', 'type', 'category'], where: { orgId, ...unitScope(req.query), date: { gte: start, lt: end } }, _sum: { amount: true } }),
  ]);
  const rows = units.map(u => {
    const mine = grouped.filter(g => g.unitId === u.id);
    const income = sum(mine.filter(g => g.type === 'INCOME'), g => g._sum.amount);
    const expenses = sum(mine.filter(g => g.type === 'EXPENSE'), g => g._sum.amount);
    const landlordRent = sum(mine.filter(g => g.category === 'RENT_PAID'), g => g._sum.amount);
    const dewa = sum(mine.filter(g => g.category === 'DEWA'), g => g._sum.amount);
    return {
      unitId: u.id, building: u.building.name, unit: u.number, mode: u.mode, arrangement: u.arrangement,
      landlord: u.landlord?.name || null, spaces: u._count.spaces,
      income: round(income), landlordRent: round(landlordRent), dewa: round(dewa),
      otherExpenses: round(expenses - landlordRent - dewa), expenses: round(expenses), net: round(income - expenses),
    };
  }).sort((a, b) => b.net - a.net);
  // company overheads aren't tied to an apartment, so they drop out when filtering by one
  const unassigned = isScoped(req.query) ? [] : grouped.filter(g => !g.unitId);
  const overheadIncome = sum(unassigned.filter(g => g.type === 'INCOME'), g => g._sum.amount);
  const overheads = sum(unassigned.filter(g => g.type === 'EXPENSE'), g => g._sum.amount);
  const unitsNet = sum(rows, r => r.net);
  res.json({
    month: key, rows,
    overheads: {
      income: round(overheadIncome), expenses: round(overheads),
      byCategory: unassigned.filter(g => g.type === 'EXPENSE').map(g => ({ category: g.category, total: round(g._sum.amount) })).sort((a, b) => b.total - a.total),
    },
    totals: { unitsNet: round(unitsNet), companyNet: round(unitsNet + overheadIncome - overheads) },
  });
}));

// Monthly statement for a landlord/owner
router.get('/reports/owner-statement', ah(async (req, res) => {
  const orgId = req.user.orgId;
  const { start, end } = periodFrom(req.query, HttpError);
  const key = req.query.month || null;
  const landlord = await prisma.landlord.findFirst({
    where: { id: req.query.landlordId, orgId }, include: { units: { include: { building: true } } },
  });
  if (!landlord) throw new HttpError(404, 'Landlord not found');
  const unitIds = landlord.units.map(u => u.id);
  const [tx, cheques] = await Promise.all([
    prisma.transaction.findMany({
      where: { orgId, date: { gte: start, lt: end }, OR: [{ unitId: { in: unitIds } }, { landlordId: landlord.id }] },
      include: { space: true }, orderBy: { date: 'asc' },
    }),
    prisma.cheque.findMany({ where: { orgId, landlordId: landlord.id }, include: { unit: true }, orderBy: { dueDate: 'asc' } }),
  ]);

  const units = landlord.units.map(u => {
    const mine = tx.filter(t => t.unitId === u.id);
    const income = sum(mine.filter(t => t.type === 'INCOME'));
    const expenses = sum(mine.filter(t => t.type === 'EXPENSE' && !['RENT_PAID', 'OWNER_PAYOUT'].includes(t.category)));
    const paidToLandlord = sum(mine.filter(t => ['RENT_PAID', 'OWNER_PAYOUT'].includes(t.category)));
    const base = {
      unitId: u.id, building: u.building.name, unit: u.number, arrangement: u.arrangement,
      income: round(income), expenses: round(expenses), paidToLandlord: round(paidToLandlord),
      lines: mine.map(t => ({ date: t.date, type: t.type, category: t.category, description: t.description, space: t.space?.code, amount: t.amount })),
    };
    if (u.arrangement === 'MANAGEMENT') {
      const fee = (income * (u.managementFee || 0)) / 100;
      return { ...base, feePct: u.managementFee || 0, fee: round(fee), ownerShare: round(income - expenses - fee) };
    }
    return { ...base, annualRent: u.landlordRent || 0, monthlyRent: round((u.landlordRent || 0) / 12) };
  });
  const managed = units.filter(u => u.arrangement === 'MANAGEMENT');
  const ownerShare = sum(managed, u => u.ownerShare);
  const paid = sum(managed, u => u.paidToLandlord) + sum(tx.filter(t => !t.unitId && t.landlordId && t.category === 'OWNER_PAYOUT'));
  res.json({
    month: key, landlord: { id: landlord.id, name: landlord.name, phone: landlord.phone, email: landlord.email },
    units,
    totals: {
      income: round(sum(units, u => u.income)), expenses: round(sum(units, u => u.expenses)),
      fees: round(sum(managed, u => u.fee)), ownerShare: round(ownerShare), paidOut: round(paid),
      balanceDue: round(ownerShare - paid),
      masterLeaseRentPaid: round(sum(units.filter(u => u.arrangement === 'MASTER_LEASE'), u => u.paidToLandlord)),
    },
    cheques,
  });
}));

module.exports = router;
module.exports.rentCollection = rentCollection; // reused by Financial insights
module.exports.rentFor = rentFor;
