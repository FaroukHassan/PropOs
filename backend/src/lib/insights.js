// backend/src/lib/insights.js — the decision rules behind Financial insights.
// Pure functions only (no database), so every rule can be tested on its own.

const round = n => Math.round((n || 0) * 100) / 100;
const round50 = n => Math.round((n || 0) / 50) * 50;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const DAY = 86400000;

// Expense categories that come back every month and are worth projecting forward.
// Landlord rent is projected from the cheque register; refunds, owner payouts, licences,
// furniture and leasing pass-through money are one-offs and stay out of the average.
const RECURRING_EXPENSES = ['SALARIES', 'DEWA', 'INTERNET', 'CLEANING', 'MAINTENANCE', 'ADMIN', 'COMMISSION', 'SECURITY', 'OTHER_EXPENSE'];
// Income that isn't monthly rent but arrives most months
const OTHER_INCOME = ['BOOKING', 'LEASING_COMMISSION', 'OTHER_INCOME'];

// Walk the projected money movements in date order and keep a running balance.
// Returns the events with the balance after each one, plus the lowest point.
function runningBalance(events, opening = 0) {
  const sorted = [...events].sort((a, b) => a.date - b.date || b.amount - a.amount); // money in before money out on the same day
  let balance = opening, min = opening, minDate = sorted[0]?.date || null;
  const out = sorted.map(e => {
    balance = round(balance + e.amount);
    if (balance < min) { min = balance; minDate = e.date; }
    return { ...e, amount: round(e.amount), balance };
  });
  return { events: out, closing: balance, min: round(min), minDate };
}

// Shortfall warnings: every landlord cheque the projected balance can't cover
function shortfalls(events) {
  return events
    .filter(e => e.kind === 'CHEQUE_OUT' && e.balance < 0)
    .map(e => ({ date: e.date, short: round(-e.balance), amount: round(-e.amount), number: e.number, party: e.party, unit: e.unit, overdue: !!e.overdue }));
}

// How likely a tenant is to leave rent unpaid, 0–100, with the reasons that drove it.
//   outstanding — what they owe now; monthlyRent — their usual rent
//   daysLate — age of the oldest unpaid instalment; avgLate — average days late when they did pay
//   depositPaid — deposit held, which covers part of the risk
function riskScore({ outstanding = 0, monthlyRent = 0, daysLate = 0, avgLate = 0, depositPaid = 0 }) {
  const reasons = [];
  let score = 0;
  if (outstanding > 0) {
    const months = monthlyRent > 0 ? outstanding / monthlyRent : 1;
    score += clamp(months * 30, 0, 45);
    if (months >= 1.5) reasons.push({ code: 'MONTHS_OWED', value: round(months * 10) / 10 });
  }
  if (daysLate > 0) {
    score += (clamp(daysLate, 0, 60) / 60) * 30;
    if (daysLate >= 7) reasons.push({ code: 'DAYS_LATE', value: Math.round(daysLate) });
  }
  if (avgLate > 0) {
    score += (clamp(avgLate, 0, 30) / 30) * 15;
    if (avgLate >= 5) reasons.push({ code: 'PAYS_LATE', value: Math.round(avgLate) });
  }
  if (outstanding > 0 && outstanding > depositPaid) {
    score += 10;
    reasons.push({ code: depositPaid > 0 ? 'OVER_DEPOSIT' : 'NO_DEPOSIT', value: round(depositPaid) });
  }
  score = Math.round(clamp(score, 0, 100));
  const level = score >= 60 ? 'HIGH' : score >= 30 ? 'MEDIUM' : 'LOW';
  const action = level === 'HIGH' ? 'CALL_NOW' : level === 'MEDIUM' ? 'REMIND' : 'WATCH';
  return { score, level, action, reasons };
}

