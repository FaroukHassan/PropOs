// backend/src/routes/advisor.js — ask an AI financial advisor about Sakanly's numbers.
// Each question is sent to Claude together with a fresh snapshot of the business:
// the 6-month forecast, the last 6 months of income and costs by category, this month's
// rent collection, room occupancy and the leasing targets. Nothing is stored.
// Needs ANTHROPIC_API_KEY on the server (Railway → Variables). ADVISOR_MODEL is optional.
const express = require('express');
const prisma = require('../db');
const { ah, HttpError } = require('../middleware/errorHandler');
const { monthKey, monthRange, lastMonths } = require('../lib/dates');
const { buildForecast } = require('./forecast');
const { rentCollection } = require('./reports');

const router = express.Router();
const round = n => Math.round((n || 0) * 100) / 100;
const MODEL = () => process.env.ADVISOR_MODEL || 'claude-sonnet-5-5';

async function snapshot(orgId) {
  const now = monthKey();
  const months = lastMonths(6, now);
  const start = monthRange(months[0]).start, end = monthRange(now).end;
  const [org, forecast, tx, rows, spaces, targets] = await Promise.all([
    prisma.org.findUnique({ where: { id: orgId }, select: { name: true, currency: true } }),
    buildForecast(orgId, 6),
    prisma.transaction.findMany({ where: { orgId, date: { gte: start, lt: end } }, select: { date: true, type: true, category: true, amount: true } }),
    rentCollection(orgId, now),
    prisma.space.groupBy({ by: ['status'], where: { orgId }, _count: true }),
    prisma.target.findMany({ where: { orgId, month: now } }),
  ]);
  // income and costs by category, per month
  const pnl = months.map(m => {
    const { start: s, end: e } = monthRange(m);
    const r = tx.filter(t => t.date >= s && t.date < e);
    const by = type => Object.fromEntries(Object.entries(r.filter(t => t.type === type).reduce((a, t) => ({ ...a, [t.category]: (a[t.category] || 0) + t.amount }), {})).map(([k, v]) => [k, round(v)]));
    const inc = r.filter(t => t.type === 'INCOME').reduce((a, t) => a + t.amount, 0), exp = r.filter(t => t.type === 'EXPENSE').reduce((a, t) => a + t.amount, 0);
    return { month: m, income: round(inc), expenses: round(exp), net: round(inc - exp), incomeBy: by('INCOME'), expensesBy: by('EXPENSE'), partial: m === now };
  });
  const due = rows.reduce((a, r) => a + r.due, 0), got = rows.reduce((a, r) => a + Math.min(r.collected, r.due), 0);
  const unpaid = rows.filter(r => r.balance > 0).sort((a, b) => b.balance - a.balance);
  return {
    company: org.name, currency: org.currency, today: new Date().toISOString().slice(0, 10),
    note: 'Sakanly rents rooms (partitions) in shared flats and whole holiday homes in Dubai, and runs a leasing brokerage. RENT_PAID = rent Sakanly pays landlords. DEAL_FUNDS_IN/OUT and DEPOSIT are client money passing through, not profit.',
    pnlLast6Months: pnl,
    rentThisMonth: { tenancies: rows.length, due: round(due), collected: round(got), outstanding: round(due - got), fullyPaid: rows.filter(r => r.balance <= 0).length, overdue: rows.filter(r => r.status === 'OVERDUE').length,
      biggestBalances: unpaid.slice(0, 10).map(r => ({ tenant: r.tenant, where: `${r.building} ${r.unit}${r.space ? ' ' + r.space : ''}`, balance: r.balance, status: r.status })) },
    rooms: Object.fromEntries(spaces.map(s => [s.status, s._count])),
    leasingTargetsThisMonth: targets.map(t => ({ agent: t.agent, target: t.amount })),
    forecast: { cashToday: forecast.cash, basis: forecast.basis, risks: forecast.risks,
      months: forecast.months.map(m => ({ month: m.month, current: m.current, actual: m.actual, expected: m.expected, cashEnd: m.cashEnd, landlordCheques: m.cheques.map(c => ({ date: c.date.toISOString().slice(0, 10), amount: c.amount, unit: c.unit, late: c.late })) })) },
  };
}

const SYSTEM = data => `You are the financial advisor (acting CFO) for ${data.company}, a property business in Dubai. The owner, Farouk, asks you questions to make decisions.

Rules:
- Answer in the language of the question. If it is Arabic, use clear Egyptian-friendly Arabic; keep numbers as digits with "AED".
- Base every answer on the data below. Quote the actual numbers you rely on (month, amount). If the data does not cover something, say what is missing instead of guessing.
- Forecast figures are estimates built from averages and the rent schedule; say so when a decision depends on them.
- For a decision, give a clear recommendation, the 2–3 options with their effect on cash month by month, and the main risk. Be concise: short paragraphs or a small table, no long essays.
- You are not a licensed accountant or lawyer; for tax, VAT or legal questions, flag that he should confirm with one.

Business data (JSON, ${data.currency}):
${JSON.stringify(data)}`;

router.post('/', ah(async (req, res) => {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new HttpError(503, 'The AI advisor is not switched on yet: add ANTHROPIC_API_KEY on the server.');
  const question = String(req.body.question || '').trim();
  if (!question) throw new HttpError(422, 'Write a question');
  if (question.length > 4000) throw new HttpError(422, 'Keep the question under 4,000 characters');
  // earlier turns of this conversation, kept by the browser
  const history = (Array.isArray(req.body.history) ? req.body.history : []).slice(-12)
    .filter(m => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .map(m => ({ role: m.role, content: m.content.slice(0, 8000) }));
  const data = await snapshot(req.user.orgId);
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODEL(), max_tokens: 1800, system: SYSTEM(data), messages: [...history, { role: 'user', content: question }] }),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(502, `The AI advisor could not answer (${body?.error?.message || r.status}). Try again in a moment.`);
  const answer = (body.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
  res.json({ answer, model: body.model || MODEL() });
}));

// whether the advisor is switched on (no key is ever sent to the browser)
router.get('/status', ah(async (req, res) => {
  res.json({ enabled: Boolean(process.env.ANTHROPIC_API_KEY), model: MODEL() });
}));

module.exports = router;
module.exports.snapshot = snapshot;
