'use strict';
// One funding schedule, no second one (authority defect from the contradiction
// sweep). The old Today sheet's "Nest Money funding plan" re-ran Forecast's
// older cash-walk chain on the page, so on the invented Budget surface it
// printed School trip $400 on Aug 28 while Forecast's published pay-period
// funding said $195 + $205. The old page and its sheet were removed (C1 S7);
// what stays is the authority itself: the schedule Forecast publishes on the
// current period is cut from the same selected-Budget walk as every period's
// plannedCostFunding, so the two agree row for row and in trust. The advice
// is the one the Stack page computes from the served document. Invented data
// only; every expected figure below is read from Forecast's published periods
// and the hand-written fixture costs (School trip 400 due Sep 12, Winter tires
// 900 due Oct 15).
const assert = require('node:assert/strict');
const fx = require('./fixtures/budget-surface-data');
const { loadStackPage } = require('./lib/budget-page-harness');

let failures = 0;
function ok(cond, msg, detail) {
  console.log(`${cond ? '  PASS' : '  FAIL'}  ${msg}${!cond && detail ? `  — ${detail}` : ''}`);
  if (!cond) failures++;
}

// The recommendation the Stack page itself computes from the served document.
async function periodsOf(served) {
  const page = await loadStackPage({ data: served });
  assert.equal(page.status(), 'rendered', 'the Stack page renders the served document');
  return page.context().recommendation.payPeriodViews;
}

(async () => {
  console.log('\n=== the published schedule and the published pay periods agree ===');
  {
    const periods = await periodsOf(fx.served());
    const published = (role, id) => periods.find(row => row.timelineRole === role).plannedCostFunding.items.find(item => item.id === id).contribution;
    const next = periods.find(row => row.timelineRole === 'next');
    // Hand-written control: the invented costs (400 + 900) and the first full
    // period's published split, which is not the whole 400 the sheet used to print.
    const schoolNext = published('next', 'school-trip');
    ok(next.start === '2026-08-28' && schoolNext > 0 && schoolNext < 400,
      'Forecast publishes a split for the Aug 28 period, not the whole $400 (control)', String(schoolNext));
    ok(next.plannedCostFunding.trust === 'estimated', 'the period still publishes its estimated trust');
    const schedule = periods.find(row => row.timelineRole === 'current').paydaySchedule;
    const payday = schedule.paydays.find(row => row.payday === next.start);
    ok(payday && Math.round(payday.contribution * 100) === Math.round(next.plannedCostFunding.contribution * 100),
      'the schedule row for the Aug 28 payday equals the published period contribution');
    // Winter tires: no funding this payday, as published.
    ok(published('next', 'winter-tires') === 0, 'Winter tires receives nothing this payday, as published');
    // Every published payday row of the schedule equals its period's contribution.
    const rows = schedule.paydays.filter(row => periods.some(period => period.start === row.payday && period.plannedCostFunding.status === 'ready'));
    ok(schedule.status === 'ready' && rows.length >= 6 && rows.every(row =>
      Math.round(row.contribution * 100) === Math.round(periods.find(period => period.start === row.payday).plannedCostFunding.contribution * 100)),
    'every payday row of the published schedule equals its period contribution (' + rows.length + ' rows)');
    // One trust rule: the schedule's own trust and every payday row equal what each period publishes.
    ok(rows.every(row => row.trust === periods.find(period => period.start === row.payday).plannedCostFunding.trust)
      && schedule.fundingTrust === next.plannedCostFunding.trust,
    'the schedule fundingTrust and every payday row trust equal the periods published funding trust',
    schedule.fundingTrust + ' vs ' + next.plannedCostFunding.trust);
  }

  console.log('\n=== one estimated source leaves the funding trust consistent ===');
  {
    // Both planned costs and the partner pay are confirmed here, so the schedule's own trust is
    // calculated; the invented hydro bill (estimated) is the only estimated Budget input. Each period
    // publishes its funding as estimated (the Budget's trust is part of it).
    const data = fx.served();
    data.plan.commitments.forEach(row => { row.confidence = 'confirmed'; });
    data.plan.income.find(row => row.id === 'partner').confidence = 'confirmed';
    ok(data.plan.bills.filter(row => row.confidence === 'estimated').map(row => row.id).join() === 'hydro',
      'control: hydro is the only estimated input');
    const periods = await periodsOf(data);
    const schedule = periods.find(row => row.timelineRole === 'current').paydaySchedule;
    const later = periods.filter(row => row.timelineRole !== 'past' && row.plannedCostFunding.status === 'ready');
    ok(later.length >= 6 && later.every(row => row.plannedCostFunding.trust === 'estimated'),
      'every ready period publishes its funding as estimated (' + later.length + ' periods)');
    ok(schedule.fundingTrust === 'estimated' && schedule.paydays.every(row => row.trust === 'estimated'),
      'the published schedule and every payday row carry that same trust', schedule.fundingTrust);
  }

  console.log('\n=== withheld funding is withheld on every period and in the schedule ===');
  {
    const periods = await periodsOf(fx.served({ withUndatedCost: true }));
    const schedule = periods.find(row => row.timelineRole === 'current').paydaySchedule;
    ok(periods.filter(row => row.timelineRole !== 'past').every(row => row.plannedCostFunding.status === 'unavailable')
      && schedule.status === 'unavailable' && schedule.paydays.length === 0,
    'an undated planned cost withholds every period funding and the schedule alike');
  }

  console.log('\n=== a payday that is today still publishes its schedule row ===');
  {
    // Same invented household with the payroll anchor moved so Aug 20 is itself a payday:
    // the schedule's first row is the live date.
    const data = fx.served();
    data.plan.income[0].anchor = '2026-08-20';
    const periods = await periodsOf(data);
    const schedule = periods.find(row => row.timelineRole === 'current').paydaySchedule;
    const first = schedule.paydays[0];
    const own = periods.find(row => row.start === first.payday).plannedCostFunding;
    ok(schedule.status === 'ready' && first.payday === schedule.asOf && own.status === 'ready',
      'control: the schedule is ready and its first payday is today', schedule.status + ' ' + first.payday + ' ' + schedule.asOf);
    ok(['calculated', 'estimated'].includes(first.trust) && first.trust === own.trust,
      'the live-date row carries the period published trust, not null', String(first.trust));
  }

  if (failures) { console.log(`\n${failures} CHECK(S) FAILED`); process.exit(1); }
  console.log('\nALL CHECKS PASSED');
})().catch(error => { console.error(error); process.exit(1); });
