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
  const [targets, signed] = await Promise.all([
    prisma.target.findMany({ where: { orgId, month }, orderBy: [{ sort: 'asc' }, { createdAt: 'asc' }] }),
    prisma.leasingDeal.findMany({
      where: { orgId, status: 'SIGNED', closedAt: { gte: start, lt: end } },
      select: { id: true, agent: true, fee: true, contractType: true, transactions: { select: { category: true, amount: true } } },
    }),
  ]);
  const used = new Set();
  const rows = targets.map(tg => {
    const mine = signed.filter(d => !used.has(d.id) && matches(d.agent, tg.agent));
    mine.forEach(d => used.add(d.id));
    const achieved = mine.reduce((a, d) => a + (d.fee || 0), 0);
    const collected = mine.reduce((a, d) => a + d.transactions.filter(t => t.category === 'LEASING_COMMISSION').reduce((x, t) => x + t.amount, 0), 0);
    return {
      ...tg, achieved: round(achieved), collected: round(collected), signed: mine.length,
      shortTerm: mine.filter(d => d.contractType === 'SHORT_TERM').length, yearly: mine.filter(d => d.contractType === 'YEARLY').length,
      progress: tg.amount > 0 ? achieved / tg.amount : null,
    };
  });
  const other = signed.filter(d => !used.has(d.id));
  const target = rows.reduce((a, r) => a + r.amount, 0);
  const achieved = rows.reduce((a, r) => a + r.achieved, 0);
  res.json({
    month, targets: rows,
    team: { target: round(target), achieved: round(achieved), progress: target > 0 ? achieved / target : null, signed: rows.reduce((a, r) => a + r.signed, 0) },
    // signed deals this month with no agent or an agent who has no target
    unassigned: { deals: other.length, fees: round(other.reduce((a, d) => a + (d.fee || 0), 0)), agents: [...new Set(other.map(d => d.agent || null))] },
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
