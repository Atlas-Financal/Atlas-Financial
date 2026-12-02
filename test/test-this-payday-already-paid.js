'use strict';
/* This-payday already-paid set, and cancelled CMAW dues drop.
 *
 * Independent of thisPaydayPaidFrom / alreadyPaidHtml: payday-date
 * expandEvents plus representedEvents decide what that cheque already
 * paid. Independently enumerated 15ths decide that cancelled CMAW dues
 * are gone. Synthetic cents are unlike live household figures (L-006).
 */
const F = require('../public/forecast.js');
const data = require('../data.json');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};
const near = (a, b, eps = 0.005) => Math.abs(Number(a) - Number(b)) <= eps;

const PAYDAY = '2026-08-28';
const AS_OF = '2026-08-29';
const PRIOR = '2026-08-19';
const PAYROLL = 1111.11;
const MORTGAGE = 1234.56;
const FIT = 13.13;
const CHILD = 77.77;
const BCAA = 55.55;
const TRAVEL = 18.18;
const FEES = 44.44;


function syntheticPlan() {
  return {
    windowDays: 40,
    defaults: { targetBuffer: 0 },
    startingCash: { amount: 4000 },
    opening: {
      asOf: AS_OF,
      priorAsOf: PRIOR,
      representedEvents: [
        { id: 'payroll', date: PAYDAY },
        { id: 'mortgage', date: PAYDAY },
        { id: 'fit4less', date: PAYDAY },
        { id: 'childBenefit', date: '2026-08-20' },
        { id: 'bcaa-aug15-outstanding', date: '2026-08-16' },
      ],
    },
    income: [
      {
        id: 'payroll', label: 'Payroll — Seaspan', frequency: 'biweekly',
        anchor: '2026-08-14', amount: PAYROLL, confidence: 'confirmed',
      },
      {
        id: 'childBenefit', label: 'Canada child benefit', frequency: 'monthly',
        day: 20, amount: CHILD, confidence: 'confirmed',
      },
    ],
    obligations: [
      {
        id: 'mortgage', label: 'Mortgage', frequency: 'biweekly',
        anchor: '2026-08-14', amount: MORTGAGE, confidence: 'confirmed',
        debtId: 'mortgage', effect: 'payment',
      },
      {
        id: 'travel', label: 'Travel Visa minimum', frequency: 'monthly',
        day: 26, amount: TRAVEL, confidence: 'confirmed',
        debtId: 'travelvisa', effect: 'payment',
      },
    ],
    bills: [
      {
        id: 'fit4less', label: 'Fit4Less membership', frequency: 'biweekly',
        anchor: '2026-08-14', amount: FIT, confidence: 'confirmed',
      },
      {
        id: 'tdfees', label: 'TD account fees (two accounts)', frequency: 'monthly',
        day: 30, amount: FEES, confidence: 'confirmed',
      },
      {
        id: 'bcaa-aug15-outstanding',
        label: 'BCAA insurance — 15 August posting unknown',
        frequency: 'once', date: '2026-08-16', amount: BCAA, confidence: 'confirmed',
      },
    ],
    commitments: [],
    budget: { categories: [] },
  };
}

function independentPaydayPaid(plan, payday) {
  const represented = new Set(
    ((plan.opening && plan.opening.representedEvents) || [])
      .filter(row => row && row.id && row.date)
      .map(row => row.id + '@' + row.date)
  );
  const events = F.expandEvents(plan, payday, payday, { keepRepresented: true });
  const inflows = events.filter(e => e && e.kind === 'income' && e.date === payday
    && represented.has(e.id + '@' + e.date));
  const bills = events.filter(e => e && e.amount < 0 && e.kind !== 'income'
    && e.date === payday && represented.has(e.id + '@' + e.date));
  return { inflows, bills, represented };
}

console.log('=== this-payday already-paid is the cheque date, not the whole period ===');
{
  const plan = syntheticPlan();
  const indep = independentPaydayPaid(plan, PAYDAY);
  ok(indep.inflows.length === 1 && indep.inflows[0].id === 'payroll'
      && near(indep.inflows[0].amount, PAYROLL),
    'independent payday-date stream has Seaspan in only');
  ok(indep.bills.some(e => e.id === 'mortgage' && near(-e.amount, MORTGAGE))
      && indep.bills.some(e => e.id === 'fit4less' && near(-e.amount, FIT))
      && indep.bills.length === 2,
    'independent payday-date stream has mortgage and Fit4Less paid only');
  ok(!indep.inflows.some(e => e.id === 'childBenefit')
      && !indep.bills.some(e => e.id === 'bcaa-aug15-outstanding'),
    'independent payday-date stream omits Aug 20 child benefit and Aug 16 BCAA');

  const action = F.currentPeriodAction(plan, AS_OF, {
    targetBuffer: 0,
    representedEvents: plan.opening.representedEvents,
  });
  ok(action.thisPayday === PAYDAY, 'thisPayday is the Aug 28 cheque date');
  const paidIds = [
    ...(action.thisPaydayPaid.inflows || []).map(r => r.id),
    ...(action.thisPaydayPaid.bills || []).map(r => r.id),
  ].sort();
  ok(JSON.stringify(paidIds) === JSON.stringify(['fit4less', 'mortgage', 'payroll'].sort()),
    'thisPaydayPaid is Seaspan, mortgage, Fit4Less',
    paidIds.join(','));
  ok(!(action.thisPaydayPaid.inflows || []).some(r => r.id === 'childBenefit'),
    'Aug 20 child benefit is not this payday already paid');
  ok(!(action.thisPaydayPaid.bills || []).some(r => r.id === 'bcaa-aug15-outstanding'),
    'Aug 16 BCAA is not this payday already paid');
  const dueIds = (action.thisPaydayDue || []).map(r => r.id).sort();
  ok(!dueIds.includes('travel') && dueIds.includes('tdfees'),
    'TD fees are due in this period and the prior-period minimum is absent',
    dueIds.join(','));
  ok(!dueIds.includes('bcaa-aug15-outstanding') && !dueIds.includes('mortgage')
      && !dueIds.includes('fit4less'),
    'previous-cycle BCAA and paid payday bills are not still due',
    dueIds.join(','));
}

