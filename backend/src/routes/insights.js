// backend/src/routes/insights.js — Financial insights: what's coming, who to chase,
// whether to take a new apartment, and where room prices are off.
// Mounted at /api/reports/insights, so it follows the Reports access level.
const express = require('express');
const prisma = require('../db');
const { ah } = require('../middleware/errorHandler');
const { monthKey, monthRange, lastMonths, startOfDay, addDays } = require('../lib/dates');
const { unitScope, unitWhere, isScoped } = require('../lib/scope');
const { rentCollection, rentFor } = require('./reports');
const I = require('../lib/insights');

const { round } = I;
const sum = (rows, f = r => r.amount) => rows.reduce((s, r) => s + (f(r) || 0), 0);
const shiftKey = (key, n) => { const { start } = monthRange(key); return monthKey(new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + n, 1))); };
const dayIn = (key, day) => {
  const { start, end } = monthRange(key);
  const last = new Date(end.getTime() - 86400000).getUTCDate();
  return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), Math.min(Math.max(1, day), last)));
};
const unitLabel = u => (u ? `${u.building?.name ? `${u.building.name} ` : ''}${u.number}` : null);
const chequeDate = c => (c.status === 'POSTPONED' && c.postponedTo ? c.postponedTo : c.dueDate);

// The last three finished months, oldest first
const history = (today = startOfDay()) => lastMonths(3, shiftKey(monthKey(today), -1));

// Share of rent due that actually came in, over the last three finished months
async function collectionRate(orgId, q) {
  const rows = (await Promise.all(history().map(k => rentCollection(orgId, k, q)))).flat();
  const due = sum(rows, r => r.due);
  if (!due) return { rate: 0.9, measured: false };
  return { rate: I.clamp(sum(rows, r => Math.min(r.collected, r.due)) / due, 0.5, 1), measured: true };
}

// Average monthly amount per category over the last three finished months
async function monthlyAverages(orgId, q, type, categories) {
  const keys = history();
  const grouped = await prisma.transaction.groupBy({
    by: ['category'],
    where: { orgId, ...unitScope(q), type, category: { in: categories }, date: { gte: monthRange(keys[0]).start, lt: monthRange(keys[2]).end } },
    _sum: { amount: true },
  });
  return Object.fromEntries(grouped.map(g => [g.category, round((g._sum.amount || 0) / keys.length)]));
}

