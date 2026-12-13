// backend/src/routes/targets.js — monthly leasing targets per agent and how far each agent got.
// Achieved = agency fee of deals the agent signed in that month (status SIGNED, closedAt in the month).
const express = require('express');
const prisma = require('../db');
const { ah, HttpError } = require('../middleware/errorHandler');
const { monthRange } = require('../lib/dates');

const router = express.Router();
const round = n => Math.round((n || 0) * 100) / 100;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9؀-ۿ]+/g, ' ').trim();

// A deal belongs to a target when the names match, or one name is a whole word inside the
// other ("Gamal" on a deal counts for the target "Ahmed Gamal").
function matches(dealAgent, targetAgent) {
  const a = norm(dealAgent), b = norm(targetAgent);
  if (!a || !b) return false;
  if (a === b) return true;
  const wa = a.split(' '), wb = b.split(' ');
  const inside = (x, y) => x.length && x.every(w => y.includes(w));
  return inside(wa, wb) || inside(wb, wa);
}

function monthOf(req) {
  const m = String(req.query.month || req.body?.month || '').slice(0, 7);
  if (!MONTH.test(m)) throw new HttpError(422, 'Choose a month like 2026-12');
  return m;
}

router.get('/', ah(async (req, res) => {
  const orgId = req.user.orgId;
  const month = monthOf(req);
  const { start, end } = monthRange(month);
  const [targets, signed, open] = await Promise.all([
    prisma.target.findMany({ where: { orgId, month }, orderBy: [{ sort: 'asc' }, { createdAt: 'asc' }] }),
    prisma.leasingDeal.findMany({
      where: { orgId, status: 'SIGNED', closedAt: { gte: start, lt: end } },
      select: { id: true, number: true, clientName: true, property: true, unitNo: true, signedAt: true, agent: true, fee: true, agentCommission: true, contractType: true, transactions: { select: { category: true, amount: true } } },
      orderBy: { closedAt: 'desc' },
    }),
    // the pipeline each agent is working now
    prisma.leasingDeal.findMany({ where: { orgId, status: { in: ['LEAD', 'VIEWING', 'RESERVED'] } }, select: { id: true, agent: true, status: true, fee: true } }),
  ]);
  const usedOpen = new Set();
  const used = new Set();
  const rows = targets.map(tg => {
    const mine = signed.filter(d => !used.has(d.id) && matches(d.agent, tg.agent));
    mine.forEach(d => used.add(d.id));
    const achieved = mine.reduce((a, d) => a + (d.fee || 0), 0);
    const collected = mine.reduce((a, d) => a + d.transactions.filter(t => t.category === 'LEASING_COMMISSION').reduce((x, t) => x + t.amount, 0), 0);
    const pipe = open.filter(d => !usedOpen.has(d.id) && matches(d.agent, tg.agent));
    pipe.forEach(d => usedOpen.add(d.id));
    const count = st => pipe.filter(d => d.status === st).length;
    return {
      ...tg, achieved: round(achieved), collected: round(collected), signed: mine.length,
      outstanding: round(Math.max(0, achieved - collected)),
      commission: round(mine.reduce((a, d) => a + (d.agentCommission || 0), 0)),
      open: { LEAD: count('LEAD'), VIEWING: count('VIEWING'), RESERVED: count('RESERVED'), fees: round(pipe.reduce((a, d) => a + (d.fee || 0), 0)) },
      dealList: mine.map(d => ({ id: d.id, number: d.number, clientName: d.clientName, where: [d.property, d.unitNo].filter(Boolean).join(' · '), signedAt: d.signedAt, contractType: d.contractType, fee: round(d.fee) })),
      shortTerm: mine.filter(d => d.contractType === 'SHORT_TERM').length, yearly: mine.filter(d => d.contractType === 'YEARLY').length,
      progress: tg.amount > 0 ? achieved / tg.amount : null,
    };
  });
  const other = signed.filter(d => !used.has(d.id));
  // open deals of agents with no target this month, so the dashboard still shows their pipeline
  const otherOpen = {};
  const row = k => (otherOpen[k] ||= { agent: k, LEAD: 0, VIEWING: 0, RESERVED: 0, fees: 0, signed: 0, achieved: 0, collected: 0 });
  for (const d of open.filter(x => !usedOpen.has(x.id) && x.agent)) { const a = row(d.agent); a[d.status]++; a.fees += d.fee || 0; }
  // agents with no target (e.g. the owner) still show what they signed this month, outside the team target
  for (const d of other.filter(x => x.agent)) {
    const a = row(d.agent); a.signed++; a.achieved += d.fee || 0;
    a.collected += d.transactions.filter(t => t.category === 'LEASING_COMMISSION').reduce((x, t) => x + t.amount, 0);
  }
  const noAgent = other.filter(x => !x.agent);
  const target = rows.reduce((a, r) => a + r.amount, 0);
  const achieved = rows.reduce((a, r) => a + r.achieved, 0);
  res.json({
    month, targets: rows,
    team: { target: round(target), achieved: round(achieved), progress: target > 0 ? achieved / target : null, signed: rows.reduce((a, r) => a + r.signed, 0) },
    // signed deals this month with no agent or an agent who has no target
    otherPipeline: Object.values(otherOpen).map(a => ({ ...a, fees: round(a.fees), achieved: round(a.achieved), collected: round(a.collected) }))
      .sort((a, b) => b.achieved - a.achieved || (b.LEAD + b.VIEWING + b.RESERVED) - (a.LEAD + a.VIEWING + a.RESERVED)),
    // signed deals with no agent name at all (they can't count for anyone)
    unassigned: { deals: noAgent.length, fees: round(noAgent.reduce((a, d) => a + (d.fee || 0), 0)) },
  });
}));

// Replace a month's targets with the list sent (super admin only)
router.put('/', ah(async (req, res) => {
  if (req.user.role !== 'ADMIN') throw new HttpError(403, 'Only a super admin can set targets');
  const orgId = req.user.orgId;
  const month = monthOf(req);
  const list = Array.isArray(req.body.targets) ? req.body.targets : null;
  if (!list || list.length > 50) throw new HttpError(422, 'Send a list of up to 50 targets');
  const seen = new Set();
  const data = list.map((x, i) => {
    const agent = String(x.agent || '').trim();
    if (!agent) throw new HttpError(422, 'Every target needs an agent name');
    if (seen.has(agent.toLowerCase())) throw new HttpError(422, `${agent} is listed twice`);
    seen.add(agent.toLowerCase());
    const amount = Number(x.amount);
    if (!(amount >= 0)) throw new HttpError(422, `Target for ${agent} must be a number`);
    const deals = x.deals === null || x.deals === undefined || x.deals === '' ? null : parseInt(x.deals, 10);
    if (deals !== null && !(deals >= 0)) throw new HttpError(422, `Deals for ${agent} must be a whole number`);
    return { orgId, month, agent, amount, deals, line: x.line ? String(x.line).trim() : null, notes: x.notes ? String(x.notes).trim() : null, sort: i };
  });
  await prisma.$transaction([
    prisma.target.deleteMany({ where: { orgId, month } }),
    ...(data.length ? [prisma.target.createMany({ data })] : []),
  ]);
  res.json({ month, saved: data.length });
}));

module.exports = router;
module.exports.matches = matches;