console.log('\n=== identified extra card payment on payday settles the min ===');
{
  const EXTRA = 40.4;
  const DUE = '2026-08-26';
  const plan = syntheticPlan();
  plan.opening.representedEvents = plan.opening.representedEvents.concat([
    { id: 'travel', date: DUE },
  ]);
  const opts = {
    targetBuffer: 0,
    representedEvents: plan.opening.representedEvents,
    currentPeriodActuals: {
      representedActuals: [
        { id: 'payroll', date: PAYDAY, actual: -PAYROLL, postedOn: PAYDAY },
        { id: 'travel', date: DUE, actual: -EXTRA, postedOn: PAYDAY },
      ],
      transactions: [],
      pendingCoverage: 'complete',
      transactionCoverage: 'complete',
    },
  };
  const events = F.expandEvents(plan, DUE, DUE, { keepRepresented: true });
  const travelEvent = events.find(e => e.id === 'travel' && e.date === DUE);
  ok(travelEvent && near(-travelEvent.amount, TRAVEL),
    'independent schedule still has the Travel Visa min on Aug 26');
  ok(EXTRA + 0.005 >= TRAVEL && !near(EXTRA, TRAVEL),
    'observed card credit covers the min and is not the scheduled $');

  const action = F.currentPeriodAction(plan, AS_OF, opts);
  const paidTravel = (action.thisPaydayPaid.bills || [])
    .find(r => r.id === 'travel');
  ok(paidTravel && paidTravel.date === PAYDAY
      && near(paidTravel.movement, -EXTRA),
    'already paid shows the extra payment on the payday posting date as money out');
  ok(!(action.thisPaydayDue || []).some(r => r.id === 'travel'),
    'covered Travel Visa min leaves still due');
  ok((action.thisPaydayPaid.inflows || []).some(r => r.id === 'payroll'
      && near(r.movement, PAYROLL)),
    'Seaspan glance movement is money in even when the packet actual is a credit-signed debit');
  ok(!(action.thisPaydayPaid.inflows || []).some(r => r.id === 'childBenefit'),
    'mid-period child benefit is still not dumped onto this payday');

  const control = F.currentPeriodAction(syntheticPlan(), AS_OF, {
    targetBuffer: 0,
    representedEvents: syntheticPlan().opening.representedEvents,
  });
  ok(!(control.thisPaydayDue || []).some(r => r.id === 'travel')
      && !(control.thisPaydayPaid.bills || []).some(r => r.id === 'travel'),
    'without payment evidence the prior minimum is neither due nor marked paid on this payday');

}

console.log('\n=== cancelled CMAW dues are gone from Plan/Forecast bills ===');
{
  const plan = data.plan;
  const outstandingId = 'uniondues-aug15-outstanding';
  ok(!(plan.bills || []).some(b => b.id === 'uniondues' || b.id === outstandingId
      || /cmaw/i.test(b.label || '')),
    'canonical bills have no CMAW or uniondues row');
  const asOf = data.meta.asOf;
  const events = F.expandEvents(plan, '2026-08-16', '2027-08-15', {});
  const cmaw = events.filter(e => e.id === 'uniondues' || e.id === outstandingId
    || /cmaw|union dues/i.test(e.label || ''));
  ok(cmaw.length === 0, 'Forecast emits no CMAW cash event, including August',
    cmaw.map(e => e.id + '@' + e.date).join(','));
  function monthlyFifteenths(startIso, endIso) {
    const out = [];
    let [year, month] = startIso.split('-').map(Number);
    const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
    const pad = n => String(n).padStart(2, '0');
    for (;;) {
      const iso = year + '-' + pad(month) + '-' + pad(Math.min(15, daysInMonth(year, month)));
      if (iso > endIso) break;
      if (iso >= startIso) out.push(iso);
      month += 1;
      if (month > 12) { month = 1; year += 1; }
    }
    return out;
  }
  const fifteenths = monthlyFifteenths('2026-08-15', '2027-08-15');
  ok(fifteenths[0] === '2026-08-15' && fifteenths.length >= 12,
    'independent calendar still lists the 15ths');
  ok(!fifteenths.some(iso => events.some(e => e.date === iso && near(-e.amount, 25)
      && /cmaw|union/i.test((e.id || '') + (e.label || '')))),
    'none of those 15ths is a $25 CMAW cash event');
  ok(!/uniondues-aug15-outstanding/.test(JSON.stringify(plan.bills)),
    'the posting-unknown stub id is gone from bills');
}

if (failures) {
  console.error(`\n${failures} CHECK(S) FAILED`);
  process.exit(1);
}
console.log('ALL CHECKS PASSED');