// ─── Cash flow forecast ─────────────────────────────────────────────────────
// Every expected money movement from today to the end of the horizon, in date order,
// with a running balance. Without an opening balance the running figure is "net from today",
// so its lowest point is the cash that must already be in the bank.
async function forecast(orgId, q = {}, { months = 3, opening = null, rate: rateOverride = null } = {}) {
  const today = startOfDay();
  const current = monthKey(today);
  const keys = Array.from({ length: months }, (_, i) => shiftKey(current, i));
  const horizonEnd = monthRange(keys[keys.length - 1]).end;
  const scope = unitScope(q);

  const [measuredRate, recurring, otherIncome, spentThisMonth, leases, chequesOut, chequesIn, masterUnits] = await Promise.all([
    collectionRate(orgId, q),
    monthlyAverages(orgId, q, 'EXPENSE', I.RECURRING_EXPENSES),
    monthlyAverages(orgId, q, 'INCOME', I.OTHER_INCOME),
    prisma.transaction.groupBy({ by: ['category'], where: { orgId, ...scope, date: { gte: monthRange(current).start, lt: monthRange(current).end } }, _sum: { amount: true } }),
    prisma.lease.findMany({
      where: { orgId, ...scope, rentPeriod: 'MONTHLY', status: { in: ['ACTIVE', 'NOTICE'] }, startDate: { lt: horizonEnd }, OR: [{ endDate: null }, { endDate: { gte: monthRange(keys[1] || current).start } }] },
      include: { tenant: true, space: true, unit: { include: { building: true } } },
    }),
    prisma.cheque.findMany({ where: { orgId, ...scope, direction: 'OUT', status: { in: ['PENDING', 'POSTPONED'] } }, include: { unit: { include: { building: true } } } }),
    prisma.cheque.findMany({ where: { orgId, ...scope, direction: 'IN', status: { in: ['PENDING', 'POSTPONED'] } }, include: { unit: { include: { building: true } } } }),
    prisma.unit.findMany({ where: { orgId, ...unitWhere(q), active: true, arrangement: 'MASTER_LEASE', landlordRent: { gt: 0 } }, include: { building: true } }),
  ]);
  const measured = measuredRate.measured;
  const rate = rateOverride ?? measuredRate.rate;
  const spent = Object.fromEntries(spentThisMonth.map(g => [g.category, g._sum.amount || 0]));
  const events = [];

  // Rent: what's still owed this month, then every monthly tenancy's rent in the months ahead
  const thisMonth = await rentCollection(orgId, current, q);
  for (const r of thisMonth.filter(r => r.balance > 0)) {
    const late = r.dueDate < today;
    events.push({
      date: late ? addDays(today, 3) : r.dueDate, kind: 'RENT', amount: r.balance * rate, contracted: r.balance,
      label: `${r.tenant}${r.space ? ` · ${r.space}` : ''}`, unit: `${r.building} ${r.unit}`, overdue: late, month: current,
    });
  }
  for (const key of keys.slice(1)) {
    const { start, end } = monthRange(key);
    for (const l of leases) {
      if (l.startDate >= end || (l.endDate && l.endDate < start)) continue;
      let date = dayIn(key, l.dueDay);
      if (l.startDate > date) date = startOfDay(l.startDate);
      if (l.endDate && l.endDate < date) continue;
      const rent = rentFor(l, key);
      events.push({ date, kind: 'RENT', amount: rent * rate, contracted: rent, label: `${l.tenant.name}${l.space ? ` · ${l.space.code}` : ''}`, unit: unitLabel(l.unit), month: key });
    }
  }

  // Cheques: landlord cheques going out, tenant cheques coming in (overdue ones land today)
  const inHorizon = c => chequeDate(c) < horizonEnd;
  for (const c of chequesOut.filter(inHorizon)) {
    const d = chequeDate(c), overdue = d < today;
    events.push({ date: overdue ? today : startOfDay(d), kind: 'CHEQUE_OUT', amount: -c.amount, label: c.partyName || c.number, number: c.number, party: c.partyName, unit: unitLabel(c.unit), overdue, chequeId: c.id });
  }
  // a tenant cheque for a monthly tenancy is that tenancy's rent, which is already counted above
  const monthlyLeaseIds = new Set(leases.map(l => l.id));
  for (const c of chequesIn.filter(inHorizon).filter(c => !c.leaseId || !monthlyLeaseIds.has(c.leaseId))) {
    const d = chequeDate(c), overdue = d < today;
    events.push({ date: overdue ? today : startOfDay(d), kind: 'CHEQUE_IN', amount: c.amount, label: c.partyName || c.number, number: c.number, unit: unitLabel(c.unit), overdue, chequeId: c.id });
  }

  // Landlord rent for leased flats with no future cheques entered: estimate it monthly
  const withCheques = new Set(chequesOut.filter(c => chequeDate(c) >= today).map(c => c.unitId));
  const estimatedUnits = masterUnits.filter(u => !withCheques.has(u.id));
  for (const u of estimatedUnits) for (const key of keys.slice(1)) {
    events.push({ date: dayIn(key, 1), kind: 'LANDLORD_ESTIMATE', amount: -(u.landlordRent / 12), label: unitLabel(u), unit: unitLabel(u), estimated: true, month: key });
  }

  // Running costs and other income at their usual monthly level (this month: only what hasn't happened yet)
  const company = !isScoped(q);
  for (const key of keys) {
    const first = key === current;
    for (const [cat, avg] of Object.entries(recurring)) {
      if (cat === 'SALARIES' && !company) continue;
      const amount = first ? Math.max(0, avg - (spent[cat] || 0)) : avg;
      if (amount < 1) continue;
      let date = dayIn(key, cat === 'SALARIES' ? 28 : 15);
      if (first && date < today) date = today;
      events.push({ date, kind: 'EXPENSE', category: cat, amount: -amount, label: cat, estimated: true, month: key });
    }
    for (const [cat, avg] of Object.entries(otherIncome)) {
      const amount = first ? Math.max(0, avg - (spent[cat] || 0)) : avg;
      if (amount < 1) continue;
      let date = dayIn(key, 20);
      if (first && date < today) date = today;
      events.push({ date, kind: 'OTHER_INCOME', category: cat, amount, label: cat, estimated: true, month: key });
    }
  }

  const run = I.runningBalance(events, opening ?? 0);
  const byMonth = keys.map(key => {
    const { start, end } = monthRange(key);
    const rows = run.events.filter(e => e.date >= start && e.date < end);
    const pick = kind => round(sum(rows.filter(e => e.kind === kind)));
    const inflow = round(sum(rows.filter(e => e.amount > 0))), outflow = round(-sum(rows.filter(e => e.amount < 0)));
    return {
      month: key, inflow, outflow, net: round(inflow - outflow),
      rent: pick('RENT'), rentContracted: round(sum(rows.filter(e => e.kind === 'RENT'), e => e.contracted)),
      chequesIn: pick('CHEQUE_IN'), otherIncome: pick('OTHER_INCOME'),
      landlord: round(-pick('CHEQUE_OUT')), landlordEstimated: round(-pick('LANDLORD_ESTIMATE')), running: round(-pick('EXPENSE')),
      closing: rows.length ? rows[rows.length - 1].balance : null,
    };
  });
  return {
    asOf: today, months: byMonth, events: run.events,
    opening, closing: run.closing, lowest: run.min, lowestDate: run.minDate,
    cashNeeded: opening === null ? Math.max(0, round(-run.min)) : null,
    // with a bank balance: cheques it can't cover. Without one: the cash each cheque needs on hand today
    shortfalls: opening === null ? [] : I.shortfalls(run.events),
    needs: opening === null ? I.shortfalls(run.events) : [],
    collectionRate: rate, collectionMeasured: measured, measuredRate: measuredRate.rate, rateOverridden: rateOverride !== null,
    estimatedLandlordUnits: estimatedUnits.map(unitLabel),
    averages: { expenses: recurring, otherIncome },
  };
}

