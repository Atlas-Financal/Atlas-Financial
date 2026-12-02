'use strict';
const F = require('../public/forecast');
const fx = require('./fixtures/budget-surface-data');
function ok(cond, msg, detail) {
  console.log(`${cond ? '  PASS' : '  FAIL'}  ${msg}${!cond && detail ? `  — ${detail}` : ''}`);
  if (!cond) failures++;
}
let failures = 0;
function payPeriods(data) {
  return F.recommend(data.plan, data.meta.asOf, F.budgetRecommendInputs(data, { knobs: data.plan.defaults, periods: data.periods })).payPeriodViews;
}

console.log('\n=== published payday contributions reconcile with period funding ===');
{
  const periods = payPeriods(fx.served());
  const published = (role, id) => periods.find(row => row.timelineRole === role).plannedCostFunding.items.find(item => item.id === id).contribution;
  const next = periods.find(row => row.timelineRole === 'next');
  const byStart = (start, id) => periods.find(row => row.start === start).plannedCostFunding.items.find(item => item.id === id).contribution;
  // Hand-written control: the invented costs (400 + 900) and the first full
  // period's published split, which is not the whole 400 the sheet used to print.
  const schoolNext = published('next', 'school-trip');
  ok(next.start === '2026-08-28' && schoolNext > 0 && schoolNext < 400,
    'Forecast publishes a split for the Aug 28 period, not the whole $400 (control)', String(schoolNext));
  ok(next.plannedCostFunding.trust === 'estimated', 'the period still publishes its estimated trust');
  const schedule = periods.find(row => row.timelineRole === 'current').paydaySchedule;
  const tiresNext = byStart('2026-09-25', 'winter-tires');
  ok(published('next', 'winter-tires') === 0 && tiresNext > 0, 'winter tires starts funding on a later payday');
  // Every published payday row of the schedule equals its period's contribution.
  const rows = schedule.paydays.filter(row => periods.some(period => period.start === row.payday && period.plannedCostFunding.status === 'ready'));
  ok(schedule.status === 'ready' && rows.length >= 6 && rows.every(row =>
    Math.round(row.contribution * 100) === Math.round(periods.find(period => period.start === row.payday).plannedCostFunding.contribution * 100)),
    'every payday row of the published schedule equals its period contribution (' + rows.length + ' rows)');
  // One trust rule: the schedule's own trust and every payday row equal what each period publishes.
  ok(rows.every(row => row.trust === periods.find(period => period.start === row.payday).plannedCostFunding.trust)
    && schedule.fundingTrust === next.plannedCostFunding.trust,
    'the schedule fundingTrust and every payday row trust equal the periods\' published funding trust',
    schedule.fundingTrust + ' vs ' + next.plannedCostFunding.trust);
}

console.log('\n=== one estimated source propagates to schedule trust ===');
{
  // Both planned costs and the partner pay are confirmed here, so the schedule's own trust is
  // calculated; the invented hydro bill (estimated) is the only estimated Budget input. Each period
  // publishes its funding as estimated (the Budget's trust is part of it), and the Today sheet must
  // continue to show the published amounts without the internal trust tag.
  const data = fx.served();
  data.plan.commitments.forEach(row => { row.confidence = 'confirmed'; });
  data.plan.income.find(row => row.id === 'partner').confidence = 'confirmed';
  ok(data.plan.bills.filter(row => row.confidence === 'estimated').map(row => row.id).join() === 'hydro',
    'control: hydro is the only estimated input');
  const periods = payPeriods(data);
  const schedule = periods.find(row => row.timelineRole === 'current').paydaySchedule;
  const later = periods.filter(row => row.timelineRole !== 'past' && row.plannedCostFunding.status === 'ready');
  ok(later.length >= 6 && later.every(row => row.plannedCostFunding.trust === 'estimated'),
    'every ready period publishes its funding as estimated (' + later.length + ' periods)');
  ok(schedule.fundingTrust === 'estimated' && schedule.paydays.every(row => row.trust === 'estimated'),
    'the published schedule and every payday row carry that same trust', schedule.fundingTrust);
}

console.log('\n=== undated costs withhold period and schedule funding ===');
{
  const periods = payPeriods(fx.served({ withUndatedCost: true }));
  const schedule = periods.find(row => row.timelineRole === 'current').paydaySchedule;
  ok(periods.filter(row => row.timelineRole !== 'past').every(row => row.plannedCostFunding.status === 'unavailable')
    && schedule.status === 'unavailable' && schedule.paydays.length === 0,
    'an undated planned cost withholds every period funding and the schedule alike');
}

console.log('\n=== the schedule includes the current payday ===');
{
  // Same invented household with the payroll anchor moved so Aug 20 is itself a payday:
  // the schedule's first row is the live date, which the page reads row trust for.
  const data = fx.served();
  data.plan.income[0].anchor = '2026-08-20';
  const periods = payPeriods(data);
  const schedule = periods.find(row => row.timelineRole === 'current').paydaySchedule;
  const first = schedule.paydays[0];
  const own = periods.find(row => row.start === first.payday).plannedCostFunding;
  ok(schedule.status === 'ready' && first.payday === schedule.asOf && own.status === 'ready',
    'control: the schedule is ready and its first payday is today', schedule.status + ' ' + first.payday + ' ' + schedule.asOf);
  ok(['calculated', 'estimated'].includes(first.trust) && first.trust === own.trust,
    'the live-date row carries the period\'s published trust, not null', String(first.trust));
}

if (failures) { console.log(`\n${failures} CHECK(S) FAILED`); process.exit(1); }
console.log('\nALL CHECKS PASSED');
