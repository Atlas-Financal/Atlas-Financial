'use strict';
// A refresh asks the payer and pending/posted questions across multiple
// periods. Count the actual work inside Forecast on a fresh invented view.
const assert = require('node:assert/strict');
const test = require('node:test');
const fixture = require('./fixtures/budget-surface-data');
const fs = require('node:fs');
const periods = require('node:path').resolve(__dirname, '../public/periods.json');
const read = fs.readFileSync;
test.beforeEach(t => {
  t.mock.method(fs, 'readFileSync', (file, ...args) => file === periods
    ? '{"monthly":[]}' : read(file, ...args));
});
const id = require.resolve('../public/forecast-bills');
const original = require(id);
let calls = 0, disableReuse = false;
// The registry supplies this private reader to Bills. Count only that
// consumer. Disabling reuse recovers the original per-holder computation.
require.cache[id].exports = new Proxy(original, {
  apply(factory, self, [lookup]) {
    const read = lookup.cardPeriodMovements;
    return factory(Object.create(lookup, {
      recommendationPayerReads: { value: (...args) => disableReuse ? null : lookup.recommendationPayerReads(...args) },
      cardPeriodMovements: { value: (...args) => {
        calls++;
        return read(...args);
      } },
    }));
  },
});
// Count visits to the key builder, below any lookup reused by periods.
const ledgerId = require.resolve('../public/forecast-ledger-reading');
const ledger = require(ledgerId);
let keys = 0, uncached = false;
require.cache[ledgerId].exports = new Proxy(ledger, {
  apply(factory, self, [lookup]) {
    const key = lookup.spendDuplicateKey;
    return factory(Object.create(lookup, {
      recommendationDuplicateReads: { value: packet => uncached ? null : lookup.recommendationDuplicateReads(packet) },
      spendDuplicateKey: { value: tx => { keys++; return key(tx); } },
    }));
  },
});
const Forecast = require('../public/forecast');
require.cache[id].exports = original;
require.cache[ledgerId].exports = ledger;

test('each fresh recommendation groups the same packet once and reads the same payer window once', () => {
  const data = fixture.served();
  const rows = data.liveOverlay.currentPeriodActuals.transactions;
  rows.push({ ...rows[2], id: 'invented-pending', pending: true });
  function project(reuse) {
    disableReuse = uncached = !reuse;
    const input = structuredClone(data);
    const opts = Forecast.budgetRecommendInputs(input, { periods: null });
    calls = keys = 0;
    return JSON.stringify(Forecast.recommend(input.plan, input.meta.asOf, opts));
  }
  for (const state of ['twin', 'different', 'ambiguous', 'reversed']) {
    if (state === 'different') rows.at(-1).amount += 19;
    if (state === 'ambiguous') {
      rows.at(-1).amount = rows[2].amount;
      rows.push({ ...rows[2], id: 'invented-second', pendingPostedDuplicate: true });
    }
    if (state === 'reversed') rows.reverse();
    const expected = project(false);
    assert.ok(keys > rows.length && calls > 1);
    assert.ok(project(true) === expected, state);
    assert.equal(calls, 1);
    assert.equal(keys, rows.length);
  }
});

test('accessors keep the ordinary non-reusing path', () => {
  const data = fixture.served();
  const opts = Forecast.budgetRecommendInputs(data, { periods: null });
  Object.defineProperty(opts, 'extra', { get() { throw new Error('must not inspect through getters'); } });
  calls = keys = 0;
  disableReuse = uncached = false;
  assert.ok(Array.isArray(Forecast.recommend(data.plan, data.meta.asOf, opts).payPeriodViews));
  assert.ok(calls > 1 && keys > opts.currentPeriodActuals.transactions.length);
});
