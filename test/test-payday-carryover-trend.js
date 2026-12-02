'use strict';
/* Chronological Payday carryover trend (L-002 / L-006).
 *
 * Independent of the trend assembler as the specification:
 * Seaspan is +14 calendar days from the 2026-08-14 ACCOUNT_FACTS anchor.
 * Each plotted amount must equal the incumbent pastPeriodViews carryover
 * for that completed period. Unknown stays unknown; genuine $0 stays $0;
 * a known negative stays negative and prints as a deficit, not leftover.
 * Synthetic leftover / salary / bills, not live household cents. The old page's
 * trend printer was removed with that page (C1 S7); the published trend stays.
 *
 * `node test/test-payday-carryover-trend.js`
 */
const F = require('../public/forecast.js');
const { sourceText } = require('./test-source-text');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};
const near = (a, b, eps = 0.005) => Math.abs((Number(a) || 0) - (Number(b) || 0)) <= eps;
const iso = (y, m, d) =>
  `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
function addCalendarDays(date, n) {
  const [y, m, d] = String(date).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return iso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}
function seaspanOnOrBefore(day) {
  let t = ANCHOR;
  while (t > day) t = addCalendarDays(t, -14);
  while (addCalendarDays(t, 14) <= day) t = addCalendarDays(t, 14);
  return t;
}
function independentCycle(asOf) {
  const start = seaspanOnOrBefore(asOf);
  const next = addCalendarDays(start, 14);
  return { start, end: addCalendarDays(next, -1), nextPayday: next };
}
function roundCent(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}
const ANCHOR = '2026-08-14';
const AS_OF = '2026-09-09';
const PAYDAY_AS_OF = '2026-09-11';
const CARRY = 1000;
const ZERO_CARRY = 0;
const MORNING_CASH = 1800;
const DALE = 4000;
const AMANDA = 2000;

const debts = [
  { id: 'triangle', label: 'Triangle', secured: false, structure: 'Revolving',
    balance: 2000, rate: 21.99, payment: 250, pending: 0 },
];

function trendPlan(asOf, snapshot, cash) {
  return {
    defaults: { targetBuffer: 500 },
    startingCash: {
      breakdown: [{
        id: 'chequing-a', label: 'BILLS ACCOUNT', value: cash, class: 'spendable',
      }, { id: 'chequing-b', value: 0 }],
    },
    opening: snapshot
      ? { asOf, paydaySnapshot: snapshot }
      : { asOf },
    nextDollar: { policy: 'true-surplus-highest-interest', provenance: 'owner-stated' },
    income: [
      {
        id: 'payroll', label: 'Payroll — Seaspan', frequency: 'biweekly',
        anchor: ANCHOR, amount: DALE, confidence: 'confirmed',
      },
      {
        id: 'amandaSalary15', label: 'Amanda salary — 15th', frequency: 'monthly',
        day: 15, amount: AMANDA, confidence: 'confirmed',
      },
    ],
    bills: [],
    obligations: [],
    commitments: [],
    budget: { categories: [] },
  };
}

function snapshotAt(payday, opening) {
  return { periodStart: payday, asOf: payday, opening };
}

function recommendAt(plan, asOf, snapshot) {
  return F.recommend(plan, asOf, {
    targetBuffer: 500,
    debts,
    paydaySnapshot: snapshot || (plan.opening && plan.opening.paydaySnapshot),
  });
}

function pastByStart(advice, start) {
  return ((advice && advice.pastPeriodViews) || []).find(p => p && p.start === start) || null;
}

function trendByPayday(advice, payday) {
  return ((advice && advice.paydayCarryoverTrend && advice.paydayCarryoverTrend.points) || [])
    .find(p => p && p.payday === payday) || null;
}

const { readForecastSource } = require('./lib/engine-source');
const forecastSrc = sourceText(readForecastSource());

console.log('=== 1. trend copies incumbent carryover in independent chronological order ===');
{
  const current = independentCycle(AS_OF);
  const previous = independentCycle(addCalendarDays(current.start, -1));
  const earlier = independentCycle(addCalendarDays(previous.start, -1));
  ok(current.start === '2026-08-28' && previous.start === '2026-08-14'
      && earlier.start === '2026-07-31',
    'independent Seaspan grid is Jul 31 / Aug 14 / Aug 28');
  const snap = snapshotAt(current.start, CARRY);
  const plan = trendPlan(AS_OF, snap, 2300);
  const frozen = JSON.stringify(plan);
  const advice = recommendAt(plan, AS_OF, snap);
  ok(frozen === JSON.stringify(plan), 'recommend does not mutate the plan');
  const points = (advice.paydayCarryoverTrend && advice.paydayCarryoverTrend.points) || [];
  ok(points.length >= 2, 'Forecast publishes at least two completed-period trend points',
    'count=' + points.length);
  const dates = points.map(p => p.payday);
  const sorted = dates.slice().sort();
  ok(JSON.stringify(dates) === JSON.stringify(sorted),
    'trend points are oldest-to-newest by payday', dates.join(' → '));
  const prevPoint = trendByPayday(advice, previous.nextPayday);
  const earlyPoint = trendByPayday(advice, earlier.nextPayday);
  const prevPast = pastByStart(advice, previous.start);
  const earlyPast = pastByStart(advice, earlier.start);
  ok(prevPoint && prevPast, 'previous completed period is on both the trend and pastPeriodViews');
  ok(earlyPoint && earlyPast, 'earlier completed period is on both the trend and pastPeriodViews');
  ok(prevPoint.known === true && near(prevPoint.amount, CARRY),
    'Aug 28 trend amount is the recorded snapshot leftover',
    String(prevPoint && prevPoint.amount));
  ok(near(prevPoint.amount, prevPast.paydayCarryover),
    'Aug 28 trend amount equals incumbent pastPeriodViews carryover, not a second calculation');
  ok(earlyPoint.known !== true && earlyPoint.amount == null,
    'Jul 31–Aug 13 unknown carryover stays null on the trend');
  ok(earlyPast.paydayCarryoverKnown !== true && earlyPast.paydayCarryover == null,
    'incumbent pastPeriodViews also omits that unknown carryover');
  ok(earlyPoint.amount !== 0,
    'unknown is not stored as numeric 0');
  const idxEarly = dates.indexOf(earlier.nextPayday);
  const idxPrev = dates.indexOf(previous.nextPayday);
  ok(idxEarly >= 0 && idxPrev > idxEarly,
    'unknown earlier payday still sorts before the later known payday');
}

console.log('\n=== 2. genuine $0 is distinguishable from unknown ===');
{
  const payday = PAYDAY_AS_OF;
  const current = independentCycle(payday);
  ok(current.start === payday, 'independent grid places Sep 11 as a Seaspan payday');
  const previous = independentCycle(addCalendarDays(payday, -1));
  const earlier = independentCycle(addCalendarDays(previous.start, -1));
  const snap = snapshotAt(previous.start, ZERO_CARRY);
  const plan = trendPlan(payday, snap, MORNING_CASH);
  const advice = recommendAt(plan, payday, snap);
  const morningPoint = trendByPayday(advice, payday);
  const zeroPoint = trendByPayday(advice, previous.start);
  const unknownPoint = trendByPayday(advice, earlier.start);
  const morningPast = pastByStart(advice, previous.start);
  const zeroPast = pastByStart(advice, earlier.start);
  ok(morningPoint && morningPoint.known === true && near(morningPoint.amount, MORNING_CASH),
    'Sep 11 payday-morning leftover is the morning spendable cash',
    String(morningPoint && morningPoint.amount));
  ok(near(morningPoint.amount, morningPast.paydayCarryover),
    'Sep 11 trend amount equals incumbent pastPeriodViews carryover');
  ok(zeroPoint && zeroPoint.known === true && zeroPoint.amount === 0,
    'Aug 28 recorded $0 leftover is known $0, not omitted');
  ok(zeroPast && zeroPast.paydayCarryoverKnown === true && zeroPast.paydayCarryover === 0,
    'incumbent pastPeriodViews also keeps genuine $0');
  ok(unknownPoint && unknownPoint.known !== true && unknownPoint.amount == null,
    'Aug 14 boundary with no payday-boundary cash stays unknown');
  ok(zeroPoint.known === true && unknownPoint.known !== true,
    'known $0 and unknown are different trend states');
  const dates = ((advice.paydayCarryoverTrend && advice.paydayCarryoverTrend.points) || [])
    .map(p => p.payday);
  ok(dates.indexOf(earlier.start) < dates.indexOf(previous.start)
      && dates.indexOf(previous.start) < dates.indexOf(payday),
    'unknown, $0, and morning cash appear in independent chronological order',
    dates.join(' → '));
}

console.log('\n=== 3. Forecast publishes the trend values in independent order ===');
{
  const payday = PAYDAY_AS_OF;
  const previous = independentCycle(addCalendarDays(payday, -1));
  const earlier = independentCycle(addCalendarDays(previous.start, -1));
  const snap = snapshotAt(previous.start, ZERO_CARRY);
  const plan = trendPlan(payday, snap, MORNING_CASH);
  const advice = recommendAt(plan, payday, snap);
  const expected = ((advice.paydayCarryoverTrend && advice.paydayCarryoverTrend.points) || []).map(p => p.payday);
  ok(expected.indexOf(earlier.start) >= 0 && expected.indexOf(earlier.start) < expected.indexOf(previous.start)
      && expected.indexOf(previous.start) < expected.indexOf(payday),
    'Forecast.paydayCarryoverTrend order follows the independent Seaspan grid', expected.join(' → '));
  const unknownPoint = trendByPayday(advice, earlier.start);
  const zeroPoint = trendByPayday(advice, previous.start);
  const morningPoint = trendByPayday(advice, payday);
  ok(unknownPoint && unknownPoint.known !== true && unknownPoint.amount == null,
    'unknown period is published as unknown, not $0');
  ok(zeroPoint && zeroPoint.known === true && near(zeroPoint.amount, 0) && zeroPoint.amount === 0,
    'genuine $0 is published as a known zero');
  ok(morningPoint && morningPoint.known === true && near(morningPoint.amount, MORNING_CASH),
    'payday-morning leftover is the incumbent dollar amount');
  const assembler = /function planPaydayCarryoverTrend\([\s\S]*?\n  \}/.exec(forecastSrc);
  ok(assembler && !/paydayBoundaryCash|establishPaydaySnapshot/.test(assembler[0]),
    'the trend assembler copies pastPeriodViews carryover and does not re-walk payday cash');
}

console.log('\n=== 4. recommending again does not mutate Forecast outputs ===');
{
  const snap = snapshotAt(independentCycle(AS_OF).start, CARRY);
  const plan = trendPlan(AS_OF, snap, 2300);
  const before = JSON.stringify(plan);
  const first = recommendAt(plan, AS_OF, snap);
  const firstPast = JSON.stringify(first.pastPeriodViews);
  const firstTrend = JSON.stringify(first.paydayCarryoverTrend);
  const firstCal = JSON.stringify(first.defaultView && first.defaultView.calendarPeriods);
  const firstWeekly = first.weekly;
  const second = recommendAt(plan, AS_OF, snap);
  ok(before === JSON.stringify(plan),
    'recommending twice does not mutate the plan');
  ok(firstPast === JSON.stringify(second.pastPeriodViews),
    'a second recommend reprints the same completed-period carryover');
  ok(firstTrend === JSON.stringify(second.paydayCarryoverTrend),
    'a second recommend reprints the same carryover trend');
  ok(firstCal === JSON.stringify(second.defaultView.calendarPeriods),
    'trend presentation does not rewrite current calendar periods');
  ok(firstWeekly === second.weekly,
    'trend presentation does not change the weekly cap');
  ok(firstPast === JSON.stringify(first.pastPeriodViews)
      && firstTrend === JSON.stringify(first.paydayCarryoverTrend),
    'rendering the trend does not mutate the first Forecast result in place');
}

console.log('\n=== 5. known negative carryover is a deficit, not leftover ===');
{
  const DEFICIT = -250;
  const LEFTOVER = 400;
  const current = independentCycle(AS_OF);
  const previous = independentCycle(addCalendarDays(current.start, -1));
  const earlier = independentCycle(addCalendarDays(previous.start, -1));
  ok(previous.nextPayday === '2026-08-28' && earlier.nextPayday === '2026-08-14',
    'independent Seaspan grid still dates the recorded snapshot at Aug 28');
  const snap = snapshotAt(previous.nextPayday, DEFICIT);
  const plan = trendPlan(AS_OF, snap, 2300);
  const advice = recommendAt(plan, AS_OF, snap);
  const deficitPoint = trendByPayday(advice, previous.nextPayday);
  const unknownPoint = trendByPayday(advice, earlier.nextPayday);
  const deficitPast = pastByStart(advice, previous.start);
  ok(deficitPoint && deficitPoint.known === true && near(deficitPoint.amount, DEFICIT),
    'recorded negative snapshot leftover stays negative on the Forecast trend',
    String(deficitPoint && deficitPoint.amount));
  ok(deficitPoint.amount < 0 && deficitPoint.amount !== Math.abs(DEFICIT),
    'Forecast does not flip a known deficit to leftover');
  ok(near(deficitPoint.amount, deficitPast.paydayCarryover),
    'negative trend amount equals incumbent pastPeriodViews carryover');
  ok(unknownPoint && unknownPoint.known !== true && unknownPoint.amount == null,
    'unknown earlier payday stays unknown beside the deficit');

}

if (failures) {
  console.error(`\n${failures} CHECK(S) FAILED`);
  process.exit(1);
}
console.log('\nALL CHECKS PASSED');