// ─── Collections: who owes, how risky, who to call ─────────────────────────
async function collections(orgId, q = {}) {
  const today = startOfDay();
  const keys = lastMonths(6);
  const rows = (await Promise.all(keys.map(k => rentCollection(orgId, k, q)))).flat();
  const leaseIds = [...new Set(rows.map(r => r.leaseId))];
  const [leases, payments] = await Promise.all([
    prisma.lease.findMany({ where: { id: { in: leaseIds } }, select: { id: true, rent: true, depositPaid: true, status: true, endDate: true, dueDay: true } }),
    prisma.transaction.findMany({ where: { orgId, category: 'RENT', leaseId: { in: leaseIds }, periodMonth: { in: keys } }, select: { leaseId: true, periodMonth: true, date: true }, orderBy: { date: 'asc' } }),
  ]);
  const leaseBy = Object.fromEntries(leases.map(l => [l.id, l]));
  const firstPaid = {};
  for (const p of payments) { const k = `${p.leaseId}|${p.periodMonth}`; if (!firstPaid[k]) firstPaid[k] = p.date; }

  const byLease = {};
  for (const r of rows) (byLease[r.leaseId] ||= []).push(r);
  const out = [], likelyLate = [];
  for (const [leaseId, mine] of Object.entries(byLease)) {
    const l = leaseBy[leaseId] || {};
    const owed = mine.filter(r => r.balance > 0 && r.dueDate < today);
    const outstanding = round(sum(owed, r => r.balance));
    const oldest = owed.length ? owed.reduce((a, b) => (a.dueDate < b.dueDate ? a : b)).dueDate : null;
    const daysLate = oldest ? I.daysBetween(oldest, today) : 0;
    const lateness = mine.map(r => firstPaid[`${leaseId}|${r.month}`] ? I.daysBetween(r.dueDate, firstPaid[`${leaseId}|${r.month}`]) : null).filter(v => v !== null);
    const avgLate = lateness.length ? sum(lateness, v => v) / lateness.length : 0;
    const latest = mine[mine.length - 1];
    const risk = I.riskScore({ outstanding, monthlyRent: latest.due || l.rent, daysLate, avgLate, depositPaid: l.depositPaid || 0 });
    const base = {
      leaseId, tenantId: latest.tenantId, tenant: latest.tenant, phone: latest.phone, building: latest.building, unit: latest.unit, unitId: latest.unitId, space: latest.space,
      monthlyRent: latest.due, depositPaid: l.depositPaid || 0, leaseStatus: l.status || null, leaseEnds: l.endDate || null,
      outstanding, monthsOwed: owed.length, oldestDue: oldest, daysLate, avgLate: Math.round(avgLate), ...risk,
    };
    if (outstanding > 0) out.push(base);
    // nothing owed yet, but they usually pay late and this month's rent is still coming
    else if (avgLate >= 7 && latest.month === monthKey(today) && latest.balance > 0) likelyLate.push(base);
  }
  out.sort((a, b) => b.score - a.score || b.outstanding - a.outstanding);
  likelyLate.sort((a, b) => b.avgLate - a.avgLate);
  return {
    asOf: today, rows: out, likelyLate,
    totals: {
      outstanding: round(sum(out, r => r.outstanding)), tenants: out.length,
      high: out.filter(r => r.level === 'HIGH').length, highAmount: round(sum(out.filter(r => r.level === 'HIGH'), r => r.outstanding)),
      notCovered: round(sum(out, r => Math.max(0, r.outstanding - r.depositPaid))),
    },
  };
}

