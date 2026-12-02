'use strict';
// A3 (owner-approved audit, 1.0): past periods never silently rebuild. When the hosted
// period-history archive is in use, a completed period's saved close is expected. If it
// cannot be read (first load after a restart, a failed read, an integrity failure) the
// served document carries `periodHistoryStatus` (a fixed code only), and Forecast marks each
// completed period that has no saved close `savedHistoryUnavailable`. What gets saved is not
// changed. The old Budget page's notice for the marker retired with that page; the Stack page
// withholds a marked period's figures (test-stack-saved-history.js). What stays here is
// Forecast's marker and the archive reader's fixed codes. Invented data only, no archive access.
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const fx = require('./fixtures/budget-surface-data');
const Read = require('../scripts/period-history-read');

let failures = 0;
function ok(cond, msg, detail) {
  console.log(`${cond ? '  PASS' : '  FAIL'}  ${msg}${!cond && detail ? `  — ${detail}` : ''}`);
  if (!cond) failures++;
}

(async () => {

// The period views Forecast publishes for the page's own recommend inputs.
function showing(data, pick) {
  const views = F.recommend(data.plan, data.meta.asOf, F.budgetRecommendInputs(data, {})).payPeriodViews;
  return { view: pick(views), views };
}
const past = views => views.filter(v => v.timelineRole === 'past').at(-1);
const current = views => views.find(v => v.timelineRole === 'current');

console.log('\n=== a read failure is marked on every completed period ===');
{
  const data = fx.served();
  data.periodHistoryStatus = { status: 'unavailable', reason: 'history-read-failed' };
  const { view, views } = showing(data, past);
  ok(view.timelineRole === 'past' && view.savedHistoryUnavailable?.status === 'unavailable'
    && view.savedHistoryUnavailable.reason === 'history-read-failed',
  'Forecast marks the completed period as having no saved history', JSON.stringify(view.savedHistoryUnavailable));
  ok(views.filter(v => v.timelineRole === 'past').every(v => v.savedHistoryUnavailable?.status === 'unavailable'),
    'every completed period without a saved close carries the marker');
  const now = showing(data, current);
  ok(!now.view.savedHistoryUnavailable, 'the current period, which is live and never a saved close, carries no marker');
}

console.log('\n=== control: no status, no marker ===');
{
  const { view } = showing(fx.served(), past);
  ok(!view.savedHistoryUnavailable, 'archive off or read fine: no marker');
}

console.log('\n=== only a fixed code can reach the page ===');
{
  const data = fx.served();
  data.periodHistoryStatus = { status: 'unavailable', reason: 'Bearer PRIVATE-text' };
  const { view } = showing(data, past);
  ok(view.savedHistoryUnavailable.reason === 'history-unavailable' && !JSON.stringify(view.savedHistoryUnavailable).includes('PRIVATE'),
    'an unrecognised reason becomes a fixed code and no raw text is published', view.savedHistoryUnavailable.reason);
  const ready = fx.served();
  ready.periodHistoryStatus = { status: 'read' };
  ok(!showing(ready, past).view.savedHistoryUnavailable, 'any status other than unavailable marks nothing');
}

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
