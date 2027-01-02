'use strict';
/* Independent proof of the yearly card-paid Savings bill: one dated plan.bills
 * row, assigned to Savings by its yearly-bill goal reference, is reserved
 * once on its own day. It is not a joint-cash Bills line and not a Household
 * Budget hold. majorPlans publishes it once; the Road Ahead month and the pay
 * period containing the day count it once in Stage 2 planned spending.
 *
 * The bill is invented and added here to the real plan, which holds no such
 * goal of its own. Its next 10 February after the 2026-08-19 opening is
 * hand-computed from the calendar, not taken from Forecast.occurrences.
 *
 * `node test/test-yearly-card-paid-savings-bill.js`
 */
const F = require('../public/forecast.js');
const live = require('../data.json');
const periods = require('../public/periods.json');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`);
};
const near = (a, b, eps = 0.005) => Math.abs(Number(a) - Number(b)) <= eps;
const sameDates = (got, want) => JSON.stringify(got) === JSON.stringify(want);
const clone = x => JSON.parse(JSON.stringify(x));

const AS_OF = '2026-08-19';
const LAST_PAID = '2026-02-10';
const NEXT_DUE = '2027-02-10';
const PREMIUM = 1234.56;
const OPENING = 20000;
const VIEW_END = '2026-11-17';
const FEB_START = '2027-02-01';
const FEB_END = '2027-02-28';

function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}
function pad(n) {
  return String(n).padStart(2, '0');
}
// Independent of Forecast.yearlyDates / occurrences: next month/day on or
// after start, optionally filtered by firstDue.
function independentNextYearly(month, day, start, firstDue) {
  const m = Number(month);
  const requested = Number(day);
  let y = Number(String(start).slice(0, 4));
  for (let i = 0; i < 8; i++) {
    const d = Math.min(requested, daysInMonth(y, m));
    const iso = `${y}-${pad(m)}-${pad(d)}`;
    if (iso >= start && (!firstDue || iso >= firstDue)) return iso;
    y += 1;
  }
  return null;
}

function syntheticPlan() {
  return {
    windowDays: 31,
    defaults: { targetBuffer: 0 },
    startingCash: {
      amount: OPENING,
      breakdown: [{ id: 'chequing-a', label: 'BILLS ACCOUNT', value: OPENING }],
    },
    income: [],
    obligations: [],
    bills: [{
      id: 'invented-premium',
      label: 'Invented yearly premium',
      frequency: 'yearly',
      month: 2,
      day: 10,
      amount: PREMIUM,
      confidence: 'estimated',
      budgetCategory: null,
      jointCash: false,
      firstDue: NEXT_DUE,
    }],
    commitments: [],
  };
}

const plan = clone(live.plan);
plan.bills.push(syntheticPlan().bills[0]);
plan.savingsEarmarks.pools.find(pool => pool.id === 'home').goalRefs.push({ kind: 'yearly-bill', id: 'invented-premium' });
const asOf = live.meta.asOf;
const horizon = F.knowledgeHorizon(plan, asOf);
ok(asOf === AS_OF, 'canonical opening as-of is 2026-08-19', asOf);

console.log('\n=== independent next 10 February is 2027-02-10 ===');
{
  const next = independentNextYearly(2, 10, AS_OF, NEXT_DUE);
  ok(next === NEXT_DUE,
    'hand calendar: next 10 Feb on or after 2026-08-19 and firstDue is 2027-02-10',
    String(next));
  ok(LAST_PAID < AS_OF && NEXT_DUE > AS_OF,
    'last paid 2026-02-10 is before as-of; next due is after as-of');
  ok(independentNextYearly(2, 10, AS_OF) === NEXT_DUE,
    'without firstDue the next 10 Feb after 19 Aug 2026 is still 2027-02-10');
}

console.log('\n=== synthetic expander: card-paid reserved, not joint-cash bills ===');
{
  const fx = syntheticPlan();
  const events = F.expandEvents(fx, FEB_START, FEB_END);
  const premium = events.filter(e => e.id === 'invented-premium');
  ok(premium.length === 1 && premium[0].date === NEXT_DUE && near(-premium[0].amount, PREMIUM)
      && premium[0].kind === 'bill' && premium[0].cardPaid === true && premium[0].jointCash === false,
    'February expander emits the card-paid yearly bill once on 2027-02-10',
    premium[0] ? `${premium[0].date} ${premium[0].amount} cardPaid=${premium[0].cardPaid}` : 'missing');
  ok(!F.expandEvents(fx, '2026-02-01', '2026-02-28').some(e => e.id === 'invented-premium'),
    'firstDue withholds the settled 2026-02-10 payment as unpaid arrears');

  const sim = F.simulate(fx, FEB_START);
  ok(near(sim.totals.reserved, PREMIUM) && near(sim.totals.bills, 0),
    'simulate reserves $1,234.56 on the planning day and does not count it as joint-cash bills',
    `reserved=${sim.totals.reserved} bills=${sim.totals.bills}`);
  const day = (sim.daily || []).find(d => d.date === NEXT_DUE)
    || (sim.weeks || []).find(w => w.start <= NEXT_DUE && w.end >= NEXT_DUE);
  ok(day, 'simulate walk covers 2027-02-10');
}

console.log('\n=== live Forecast publishes the yearly bill in February 2027 ===');
{
  ok(horizon && horizon.end >= NEXT_DUE,
    'knowledge horizon reaches 2027-02-10',
    horizon && horizon.end);
  const viewEvents = F.expandEvents(plan, asOf, VIEW_END).filter(e => e.id === 'invented-premium');
  ok(viewEvents.length === 0,
    '91-day view from 19 Aug does not smear the February bill across autumn');

  const master = F.expandEvents(plan, asOf, horizon.end).filter(e => e.id === 'invented-premium');
  ok(sameDates(master.map(e => e.date), [NEXT_DUE])
      && master.every(e => near(-e.amount, PREMIUM) && e.kind === 'bill'
        && e.cardPaid === true && e.jointCash === false),
    'master horizon has the hand-computed 10 February 2027 yearly due',
    master.map(e => e.date).join(', '));
  ok(!master.some(e => e.date === LAST_PAID),
    '2026-02-10 is not invented as unpaid arrears');

  const febEvents = F.expandEvents(plan, FEB_START, FEB_END);
  const febPremium = febEvents.filter(e => e.id === 'invented-premium');
  ok(febPremium.length === 1 && near(-febPremium[0].amount, PREMIUM)
      && febPremium[0].cardPaid === true,
    'February 2027 expandEvents includes the yearly bill $1,234.56 card-paid');
  const jointCashBills = febEvents.filter(e =>
    e && e.kind === 'bill' && e.jointCash !== false && !e.cardPaid);
  ok(!jointCashBills.some(e => e.id === 'invented-premium'),
    'joint-cash February bill filter excludes the yearly bill (same path as Bell)');

  const traj = F.baselineTrajectory(plan, live.debts, asOf, { periods });
  const feb = (traj && traj.months || []).find(m => m.month === '2027-02');
  ok(feb && feb.stage1 && feb.stage1.bills,
    'Forecast month February 2027 publishes stage1 bills');
  const billLines = (feb.stage1.bills.lines || []).map(l => l.label || '');
  ok(!billLines.some(label => /invented yearly premium/i.test(label)),
    'February Forecast month Bills expander does not list the card-paid yearly bill',
    billLines.join(' | ') || 'aggregate-only');
  const withoutPlan = clone(plan);
  withoutPlan.bills = (withoutPlan.bills || []).filter(b => b.id !== 'invented-premium');
  const trajWithout = F.baselineTrajectory(withoutPlan, live.debts, asOf, { periods });
  const febWithout = (trajWithout && trajWithout.months || []).find(m => m.month === '2027-02');
  ok(febWithout && near(feb.stage1.bills.amount, febWithout.stage1.bills.amount),
    'removing the yearly bill does not change February stage1.bills — card-paid is excluded from that expander',
    `${feb.stage1.bills.amount} vs ${febWithout && febWithout.stage1.bills.amount}`);

  const withRow = clone(plan);
  withRow.windowDays = Math.max(1, F.diffDays(asOf, NEXT_DUE) + 7);
  const without = clone(withRow);
  without.bills = (without.bills || []).filter(b => b.id !== 'invented-premium');
  const simWith = F.simulate(withRow, asOf);
  const simWithout = F.simulate(without, asOf);
  ok(near(simWith.totals.reserved - simWithout.totals.reserved, PREMIUM)
      && near(simWith.totals.bills, simWithout.totals.bills),
    'live simulate reserved gravity of the yearly bill is independently $1,234.56; joint-cash bills unchanged',
    `Δreserved=${(simWith.totals.reserved - simWithout.totals.reserved).toFixed(2)} Δbills=${(simWith.totals.bills - simWithout.totals.bills).toFixed(2)}`);
}

console.log('\n=== majorPlans publishes one card for the yearly bill; Road Ahead counts it once ===');
{
  function utcAdd(iso, days) {
    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    dt.setUTCDate(dt.getUTCDate() + days);
    return dt.toISOString().slice(0, 10);
  }
  function independentPaydays(anchor, start, end) {
    let t = anchor;
    while (t > start) t = utcAdd(t, -14);
    const out = [];
    while (t <= end) {
      if (t >= utcAdd(start, -14)) out.push(t);
      t = utcAdd(t, 14);
    }
    return out;
  }
  function independentPeriodContaining(anchor, date) {
    const paydays = independentPaydays(anchor, utcAdd(date, -28), utcAdd(date, 28));
    for (let i = 0; i < paydays.length; i++) {
      const payday = paydays[i];
      const next = paydays[i + 1] || utcAdd(payday, 14);
      const cycleEnd = utcAdd(next, -1);
      if (payday <= date && date <= cycleEnd) return { payday, nextPayday: next, cycleEnd };
    }
    return null;
  }

  const fx = syntheticPlan();
  const fxPlans = F.majorPlans(fx, AS_OF, { weeklyVariable: 0 });
  const fxPremium = fxPlans.filter(p => p.id === 'invented-premium');
  ok(fxPremium.length === 1 && fxPremium[0].date === NEXT_DUE && near(fxPremium[0].need, PREMIUM)
      && fxPremium[0].flexibility === 'required' && fxPremium[0].confidence === 'estimated',
    'synthetic majorPlans publishes one cash-event row for the yearly bill on 2027-02-10',
    fxPremium[0] ? `${fxPremium[0].date} need=${fxPremium[0].need}` : 'missing');
  ok(fxPlans.filter(p => /invented yearly premium/i.test(`${p.id} ${p.label}`)).length === 1,
    'synthetic Plan Spend has no duplicate beside the yearly bill');

  const recOpts = {
    debts: live.debts,
    periods,
    fundingSources: plan.funding && plan.funding.options,
  };
  const livePlans = F.majorPlans(plan, asOf, recOpts);
  const livePremium = livePlans.filter(p => p.id === 'invented-premium');
  ok(livePremium.length === 1 && livePremium[0].date === NEXT_DUE && near(livePremium[0].need, PREMIUM)
      && livePremium[0].label === 'Invented yearly premium',
    'live majorPlans publishes one card for the yearly bill at $1,234.56 on 2027-02-10',
    livePremium[0] ? `${livePremium[0].date} ${livePremium[0].need}` : 'missing');
  ok(!livePlans.some(p => p.id === 'amazon-prime' || p.id === 'ultimate-guitar'
      || p.id === 'bell-sep15-2026'),
    'monthly card-paid bills and yearly joint-cash subscriptions stay off Plan Spend');
  ok(!(plan.commitments || []).some(c => c.id === 'invented-premium'
      || /invented yearly premium/i.test(`${c.id} ${c.label}`)),
    'no plan.commitments duplicate of the yearly bill');

  const traj = F.baselineTrajectory(plan, live.debts, asOf, { periods });
  const feb = (traj && traj.months || []).find(m => m.month === '2027-02');
  const withoutPlan = clone(plan);
  withoutPlan.bills = (withoutPlan.bills || []).filter(b => b.id !== 'invented-premium');
  const trajWithout = F.baselineTrajectory(withoutPlan, live.debts, asOf, { periods });
  const febWithout = (trajWithout && trajWithout.months || []).find(m => m.month === '2027-02');
  const febLines = ((feb && feb.stage2 && feb.stage2.commitments && feb.stage2.commitments.lines) || []);
  const premiumLines = febLines.filter(l => l.id === 'invented-premium' || /invented yearly premium/i.test(l.label || ''));
  ok(feb && feb.stage2 && feb.stage2.commitments,
    'February 2027 Road Ahead Month publishes stage2 planned spending');
  ok(premiumLines.length === 1 && premiumLines[0].date === NEXT_DUE && near(premiumLines[0].amount, PREMIUM),
    'February 2027 stage2 lists the yearly bill once on 2027-02-10',
    premiumLines[0] ? `${premiumLines[0].date} ${premiumLines[0].amount}` : 'missing');
  ok(febWithout && near(feb.stage2.commitments.amount - febWithout.stage2.commitments.amount, PREMIUM)
      && near(febWithout.stage2.result.amount - feb.stage2.result.amount, PREMIUM),
    'removing the yearly bill moves February stage2 result by independently $1,234.56 once',
    `Δcommitments=${(feb.stage2.commitments.amount - febWithout.stage2.commitments.amount).toFixed(2)}`);
  ok(near(feb.stage1.bills.amount, febWithout.stage1.bills.amount),
    'February stage1.bills still excludes the card-paid yearly bill — counted in stage2, not twice');

  const SEASPAN_ANCHOR = '2026-08-14';
  const periodWanted = independentPeriodContaining(SEASPAN_ANCHOR, NEXT_DUE);
  ok(periodWanted && periodWanted.payday <= NEXT_DUE && NEXT_DUE <= periodWanted.cycleEnd,
    'hand 14-day Seaspan walk from 2026-08-14 places 2027-02-10 in one pay period',
    periodWanted ? `${periodWanted.payday}–${periodWanted.cycleEnd}` : 'missing');
  const pay = (traj && traj.payPeriods || []).find(p =>
    p && p.start <= NEXT_DUE && NEXT_DUE <= p.end);
  ok(pay && periodWanted && pay.payday === periodWanted.payday,
    'Road Ahead pay period containing 2027-02-10 matches the hand Seaspan window',
    pay ? `${pay.payday} ${pay.start}–${pay.end}` : 'missing');
  const payLines = ((pay && pay.stage2 && pay.stage2.commitments && pay.stage2.commitments.lines) || []);
  const payPremium = payLines.filter(l => l.id === 'invented-premium' || /invented yearly premium/i.test(l.label || ''));
  const payWithout = (trajWithout && trajWithout.payPeriods || []).find(p =>
    p && p.start <= NEXT_DUE && NEXT_DUE <= p.end);
  ok(payPremium.length === 1 && payPremium[0].date === NEXT_DUE && near(payPremium[0].amount, PREMIUM),
    'that pay period lists the yearly bill once',
    payPremium[0] ? `${payPremium[0].date} ${payPremium[0].amount}` : 'missing');
  ok(payWithout && near(pay.stage2.commitments.amount - payWithout.stage2.commitments.amount, PREMIUM)
      && near(payWithout.stage2.result.amount - pay.stage2.result.amount, PREMIUM),
    'removing the yearly bill moves that pay-period stage2 result by $1,234.56 once');
}

console.log('\n=== Budget Jan 29-Feb 11 keeps the yearly bill in planned savings, not paycheck Bills ===');
{
  const options = { debts: live.debts, periods };
  const advice = F.recommend(plan, asOf, options);
  const without = clone(plan);
  without.bills = without.bills.filter(row => row.id !== 'invented-premium');
  const adviceWithout = F.recommend(without, asOf, options);
  const affected = advice.payPeriodViews.find(row => row.start === '2027-01-29');
  const comparison = adviceWithout.payPeriodViews.find(row => row.start === '2027-01-29');
  ok(affected && affected.end === '2027-02-11' && affected.timelineRole === 'future',
    'native Budget selected period is the future Jan 29-Feb 11 window');
  ok(affected && !affected.bills.some(row => row.id === 'invented-premium'),
    'the yearly bill is absent from selected-period Bills rows');
  ok(affected && comparison && ['incomeTotal', 'periodBillLoad', 'budgetHold', 'balanceAfterDeductions']
    .every(key => near(affected[key], comparison[key])),
    'the annual expense is not a second income/Bills/Household Budget/BAD term');
  ok(affected && near(affected.extraDebt.allocated, 0),
    'unproven savings funding cannot release the premium into extra-debt allocation');
  ok(affected && near(affected.bigPurchases.reduce((sum, row) => sum + row.allocation, 0), 0)
    && near(affected.afterBigPurchases, affected.balanceAfterDeductions),
    'unproven savings funding cannot release the premium into major purchases either');
  const native = F.expandEvents(plan, '2027-01-29', '2027-02-11').filter(e => e.id === 'invented-premium');
  ok(native.length === 1 && native[0].date === NEXT_DUE && near(-native[0].amount, PREMIUM)
    && native[0].confidence === 'estimated', 'one dated estimated obligation remains in the native walk');
  const current = advice.payPeriodViews.find(row => row.timelineRole === 'current');
  const currentWithout = adviceWithout.payPeriodViews.find(row => row.timelineRole === 'current');
  ok(current && currentWithout && ['incomeTotal', 'periodBillLoad', 'budgetHold', 'balanceAfterDeductions']
    .every(key => near(current[key], currentWithout[key])), 'canonical current-period figures are unchanged');
}

if (failures) {
  console.log('\n' + failures + ' failure(s)');
  process.exit(1);
}
console.log('\nYearly card-paid Savings bill proofs passed.');
