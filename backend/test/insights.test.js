// backend/test/insights.test.js — Financial insights: the decision rules, then the API on demo data.
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const I = require('../src/lib/insights');

const d = s => new Date(`${s}T00:00:00Z`);

describe('rules', () => {
  test('running balance keeps date order, puts money in before money out on the same day, and finds the low point', () => {
    const r = I.runningBalance([
      { date: d('2027-01-15'), amount: -5000, kind: 'CHEQUE_OUT' },
      { date: d('2027-01-01'), amount: 3000, kind: 'RENT' },
      { date: d('2027-01-15'), amount: 1000, kind: 'RENT' },
      { date: d('2027-02-01'), amount: 4000, kind: 'RENT' },
    ], 500);
    assert.deepEqual(r.events.map(e => e.balance), [3500, 4500, -500, 3500]);
    assert.equal(r.min, -500);
    assert.equal(r.minDate.toISOString().slice(0, 10), '2027-01-15');
    assert.equal(r.closing, 3500);
    const short = I.shortfalls(r.events);
    assert.equal(short.length, 1);
    assert.equal(short[0].short, 500);
  });

  test('risk score: on-time tenant is low, months behind with no deposit is high', () => {
    assert.equal(I.riskScore({ outstanding: 0, monthlyRent: 1500 }).level, 'LOW');
    const bad = I.riskScore({ outstanding: 4500, monthlyRent: 1500, daysLate: 70, avgLate: 12, depositPaid: 0 });
    assert.equal(bad.level, 'HIGH');
    assert.equal(bad.action, 'CALL_NOW');
    assert.ok(bad.reasons.some(r => r.code === 'NO_DEPOSIT'));
    const mid = I.riskScore({ outstanding: 1500, monthlyRent: 1500, daysLate: 10, avgLate: 0, depositPaid: 2000 });
    assert.equal(mid.level, 'MEDIUM');
    assert.ok(!mid.reasons.some(r => r.code === 'OVER_DEPOSIT'), 'deposit covers what they owe');
  });

  test('new apartment: a profitable flat is GO, an expensive one is NO, missing numbers are INCOMPLETE', () => {
    const good = I.newUnitVerdict({ annualRent: 120000, rooms: 9, rate: 1800, occupancy: 0.9, monthlyCosts: 1000, setupCost: 20000, fees: 8000 }, { netPerRoom: 300 });
    assert.equal(good.verdict, 'GO');
    assert.equal(good.monthly.landlord, 10000);
    assert.equal(good.monthly.income, 14580);
    assert.equal(good.monthly.net, 3580);
    assert.equal(good.cashUpfront, 120000 / 4 + 28000 + 6000);
    assert.ok(Math.abs(good.breakEvenOccupancy - 11000 / 16200) < 1e-9);
    assert.ok(good.year.profit > 0);
    const bad = I.newUnitVerdict({ annualRent: 200000, rooms: 8, rate: 1600, occupancy: 0.9 });
    assert.equal(bad.verdict, 'NO');
    assert.ok(bad.reasons.some(r => r.code === 'LOSS'));
    assert.equal(I.newUnitVerdict({ annualRent: 100000 }).verdict, 'INCOMPLETE');
  });

  test('new apartment: thin margin or slow payback is RISKY', () => {
    const r = I.newUnitVerdict({ annualRent: 150000, rooms: 9, rate: 1700, occupancy: 0.9, monthlyCosts: 1200, setupCost: 30000, fees: 10000 }, { netPerRoom: 300 });
    assert.equal(r.verdict, 'RISKY');
    assert.ok(r.reasons.some(x => x.code === 'BREAKEVEN_HIGH' || x.code === 'SLOW_PAYBACK'));
    assert.ok(r.scenarios.both < r.scenarios.expected);
  });

  test('price advice: long-vacant pricey room → lower; cheap occupied room → raise at renewal', () => {
    assert.deepEqual(I.priceAdvice({ status: 'AVAILABLE', monthlyRate: 2200, vacantDays: 30 }, { rate: 1800 }), { code: 'LOWER_TO_MARKET', suggested: 1800 });
    assert.deepEqual(I.priceAdvice({ status: 'AVAILABLE', monthlyRate: 1800, vacantDays: 50 }, { rate: 1800 }), { code: 'LOWER_LONG_VACANT', suggested: 1600 });
    assert.equal(I.priceAdvice({ status: 'AVAILABLE', monthlyRate: 2200, vacantDays: 5 }, { rate: 1800 }), null);
    assert.deepEqual(I.priceAdvice({ status: 'OCCUPIED', monthlyRate: 1300, leaseRent: 1300, vacantDays: 0 }, { rate: 1800, leaseRent: 1750 }), { code: 'BELOW_MARKET', suggested: 1750 });
  });

  test('free cash: the lowest later balance minus the buffer; affordability re-runs the forecast', () => {
    const run = I.runningBalance([
      { date: d('2027-01-01'), amount: 10000 }, { date: d('2027-01-15'), amount: -8000 }, { date: d('2027-02-01'), amount: 5000 },
    ], 2000);
    // balances: 12000, 4000, 9000
    const free = I.freeCashOn(run.events, [d('2027-01-01'), d('2027-01-20')], { opening: 2000, buffer: 1000 });
    assert.deepEqual(free.map(f => f.free), [1000, 3000]);
    const yes = I.affordability(run.events, { amount: 2500, date: d('2027-01-20'), opening: 2000, buffer: 1000 });
    assert.equal(yes.ok, true);
    const no = I.affordability(run.events, { amount: 3500, date: d('2027-01-10'), opening: 2000, buffer: 1000 });
    assert.equal(no.ok, false);
    assert.equal(no.lowest, 500);
    assert.equal(no.shortBy, 500);
  });

  test('gap closers: collect from likeliest payers first, then postpone the latest cheques', () => {
    const g = I.gapClosers(3000, [{ tenant: 'A', outstanding: 2000, score: 80 }, { tenant: 'B', outstanding: 1500, score: 20 }, { tenant: 'C', outstanding: 1000, score: 40 }],
      [{ number: '1', amount: 2000, date: d('2027-01-05') }, { number: '2', amount: 2500, date: d('2027-01-15') }]);
    assert.deepEqual(g.chase.map(c => c.tenant), ['B', 'C', 'A']);
    assert.equal(g.chaseCovers, 3000);
    assert.deepEqual(g.postpone.map(c => c.number), ['2', '1']);
  });

  test('landlord renewal: renew when the margin is healthy, negotiate when thin, exit when no rent works', () => {
    assert.equal(I.renewalAdvice({ income: 200000, running: 20000, landlordRent: 120000 }).advice, 'RENEW');
    const thin = I.renewalAdvice({ income: 150000, running: 15000, landlordRent: 125000 });
    assert.equal(thin.advice, 'NEGOTIATE');
    assert.equal(thin.maxRent, 112500); // 150000 × 85% − 15000
    assert.equal(thin.cutNeeded, 12500);
    assert.equal(I.renewalAdvice({ income: 100000, running: 10000, landlordRent: 130000 }).advice, 'NEGOTIATE_OR_EXIT');
    assert.equal(I.renewalAdvice({ income: 10000, running: 20000, landlordRent: 50000 }).advice, 'EXIT');
    assert.equal(I.renewalAdvice({ income: 0, landlordRent: 50000 }).advice, 'NO_DATA');
  });

  test('churn: average stay and expected move-outs', () => {
    const c = I.churnStats({ ended: [{ startDate: d('2026-01-01'), endDate: d('2026-07-01') }, { startDate: d('2026-03-01'), endDate: d('2026-06-01') }], active: 40, months: 6 });
    assert.ok(Math.abs(c.avgStayMonths - 4.5) < 0.2);
    assert.equal(c.expectedNext3, 1);
  });
});