// Should we take this apartment? Works out the numbers and a verdict: GO, RISKY or NO.
// inputs: annualRent, cheques, rooms, rate (average monthly rent per room), occupancy (0–1),
//         monthlyCosts (DEWA, internet, cleaning, maintenance), setupCost (furniture, partitions),
//         fees (agency, Ejari, DEWA connection), securityDeposit (refundable, to the landlord), fillMonths
// bench: portfolio averages, used for the comparison (netPerRoom)
function newUnitVerdict(inputs = {}, bench = {}) {
  const n = (v, d = 0) => (Number.isFinite(Number(v)) && v !== '' && v !== null ? Number(v) : d);
  const annualRent = n(inputs.annualRent);
  const cheques = Math.max(1, Math.round(n(inputs.cheques, 4)));
  const rooms = Math.max(0, n(inputs.rooms));
  const rate = n(inputs.rate);
  const occupancy = clamp(n(inputs.occupancy, bench.occupancy ?? 0.9), 0, 1);
  const monthlyCosts = n(inputs.monthlyCosts, bench.monthlyCosts ?? 0);
  const setupCost = n(inputs.setupCost);
  const fees = n(inputs.fees);
  const securityDeposit = n(inputs.securityDeposit, annualRent * 0.05);
  const fillMonths = clamp(n(inputs.fillMonths, 1), 0, 12);

  const gross = rooms * rate;                         // every room let at the asking rent
  const income = gross * occupancy;                   // what we expect to collect a month
  const landlord = annualRent / 12;
  const fixed = landlord + monthlyCosts;
  const net = income - fixed;                         // monthly profit once full
  const oneOff = setupCost + fees;
  // first year: rooms fill gradually, so count half the income during the filling months
  const yearIncome = income * (12 - fillMonths * 0.5);
  const yearProfit = yearIncome - annualRent - monthlyCosts * 12 - oneOff;
  const cashUpfront = annualRent / cheques + oneOff + securityDeposit;
  const breakEvenOccupancy = gross > 0 ? fixed / gross : null;
  const breakEvenRate = rooms > 0 && occupancy > 0 ? fixed / (rooms * occupancy) : null;
  const paybackMonths = net > 0 ? oneOff / net + fillMonths * 0.5 : null;
  const netPerRoom = rooms > 0 ? net / rooms : 0;
  const scenario = (occ, rt) => round(rooms * rt * clamp(occ, 0, 1) - fixed);

  const reasons = [];
  let verdict = 'GO';
  const worse = v => { if (verdict === 'GO' || (verdict === 'RISKY' && v === 'NO')) verdict = v; };
  if (!annualRent || !rooms || !rate) {
    verdict = 'INCOMPLETE';
  } else {
    if (net <= 0) { worse('NO'); reasons.push({ code: 'LOSS', value: round(net) }); }
    if (breakEvenOccupancy !== null && breakEvenOccupancy >= 0.9) { worse('NO'); reasons.push({ code: 'BREAKEVEN_TOO_HIGH', value: breakEvenOccupancy }); }
    else if (breakEvenOccupancy !== null && breakEvenOccupancy >= 0.75) { worse('RISKY'); reasons.push({ code: 'BREAKEVEN_HIGH', value: breakEvenOccupancy }); }
    if (paybackMonths !== null && paybackMonths > 9) { worse('RISKY'); reasons.push({ code: 'SLOW_PAYBACK', value: round(paybackMonths * 10) / 10 }); }
    if (net > 0 && bench.netPerRoom > 0 && netPerRoom < bench.netPerRoom * 0.5) { worse('RISKY'); reasons.push({ code: 'BELOW_PORTFOLIO', value: round(bench.netPerRoom) }); }
    if (yearProfit < 0 && net > 0) { worse('RISKY'); reasons.push({ code: 'YEAR_ONE_LOSS', value: round(yearProfit) }); }
    if (verdict === 'GO') reasons.push({ code: 'HEALTHY', value: round(net) });
  }

  return {
    verdict, reasons,
    inputs: { annualRent, cheques, rooms, rate, occupancy, monthlyCosts, setupCost, fees, securityDeposit, fillMonths },
    monthly: { gross: round(gross), income: round(income), landlord: round(landlord), costs: round(monthlyCosts), net: round(net), netPerRoom: round(netPerRoom) },
    year: { income: round(yearIncome), profit: round(yearProfit), steadyProfit: round(net * 12), roi: cashUpfront > 0 ? yearProfit / cashUpfront : null },
    cashUpfront: round(cashUpfront),
    breakEvenOccupancy, breakEvenRate: breakEvenRate === null ? null : round(breakEvenRate),
    paybackMonths: paybackMonths === null ? null : round(paybackMonths * 10) / 10,
    scenarios: {
      expected: round(net),
      occupancyDown10: scenario(occupancy - 0.1, rate),
      rateDown10: scenario(occupancy, rate * 0.9),
      both: scenario(occupancy - 0.1, rate * 0.9),
    },
  };
}

// Price advice for one room, compared with similar rooms (same kind) in the same building.
//   space: { status, monthlyRate, leaseRent, vacantDays }
//   peers: { rate, leaseRent } — averages for comparable rooms
function priceAdvice(space, peers = {}) {
  const vacant = ['AVAILABLE', 'NOT_READY'].includes(space.status);
  if (vacant) {
    if (space.vacantDays >= 21 && peers.rate && space.monthlyRate > peers.rate * 1.05) {
      return { code: 'LOWER_TO_MARKET', suggested: round50(peers.rate) };
    }
    if (space.vacantDays >= 45) return { code: 'LOWER_LONG_VACANT', suggested: round50(space.monthlyRate * 0.9) };
    return null;
  }
  if (space.status === 'OCCUPIED' && space.leaseRent && peers.leaseRent && space.leaseRent < peers.leaseRent * 0.85) {
    return { code: 'BELOW_MARKET', suggested: round50(peers.leaseRent) };
  }
  if (space.status === 'OCCUPIED' && space.monthlyRate && peers.rate && space.monthlyRate < peers.rate * 0.85) {
    return { code: 'LIST_BELOW_MARKET', suggested: round50(peers.rate) };
  }
  return null;
}

const daysBetween = (a, b) => Math.max(0, Math.floor((b - a) / DAY));

module.exports = { RECURRING_EXPENSES, OTHER_INCOME, runningBalance, shortfalls, riskScore, newUnitVerdict, priceAdvice, round, round50, clamp, daysBetween };