// ─── Portfolio benchmarks, used as defaults for the new-apartment check ────
async function benchmarks(orgId) {
  const keys = history();
  const from = monthRange(keys[0]).start, to = monthRange(keys[2]).end;
  const units = await prisma.unit.findMany({
    where: { orgId, active: true, mode: 'PARTITIONS' },
    include: { spaces: { include: { leases: { where: { status: { in: ['ACTIVE', 'NOTICE'] } }, select: { rent: true } } } } },
  });
  const ids = units.map(u => u.id);
  const grouped = ids.length ? await prisma.transaction.groupBy({ by: ['unitId', 'type', 'category'], where: { orgId, unitId: { in: ids }, date: { gte: from, lt: to } }, _sum: { amount: true } }) : [];
  const spaces = units.flatMap(u => u.spaces);
  const lettable = spaces.filter(s => s.status !== 'NOT_READY');
  const occupied = lettable.filter(s => s.status === 'OCCUPIED' || s.status === 'RESERVED');
  const leaseRents = spaces.flatMap(s => s.leases.map(l => l.rent));
  const costCats = ['DEWA', 'INTERNET', 'CLEANING', 'MAINTENANCE'];
  const costs = sum(grouped.filter(g => g.type === 'EXPENSE' && costCats.includes(g.category)), g => g._sum.amount);
  const net = sum(grouped, g => (g.type === 'INCOME' ? 1 : -1) * (g._sum.amount || 0));
  const withRent = units.filter(u => u.landlordRent > 0);
  return {
    units: units.length, rooms: spaces.length,
    occupancy: lettable.length ? occupied.length / lettable.length : 0.9,
    roomsPerUnit: units.length ? round(spaces.length / units.length) : 0,
    avgListRate: spaces.length ? round(sum(spaces, s => s.monthlyRate) / spaces.length) : 0,
    avgLeaseRent: leaseRents.length ? round(leaseRents.reduce((a, b) => a + b, 0) / leaseRents.length) : 0,
    monthlyCosts: units.length ? round(costs / units.length / keys.length) : 0,
    avgLandlordRent: withRent.length ? round(sum(withRent, u => u.landlordRent) / withRent.length) : 0,
    netPerRoom: spaces.length ? round(net / spaces.length / keys.length) : 0,
    months: keys,
  };
}

