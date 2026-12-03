'use strict';
/* A canonical opening dated on a payday publishes the opening cash (opening)
 * apart from that cash plus the day's planned pay (#821 finish-line audit,
 * finding 14b). Invented world only.
 *
 * Forecast's payday allocation publishes available = opening cash + the pay
 * landing on the opening day: the money a payday plan may allocate. The dated
 * balance a page may print is the opening cash (opening), never that sum. When
 * the pay is already in the opening's bank evidence the two are equal. The
 * previous page's "Last trusted opening" block that printed it was removed
 * with that page (C1 S7); the published figures are checked here.
 *
 *   node test/test-payday-opening-dated-cash.js
 */
const F = require('../public/forecast.js');
const shaw = require('./fixtures/shaw-posted-identity');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};
const clone = x => JSON.parse(JSON.stringify(x));

const base = shaw('04', 'Shaw Cable');
const OPENING = base.data.plan.opening.asOf;                       // 2031-04-04
const CHEQUING = base.data.plan.startingCash.breakdown
  .filter(r => r.id !== 'savings').reduce((s, r) => s + r.value, 0);  // 500 + 100: the opening's household cash
const PAY = base.data.plan.income[0].amount;                        // 1000

// The dated world: canonical data only, no refresh.
const world = ({ payday, represented }) => {
  const plan = clone(base.data.plan);
  plan.income[0].anchor = payday ? OPENING : '2031-03-28';          // payday-dated opening, or not
  if (represented) plan.opening.representedEvents = [{ id: plan.income[0].id, date: OPENING }];
  return { meta: base.data.meta, plan, debts: [], revolvingExtra: [] };
};
const note = 'Current plan unavailable. The dated opening is stale.';
const advice = doc => F.recommend(doc.plan, OPENING, { debts: [], revolvingExtra: [],
  targetBuffer: doc.plan.defaults.targetBuffer, operatingPlan: 'unavailable', operatingPlanNote: note });

console.log('\n=== 1. payday-dated opening: the dated balance is the opening cash ===');
{
  const doc = world({ payday: true });
  const a = advice(doc).paydayAllocation;
  ok(a.opening === CHEQUING && a.todayIncome === PAY && a.available === CHEQUING + PAY,
    'Forecast still publishes opening cash, the day\'s pay and the allocatable total (payday plan unchanged)',
    `opening ${a.opening}, pay ${a.todayIncome}, available ${a.available}`);
}

console.log('\n=== 2. control: a non-payday opening is unchanged ===');
{
  const doc = world({ payday: false });
  const a = advice(doc).paydayAllocation;
  ok(a.todayIncome === 0 && a.available === CHEQUING && a.opening === CHEQUING, 'no pay lands on the opening day');
}

console.log('\n=== 3. the pay is already in the bank evidence: unchanged ===');
{
  const doc = world({ payday: true, represented: true });
  const a = advice(doc).paydayAllocation;
  ok(a.todayIncome === 0 && a.available === a.opening, 'the represented pay is not added to the opening');
}

if (failures) { console.log(`\n${failures} FAILED`); process.exit(1); }
console.log('\nAll payday-opening-dated-cash checks passed.');
