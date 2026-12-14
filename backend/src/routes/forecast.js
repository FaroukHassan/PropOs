// backend/src/routes/forecast.js — where the money is heading over the next months.
// Built from what the system already knows:
//   • rent every active tenancy owes each month (× the recent collection rate)
//   • holiday bookings already confirmed
//   • landlord cheques due (exact), plus landlord rent paid by transfer (recent monthly average)
//   • running costs: salaries, DEWA, internet… (average of the last 3 full months)
//   • leasing commission (recent monthly average)
// Starting point: the bank + cash balance the owner enters (PUT /forecast/cash).
const express = require('express');
const prisma = require('../db');
const { ah, HttpError } = require('../middleware/errorHandler');
const { monthKey, monthRange, lastMonths, startOfDay } = require('../lib/dates');
const { rentCollection, holidayStats } = require('./reports');

const router = express.Router();
const round = n => Math.round((n || 0) * 100) / 100;
const sum = (rows, f = r => r.amount) => rows.reduce((s, r) => s + (f(r) || 0), 0);

// running costs we expect to repeat every month
const RECURRING = ['SALARIES', 'DEWA', 'INTERNET', 'MAINTENANCE', 'CLEANING', 'COMMISSION', 'ADMIN', 'SECURITY', 'LICENSE', 'FURNITURE', 'OTHER_EXPENSE'];

function addMonths(key, n) {
  const { start } = monthRange(key);
  return monthKey(new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + n, 1)));
}