// ─── Pricing and occupancy per apartment and room ──────────────────────────
async function pricing(orgId, q = {}) {
  const today = startOfDay();
  const keys = history();
  const units = await prisma.unit.findMany({
    where: { orgId, ...unitWhere(q), active: true, mode: 'PARTITIONS' },
    include: { building: true, spaces: { include: { leases: { orderBy: { startDate: 'desc' }, select: { status: true, rent: true, startDate: true, endDate: true } } } } },
  });
  const ids = units.map(u => u.id);
  const costs = ids.length ? await prisma.transaction.groupBy({
    by: ['unitId'], where: { orgId, unitId: { in: ids }, type: 'EXPENSE', category: { in: ['DEWA', 'INTERNET', 'CLEANING', 'MAINTENANCE'] }, date: { gte: monthRange(keys[0]).start, lt: monthRange(keys[2]).end } }, _sum: { amount: true },
  }) : [];
  const costBy = Object.fromEntries(costs.map(c => [c.unitId, (c._sum.amount || 0) / keys.length]));

  const rooms = units.flatMap(u => u.spaces.map(s => {
    const current = s.leases.find(l => l.status === 'ACTIVE' || l.status === 'NOTICE');
    const lastEnd = s.leases.filter(l => l.endDate).map(l => l.endDate).sort((a, b) => b - a)[0];
    const vacant = ['AVAILABLE', 'NOT_READY'].includes(s.status);
    const since = vacant ? [lastEnd, s.availableFrom, s.createdAt].filter(Boolean).filter(d => d <= today).sort((a, b) => b - a)[0] || s.createdAt : null;
    return {
      spaceId: s.id, unitId: u.id, buildingId: u.buildingId, building: u.building.name, unit: u.number, code: s.code, kind: s.kind,
      status: s.status, monthlyRate: s.monthlyRate, leaseRent: current?.rent || null, vacantDays: since ? I.daysBetween(since, today) : 0,
    };
  }));
  // peers: same kind of room in the same building (or across the portfolio when the building has too few)
  const avg = arr => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
  const peersFor = r => {
    let pool = rooms.filter(x => x.kind === r.kind && x.buildingId === r.buildingId && x.spaceId !== r.spaceId);
    if (pool.length < 3) pool = rooms.filter(x => x.kind === r.kind && x.spaceId !== r.spaceId);
    return { rate: avg(pool.map(x => x.monthlyRate)), leaseRent: avg(pool.filter(x => x.leaseRent).map(x => x.leaseRent)) };
  };
  for (const r of rooms) {
    const peers = peersFor(r);
    r.peerRate = peers.rate === null ? null : round(peers.rate);
    r.peerLeaseRent = peers.leaseRent === null ? null : round(peers.leaseRent);
    r.advice = I.priceAdvice(r, peers);
  }

  const perUnit = units.map(u => {
    const mine = rooms.filter(r => r.unitId === u.id);
    const lettable = mine.filter(r => r.status !== 'NOT_READY');
    const occupied = mine.filter(r => r.status === 'OCCUPIED' || r.status === 'RESERVED');
    const vacant = mine.filter(r => ['AVAILABLE', 'NOT_READY'].includes(r.status));
    const potential = sum(mine, r => r.monthlyRate);
    const actual = sum(mine, r => r.leaseRent || 0);
    const landlord = (u.arrangement === 'MASTER_LEASE' ? u.landlordRent || 0 : 0) / 12;
    const running = costBy[u.id] || 0;
    const fixed = landlord + running;
    return {
      unitId: u.id, building: u.building.name, unit: u.number, rooms: mine.length, occupied: occupied.length, vacant: vacant.length,
      occupancy: lettable.length ? occupied.length / lettable.length : 0,
      potential: round(potential), actual: round(actual), lostPerMonth: round(sum(vacant, r => r.monthlyRate)),
      landlordMonthly: round(landlord), runningMonthly: round(running), marginNow: round(actual - fixed),
      breakEvenOccupancy: potential > 0 ? fixed / potential : null, losing: actual - fixed < 0,
      advice: mine.filter(r => r.advice).length,
    };
  }).sort((a, b) => a.marginNow - b.marginNow);

  const lettable = rooms.filter(r => r.status !== 'NOT_READY');
  return {
    asOf: today, units: perUnit,
    rooms: rooms.sort((a, b) => b.vacantDays - a.vacantDays),
    totals: {
      rooms: rooms.length, vacant: rooms.filter(r => ['AVAILABLE', 'NOT_READY'].includes(r.status)).length,
      occupancy: lettable.length ? lettable.filter(r => r.status === 'OCCUPIED' || r.status === 'RESERVED').length / lettable.length : 0,
      lostPerMonth: round(sum(perUnit, u => u.lostPerMonth)), losingUnits: perUnit.filter(u => u.losing).length,
      advice: rooms.filter(r => r.advice).length,
    },
  };
}

