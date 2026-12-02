'use strict';
/* Decision-desk authority guards retained through C1 S7.
 * The fixtures removed from this suite supplied their own figures to the
 * classic formatter. Forecast owns the corresponding funding decisions.
 */
const fs = require('fs');
const path = require('path');
const { sourceText } = require('./test-source-text');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) {
    failures++;
    console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`);
  } else {
    console.log(`  PASS  ${label}${detail ? ' — ' + detail : ''}`);
  }
};
const read = file => sourceText(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'));
const raw = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

console.log('=== Decision-desk authority boundaries ===');
{
  const planSrc = read('public/plan.js');
  const helpers = [
    'function cashGlanceHtml',
    'function mustLeaveHtml',
    'function extraDebtGlanceHtml',
    'function spendDecisionHtml',
    'function futureGravityHtml',
    'function budgetSurfaceParts',
    'function budgetTodayCashCardHtml',
    'function budgetPayPeriodContentHtml',
  ];
  for (const name of helpers) {
    const fn = new RegExp(name + '\\([\\s\\S]*?\\n\\}').exec(planSrc);
    ok(!!fn, `${name} is a bounded formatter`);
    ok(fn && !/\bForecast\.[A-Za-z]+\s*\(/.test(fn[0]),
      `${name} calls no Forecast function`);
    ok(fn && !/\.reduce\(|monthlyFromWeekly|projectDebts|fundingSequence/.test(fn[0]),
      `${name} does not total, convert, or walk debts`);
  }
  const household = raw('public/household-view.js');
  ok(!/Forecast\s*\./.test(household) && !/paydayAllocation|currentPeriodAction/.test(household),
    'the readability layer still does not become a planner');
  // The today and payday decision formatters had no caller and were deleted;
  // the spend decision is the one the live renderer emits.
  ok(/data-spend-decision/.test(planSrc),
    'the spend decision is emitted by the Forecast-consuming renderer');
}

if (failures) {
  console.error(`\n${failures} CHECK(S) FAILED`);
  process.exit(1);
}
console.log('\nALL CHECKS PASSED');
