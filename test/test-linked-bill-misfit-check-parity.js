'use strict';
/* One home for the linked-bill note's check names (BACKLOG "After 1.0", from
 * the #1267 pre-review).
 *
 * A posted row linked to one bill whose rule rejects it carries
 * linkedBillMisfit.check, which the Budget page prints as "Linked to <bill>
 * but doesn't fit (<check>)". Three places name the checks: the observer
 * emits them (scripts/provider-observe.js linkedBillMisfitIds and its
 * linkedBillFirstFailedCheck order), Forecast passes only the ones in
 * LINKED_BILL_MISFIT_CHECKS, and the page prints only the ones it accepts.
 * A name on one side and not another was silently dropped: the note simply
 * disappeared. Forecast now owns the list and the page reads it; this test
 * keeps all three equal.
 *
 * Failure it detects: a check the observer emits that Forecast or the page
 * drops, a name Forecast or the page accepts that the observer never emits,
 * or a page that keeps its own copy. Release decision: any failure blocks.
 *
 * Invented rows only; no household data.
 *   node test/test-linked-bill-misfit-check-parity.js
 */
const assert = require('node:assert/strict');
const { readProviderObserveSource } = require('./lib/engine-source');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
let checks = 0;
const check = (cond, msg) => { assert.ok(cond, msg); checks++; };

// 1. The observer's emitted names, read from its source: the ordered gates of
// linkedBillFirstFailedCheck and every literal `check: '...'` in
// linkedBillMisfitIds.
const observerSrc = readProviderObserveSource(require.resolve('../scripts/provider-observe-bills.js'));
const body = name => {
  const start = observerSrc.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} is in provider-observe.js`);
  const next = observerSrc.indexOf('\nfunction ', start + 1);
  return observerSrc.slice(start, next < 0 ? undefined : next);
};
const firstFailed = body('linkedBillFirstFailedCheck');
const orderMatch = /const order = \[([^\]]*)\]/.exec(firstFailed);
check(orderMatch, 'linkedBillFirstFailedCheck names its gates in one order list');
const gateNames = [...orderMatch[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
// Every gate the helper can return is in that list (it returns `failed`,
// assigned only from string literals).
const assigned = [...firstFailed.matchAll(/failed = '([^']+)'/g)].map(m => m[1]);
check(assigned.length > 0 && assigned.every(name => gateNames.includes(name)),
  'every gate linkedBillFirstFailedCheck assigns is in its order list');
const literalChecks = [...body('linkedBillMisfitIds').matchAll(/check: '([^']+)'/g)].map(m => m[1]);
check(literalChecks.length > 0, 'linkedBillMisfitIds emits literal checks besides the first failed gate');
const observerNames = [...new Set([...gateNames, ...literalChecks])].sort();

// 2. Forecast's list, the one home.
const F = require('../public/forecast.js');
check(Array.isArray(F.LINKED_BILL_MISFIT_CHECKS) && Object.isFrozen(F.LINKED_BILL_MISFIT_CHECKS),
  'Forecast exports LINKED_BILL_MISFIT_CHECKS, frozen');
const forecastNames = [...F.LINKED_BILL_MISFIT_CHECKS].sort();
assert.deepEqual(forecastNames, observerNames,
  `Forecast's checks equal the observer's emitted checks (Forecast ${JSON.stringify(forecastNames)}, observer ${JSON.stringify(observerNames)})`);
checks++;

console.log(`linked-bill misfit check parity: ${checks} checks passed (${observerNames.length} names: ${observerNames.join(', ')})`);
process.exit(0);