// ─── Apartments that lost money over the last three months ─────────────────
async function unitResults(orgId, q = {}) {
  const keys = history();
  const units = await prisma.unit.findMany({ where: { orgId, ...unitWhere(q), active: true }, include: { building: true } });
  const grouped = await prisma.transaction.groupBy({
    by: ['unitId', 'type'], where: { orgId, ...unitScope(q), unitId: { in: units.map(u => u.id) }, date: { gte: monthRange(keys[0]).start, lt: monthRange(keys[2]).end } }, _sum: { amount: true },
  });
  return units.map(u => {
    const inc = sum(grouped.filter(g => g.unitId === u.id && g.type === 'INCOME'), g => g._sum.amount);
    const exp = sum(grouped.filter(g => g.unitId === u.id && g.type === 'EXPENSE'), g => g._sum.amount);
    return { unitId: u.id, unit: unitLabel(u), income: round(inc), expenses: round(exp), net: round(inc - exp) };
  }).filter(r => r.income || r.expenses).sort((a, b) => a.net - b.net);
}

// ─── Decisions: the short list of what to do now ───────────────────────────
async function decisions(orgId, q = {}, opts = {}) {
  const [cash, coll, price, results] = await Promise.all([forecast(orgId, q, opts), collections(orgId, q), pricing(orgId, q), unitResults(orgId, q)]);
  const items = [];
  const first = cash.shortfalls[0];
  if (first) items.push({ level: 'danger', code: 'CASH_SHORT', tab: 'cash', values: { amount: first.short, date: first.date, cheque: first.number, party: first.party, unit: first.unit, count: cash.shortfalls.length } });
  else if (cash.cashNeeded > 0) {
    const next = cash.needs[0];
    items.push({ level: 'warn', code: 'CASH_NEEDED', tab: 'cash', values: { amount: cash.cashNeeded, date: cash.lowestDate, cheque: next?.number, party: next?.party, chequeDate: next?.date, chequeNeed: next?.short } });
  }
  else items.push({ level: 'ok', code: 'CASH_OK', tab: 'cash', values: { amount: cash.closing, months: cash.months.length } });
  const overdueOut = cash.events.filter(e => e.kind === 'CHEQUE_OUT' && e.overdue);
  if (overdueOut.length) items.push({ level: 'danger', code: 'CHEQUES_OVERDUE', tab: 'cash', values: { count: overdueOut.length, amount: round(-sum(overdueOut)) } });
  if (coll.totals.high) items.push({ level: 'danger', code: 'CHASE_HIGH', tab: 'collections', values: { count: coll.totals.high, amount: coll.totals.highAmount, names: coll.rows.filter(r => r.level === 'HIGH').slice(0, 3).map(r => r.tenant) } });
  if (coll.totals.tenants > coll.totals.high) items.push({ level: 'warn', code: 'CHASE_OTHERS', tab: 'collections', values: { count: coll.totals.tenants - coll.totals.high, amount: round(coll.totals.outstanding - coll.totals.highAmount) } });
  if (coll.likelyLate.length) items.push({ level: 'info', code: 'LIKELY_LATE', tab: 'collections', values: { count: coll.likelyLate.length, names: coll.likelyLate.slice(0, 3).map(r => r.tenant) } });
  if (price.totals.vacant) items.push({ level: 'warn', code: 'FILL_ROOMS', tab: 'pricing', values: { count: price.totals.vacant, amount: price.totals.lostPerMonth } });
  const lower = price.rooms.filter(r => r.advice && r.advice.code.startsWith('LOWER'));
  if (lower.length) items.push({ level: 'info', code: 'LOWER_PRICES', tab: 'pricing', values: { count: lower.length } });
  const raise = price.rooms.filter(r => r.advice && !r.advice.code.startsWith('LOWER'));
  if (raise.length) items.push({ level: 'info', code: 'RAISE_PRICES', tab: 'pricing', values: { count: raise.length, amount: round(sum(raise, r => r.advice.suggested - (r.leaseRent || r.monthlyRate))) } });
  for (const u of results.filter(r => r.net < 0).slice(0, 3)) items.push({ level: 'warn', code: 'UNIT_LOSING', tab: 'pricing', values: { unit: u.unit, amount: -u.net } });
  if (cash.estimatedLandlordUnits.length) items.push({ level: 'info', code: 'ENTER_CHEQUES', tab: 'cash', values: { count: cash.estimatedLandlordUnits.length, units: cash.estimatedLandlordUnits.slice(0, 4) } });
  const order = { danger: 0, warn: 1, info: 2, ok: 3 };
  items.sort((a, b) => order[a.level] - order[b.level]);
  return {
    asOf: cash.asOf, items,
    headline: {
      cashNeeded: cash.cashNeeded, lowest: cash.lowest, lowestDate: cash.lowestDate, closing: cash.closing,
      outstanding: coll.totals.outstanding, highRisk: coll.totals.high, occupancy: price.totals.occupancy, lostPerMonth: price.totals.lostPerMonth,
      collectionRate: cash.collectionRate,
    },
  };
}

// ─── Routes ─────────────────────────────────────────────────────────────────
const router = express.Router();
const num = v => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const opts = q => ({
  months: Math.min(12, Math.max(1, parseInt(q.months, 10) || 3)),
  rate: num(q.rate) === null ? null : I.clamp(num(q.rate), 0, 1),
  opening: q.opening !== undefined && q.opening !== '' && Number.isFinite(Number(q.opening)) ? Number(q.opening) : null,
});

router.get('/decisions', ah(async (req, res) => res.json(await decisions(req.user.orgId, req.query, opts(req.query)))));
router.get('/cashflow', ah(async (req, res) => res.json(await forecast(req.user.orgId, req.query, opts(req.query)))));
router.get('/collections', ah(async (req, res) => res.json(await collections(req.user.orgId, req.query))));
router.get('/pricing', ah(async (req, res) => res.json(await pricing(req.user.orgId, req.query))));
router.get('/benchmarks', ah(async (req, res) => res.json(await benchmarks(req.user.orgId))));
router.get('/new-unit', ah(async (req, res) => {
  const bench = await benchmarks(req.user.orgId);
  res.json({ ...I.newUnitVerdict(req.query, bench), benchmarks: bench });
}));

module.exports = router;
module.exports.forecast = forecast;
