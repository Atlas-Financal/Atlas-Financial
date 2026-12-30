'use strict';
// Archive read failures withhold rebuilt periods on Stack. A captured close
// remains readable during the same outage. The archive reader uses a fake store.
const assert = require('node:assert/strict');
const { loadStackPage } = require('./lib/budget-page-harness');
const { input, capture, START, NEXT } = require('./fixtures/private-period-history-input');
const { project } = require('../scripts/private-period-history-postgres');
const F = require('../public/forecast');
const Read = require('../scripts/period-history-read');

let failures = 0;
function ok(cond, msg, detail) {
  console.log(`${cond ? '  PASS' : '  FAIL'}  ${msg}${!cond && detail ? `  — ${detail}` : ''}`);
  if (!cond) failures++;
}
async function selected(status, history = [], Forecast = null) {
  const { data } = input({ day: '2030-02-20', periodStart: NEXT });
  data.periodHistory = history;
  if (status) data.periodHistoryStatus = status;
  const page = await loadStackPage({ data, periods: [], Forecast });
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectPeriod(START), START);
  const views = page.context().recommendation.payPeriodViews;
  const view = views.find(row => row.start === START);
  const active = views.find(row => row.role === 'active');
  assert.equal(active.savedHistoryUnavailable, undefined);
  const printed = ['waterfall', 'cards', 'credit'].map(key => page.blockHtml(key)).join(' ');
  assert.deepEqual(page.errors, []);
  return { view, printed };
}

(async () => {
const unavailable = { status: 'unavailable', reason: 'history-read-failed' };
const withheld = await selected(unavailable);
assert.equal(withheld.view.savedHistoryUnavailable.reason, 'history-read-failed');
assert.doesNotMatch(withheld.printed, /\$[\d,]+/);

for (const status of [undefined, { status: 'read' }]) {
  const normal = await selected(status);
  assert.equal(normal.view.savedHistoryUnavailable, undefined);
  assert.match(normal.printed, /\$[\d,]+/);
}

const unrecognised = await selected({ status: 'unavailable', reason: 'Invented diagnostic' });
assert.equal(unrecognised.view.savedHistoryUnavailable.reason, 'history-unavailable');
assert.doesNotMatch(unrecognised.printed, /Invented diagnostic/);

const record = project(capture(input({ day: '2030-02-16', kind: 'closing', periodStart: START })));
const saved = await selected(unavailable, [record]);
assert.equal(saved.view.capturedClose.source, 'period-history');
assert.equal(saved.view.savedHistoryUnavailable, undefined);
const savedSpend = /data-source="budgetHold">\$12<\/span>/; // The waterfall prints the captured Budget hold, 12.34, in whole dollars.
assert.match(saved.printed, savedSpend);
assert.equal(saved.view.budgetHold, 12.34);

// A stale unavailable marker can coexist with a captured close at the display boundary.
const marked = await selected(unavailable, [record], { ...F, recommend(...args) {
  const advice = F.recommend(...args);
  advice.payPeriodViews.find(row => row.start === START).savedHistoryUnavailable = unavailable;
  return advice;
} });
assert.equal(marked.view.savedHistoryUnavailable.reason, unavailable.reason);
assert.equal(marked.view.capturedClose?.source, 'period-history');
assert.match(marked.printed, savedSpend);
assert.equal(marked.view.budgetHold, 12.34);

console.log('\n=== the archive reader states the failure on the served document ===');
{
  const doc = { meta: { asOf: '2026-10-14' } };
  const failing = Read.create({ env: { ATLAS_PERIOD_HISTORY_CAPTURE: 'on' }, openStore: async () => { throw Object.assign(new Error('PRIVATE'), { code: 'history-integrity-failed' }); }, log: () => {} });
  const first = failing.withHistory(doc);
  ok(first.periodHistoryStatus?.reason === 'history-not-loaded', 'first load after a restart: not loaded yet', JSON.stringify(first.periodHistoryStatus));
  await new Promise(resolve => setTimeout(resolve, 20));
  const later = failing.withHistory(doc);
  ok(later.periodHistoryStatus?.reason === 'history-integrity-failed' && !JSON.stringify(later).includes('PRIVATE'),
    'an integrity failure is stated by its fixed code only', JSON.stringify(later.periodHistoryStatus));
  const off = Read.create({ env: {}, openStore: async () => { throw new Error('never'); }, log: () => {} });
  ok(off.withHistory(doc) === doc, 'archive off: the document is untouched (no history is expected)');
}

if (failures) { console.log(`\n${failures} CHECK(S) FAILED`); process.exit(1); }
console.log('\nALL CHECKS PASSED');

})();