// ─── API (needs a database seeded with SEED_DEMO=1, like api.test.js) ────────
describe('api', () => {
  let server, base, token;
  const get = async (path, tk = token) => {
    const res = await fetch(base + path, { headers: tk ? { Authorization: `Bearer ${tk}` } : {} });
    return { status: res.status, body: await res.json() };
  };
  before(async () => {
    const app = require('../src/index');
    server = app.listen(0);
    base = `http://127.0.0.1:${server.address().port}/api`;
    const r = await fetch(base + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'farouk@sakanly.com', password: process.env.SEED_PASSWORD || 'testpass123' }) });
    token = (await r.json()).token;
  });
  after(async () => { server.close(); await require('../src/db').$disconnect(); });

  test('needs a login', async () => {
    assert.equal((await get('/reports/insights/decisions', null)).status, 401);
  });

  test('cash flow: months add up, running balance matches the events, cash needed = lowest point', async () => {
    const { status, body } = await get('/reports/insights/cashflow?months=3');
    assert.equal(status, 200);
    assert.equal(body.months.length, 3);
    for (const m of body.months) assert.ok(Math.abs(m.net - (m.inflow - m.outflow)) < 0.02);
    const total = body.events.reduce((s, e) => s + e.amount, 0);
    assert.ok(Math.abs(total - body.closing) < 0.5);
    assert.ok(body.events.some(e => e.kind === 'CHEQUE_OUT'), 'demo landlord cheques are projected');
    assert.equal(body.cashNeeded, Math.max(0, -body.lowest));
    assert.equal(body.shortfalls.length, 0, 'no bank balance given: report needs, not shortfalls');
    // with a big opening balance nothing is short
    const rich = (await get('/reports/insights/cashflow?months=3&opening=10000000')).body;
    assert.equal(rich.shortfalls.length, 0);
    assert.equal(rich.cashNeeded, null);
    // a lower collection rate expects less rent
    const low = (await get('/reports/insights/cashflow?months=3&rate=0.5')).body;
    const high = (await get('/reports/insights/cashflow?months=3&rate=1')).body;
    assert.ok(low.months[1].rent <= high.months[1].rent);
    assert.equal(high.months[1].rent, high.months[1].rentContracted);
  });

  test('collections: only tenants who owe, riskiest first, totals consistent', async () => {
    const { status, body } = await get('/reports/insights/collections');
    assert.equal(status, 200);
    assert.ok(body.rows.every(r => r.outstanding > 0));
    for (let i = 1; i < body.rows.length; i++) assert.ok(body.rows[i - 1].score >= body.rows[i].score);
    const sum = body.rows.reduce((s, r) => s + r.outstanding, 0);
    assert.ok(Math.abs(sum - body.totals.outstanding) < 0.5);
  });

  test('pricing: occupancy between 0 and 1, lost rent = list price of empty rooms', async () => {
    const { status, body } = await get('/reports/insights/pricing');
    assert.equal(status, 200);
    assert.ok(body.totals.occupancy >= 0 && body.totals.occupancy <= 1);
    const lost = body.rooms.filter(r => ['AVAILABLE', 'NOT_READY'].includes(r.status)).reduce((s, r) => s + r.monthlyRate, 0);
    assert.ok(Math.abs(lost - body.totals.lostPerMonth) < 0.5);
  });

  test('new apartment check uses portfolio benchmarks as defaults', async () => {
    const { status, body } = await get('/reports/insights/new-unit?annualRent=100000&rooms=9&rate=1800&setupCost=15000&fees=6000');
    assert.equal(status, 200);
    assert.ok(['GO', 'RISKY', 'NO'].includes(body.verdict));
    assert.equal(body.inputs.occupancy, body.benchmarks.occupancy);
    assert.ok(body.benchmarks.rooms > 0);
  });

  test('decisions: a ranked to-do list linking to each tab', async () => {
    const { status, body } = await get('/reports/insights/decisions');
    assert.equal(status, 200);
    assert.ok(body.items.length > 0);
    const order = { danger: 0, warn: 1, info: 2, ok: 3 };
    for (let i = 1; i < body.items.length; i++) assert.ok(order[body.items[i - 1].level] <= order[body.items[i].level]);
    assert.ok(body.items.every(i => ['cash', 'collections', 'pricing', 'renewals', 'health'].includes(i.tab)));
  });

  test('scoped to one apartment, it only counts that apartment', async () => {
    const units = (await get('/units')).body;
    const u = units.find(x => x.mode === 'PARTITIONS');
    const { body } = await get(`/reports/insights/pricing?unitId=${u.id}`);
    assert.ok(body.units.every(x => x.unitId === u.id));
  });

  test('cash decisions: free cash with a balance, a yes/no check, and ways to close a gap', async () => {
    const low = (await get('/reports/insights/cash-decisions?opening=1000&buffer=5000&amount=1000&date=2027-01-10')).body;
    assert.equal(low.buffer, 5000);
    assert.equal(low.check.ok, false);
    assert.ok(low.gap && low.gap.amount > 0);
    assert.ok(low.gap.chase.length > 0 || low.gap.postpone.length > 0);
    const rich = (await get('/reports/insights/cash-decisions?opening=10000000&amount=1000')).body;
    assert.equal(rich.check.ok, true);
    assert.ok(rich.freeNow > 0);
    assert.equal(rich.gap, undefined);
    const relative = (await get('/reports/insights/cash-decisions')).body;
    assert.equal(relative.freeNow, null);
    assert.ok(relative.requiredBalance !== null);
  });

  test('renewals: landlord advice for leased flats and churn figures', async () => {
    const { status, body } = await get('/reports/insights/renewals?days=365');
    assert.equal(status, 200);
    assert.ok(body.landlords.length > 0);
    for (const l of body.landlords) assert.ok(['RENEW', 'NEGOTIATE', 'NEGOTIATE_OR_EXIT', 'EXIT', 'NO_DATA'].includes(l.advice));
    assert.ok('avgStayMonths' in body.churn);
    for (const t of body.tenants) assert.ok(['END_OR_RENEW', 'COLLECT_BEFORE_LEAVING', 'LIST_ROOM', 'ASK_RENEWAL'].includes(t.action));
  });

  test('kpis: one row per month with consistent net and occupancy', async () => {
    const { status, body } = await get('/reports/insights/kpis?months=12');
    assert.equal(status, 200);
    assert.ok(body.months.length >= 1 && body.months.length <= 12);
    for (const m of body.months) {
      assert.ok(Math.abs(m.net - (m.income - m.expenses)) < 0.02);
      assert.ok(m.occupancy === null || (m.occupancy >= 0 && m.occupancy <= 1));
    }
    for (let i = 1; i < body.ranking.length; i++) assert.ok(body.ranking[i - 1].net >= body.ranking[i].net);
  });

  test('data health: flags unlinked rent and lists every check', async () => {
    const { status, body } = await get('/reports/insights/health');
    assert.equal(status, 200);
    assert.equal(body.checks.length, body.total);
    const unlinked = body.checks.find(c => c.code === 'RENT_UNLINKED');
    assert.ok(unlinked.items.every(i => i.missing.length > 0));
    assert.equal(body.issues, body.checks.reduce((n, c) => n + c.items.length, 0));
  });

  test('new apartment with a bank balance also checks the upfront cash', async () => {
    const { body } = await get('/reports/insights/new-unit?annualRent=100000&rooms=9&rate=1800&setupCost=15000&fees=6000&opening=10000000');
    assert.equal(body.cash.ok, true);
    assert.equal(body.cash.amount, body.cashUpfront);
  });
});