async function buildForecast(orgId, months = 6) {
  const today = startOfDay();
  const current = monthKey(today);
  const keys = Array.from({ length: months }, (_, i) => addMonths(current, i));
  const basis = lastMonths(3, addMonths(current, -1)); // last 3 full months
  const basisStart = monthRange(basis[0]).start, basisEnd = monthRange(current).start;
  const horizonEnd = monthRange(keys[keys.length - 1]).end;

  const [org, past, thisMonthTx, cheques, pastCollection] = await Promise.all([
    prisma.org.findUnique({ where: { id: orgId }, select: { cashOnHand: true, cashOnHandAt: true, currency: true } }),
    prisma.transaction.findMany({ where: { orgId, date: { gte: basisStart, lt: basisEnd } }, select: { type: true, category: true, amount: true, chequeId: true } }),
    prisma.transaction.findMany({ where: { orgId, date: { gte: monthRange(current).start, lt: monthRange(current).end } }, select: { type: true, category: true, amount: true, chequeId: true, date: true } }),
    prisma.cheque.findMany({
      where: { orgId, status: { in: ['PENDING', 'POSTPONED'] }, OR: [{ dueDate: { lt: horizonEnd } }, { postponedTo: { lt: horizonEnd } }] },
      include: { unit: { include: { building: true } }, landlord: true },
    }),
    Promise.all(basis.map(k => rentCollection(orgId, k))),
  ]);

  // ── averages from the last 3 full months ──
  const avg = rows => round(sum(rows) / basis.length);
  const recurring = Object.fromEntries(RECURRING.map(c => [c, avg(past.filter(t => t.type === 'EXPENSE' && t.category === c))]).filter(([, v]) => v > 0));
  const landlordTransfers = avg(past.filter(t => t.type === 'EXPENSE' && t.category === 'RENT_PAID' && !t.chequeId));
  const commission = avg(past.filter(t => t.type === 'INCOME' && t.category === 'LEASING_COMMISSION'));
  const otherIncome = avg(past.filter(t => t.type === 'INCOME' && t.category === 'OTHER_INCOME'));
  const due3 = sum(pastCollection.flat(), r => r.due), got3 = sum(pastCollection.flat(), r => Math.min(r.collected, r.due));
  const collectionRate = due3 ? Math.min(1, got3 / due3) : 0.9;

  const chequeMonth = c => monthKey(c.status === 'POSTPONED' && c.postponedTo ? c.postponedTo : c.dueDate);
  const chequeDate = c => (c.status === 'POSTPONED' && c.postponedTo ? c.postponedTo : c.dueDate);

  const out = [];
  let cash = org.cashOnHand ?? null;
  for (const key of keys) {
    const isCurrent = key === current;
    const [rows, holiday] = await Promise.all([rentCollection(orgId, key), holidayStats(orgId, monthRange(key))]);
    const rentDue = sum(rows, r => r.due);
    const monthCheques = cheques.filter(c => chequeMonth(c) === key);
    // overdue cheques still pending count in the current month
    const late = isCurrent ? cheques.filter(c => chequeMonth(c) < current) : [];
    const chqOut = sum([...monthCheques, ...late].filter(c => c.direction === 'OUT'));
    const chqIn = sum([...monthCheques, ...late].filter(c => c.direction === 'IN'));

    let line;
    if (isCurrent) {
      // what already happened this month + what is still to come
      const got = thisMonthTx.filter(t => t.type === 'INCOME'), spent = thisMonthTx.filter(t => t.type === 'EXPENSE');
      const rentLeft = sum(rows, r => Math.max(0, r.balance));
      const recurringLeft = Object.fromEntries(Object.entries(recurring).map(([c, v]) => [c, round(Math.max(0, v - sum(spent.filter(t => t.category === c))))]));
      const transfersLeft = Math.max(0, landlordTransfers - sum(spent.filter(t => t.category === 'RENT_PAID' && !t.chequeId)));
      const commissionLeft = Math.max(0, commission - sum(got.filter(t => t.category === 'LEASING_COMMISSION')));
      const expected = {
        rent: round(rentLeft * collectionRate), rentDue: round(rentLeft), holiday: 0, commission: round(commissionLeft),
        otherIncome: 0, chequesIn: round(chqIn), landlordCheques: round(chqOut), landlordTransfers: round(transfersLeft), recurring: recurringLeft,
      };
      line = { month: key, current: true, actual: { in: round(sum(got)), out: round(sum(spent)) }, expected };
    } else {
      line = {
        month: key, current: false,
        expected: {
          rent: round(rentDue * collectionRate), rentDue: round(rentDue), holiday: round(holiday.netRevenue), commission, otherIncome,
          chequesIn: round(chqIn), landlordCheques: round(chqOut), landlordTransfers, recurring,
        },
      };
    }
    const e = line.expected;
    e.totalIn = round(e.rent + e.holiday + e.commission + e.otherIncome + e.chequesIn);
    e.totalOut = round(e.landlordCheques + e.landlordTransfers + sum(Object.values(e.recurring), v => v));
    e.net = round(e.totalIn - e.totalOut);
    line.cheques = [...(isCurrent ? late : []), ...monthCheques].filter(c => c.direction === 'OUT')
      .sort((a, b) => chequeDate(a) - chequeDate(b))
      .map(c => ({ date: chequeDate(c), amount: c.amount, number: c.number, to: c.landlord?.name || c.partyName || null, unit: c.unit ? `${c.unit.building.name} ${c.unit.number}` : null, late: chequeDate(c) < today }));
    line.tenancies = rows.length;
    if (cash !== null) { cash = round(cash + e.net); line.cashEnd = cash; }
    out.push(line);
  }

  // things worth a look
  const risks = [];
  for (const m of out) {
    if (m.expected.net < 0) risks.push({ month: m.month, kind: 'negative', amount: m.expected.net });
    if (m.cashEnd !== undefined && m.cashEnd < 0) risks.push({ month: m.month, kind: 'cash_below_zero', amount: m.cashEnd });
    const big = m.cheques.filter(c => c.amount >= 20000);
    if (big.length) risks.push({ month: m.month, kind: 'big_cheques', amount: round(sum(big)), count: big.length });
  }
  if (collectionRate < 0.9) risks.push({ kind: 'collection_rate', rate: collectionRate });

  return {
    generatedAt: new Date(), currency: org.currency,
    cash: { amount: org.cashOnHand, asOf: org.cashOnHandAt },
    basis: { months: basis, collectionRate: round(collectionRate * 1000) / 1000, recurring, landlordTransfers, commission, otherIncome },
    months: out, risks,
  };
}

router.get('/', ah(async (req, res) => {
  const months = Math.min(12, Math.max(3, parseInt(req.query.months, 10) || 6));
  res.json(await buildForecast(req.user.orgId, months));
}));

// The bank + cash balance the forecast starts from (super admin)
router.put('/cash', ah(async (req, res) => {
  if (req.user.role !== 'ADMIN') throw new HttpError(403, 'Only a super admin can set the cash balance');
  const amount = req.body.amount === null || req.body.amount === '' ? null : Number(req.body.amount);
  if (amount !== null && !Number.isFinite(amount)) throw new HttpError(422, 'Enter the balance as a number');
  const org = await prisma.org.update({ where: { id: req.user.orgId }, data: { cashOnHand: amount, cashOnHandAt: amount === null ? null : new Date() }, select: { cashOnHand: true, cashOnHandAt: true } });
  res.json({ amount: org.cashOnHand, asOf: org.cashOnHandAt });
}));

module.exports = router;
module.exports.buildForecast = buildForecast;
