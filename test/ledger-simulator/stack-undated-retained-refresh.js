'use strict';

const assert = require('node:assert/strict');
const vm = require('node:vm');
const { served } = require('../fixtures/budget-surface-data');
const { loadStackPage } = require('../lib/budget-page-harness');

async function proveStackUndatedRetainedRefresh() {
  const data = served({ mortgageObligation: true });
  const overlay = data.liveOverlay;
  const observedAt = '2026-08-20T16:10:00Z';
  delete overlay.currentPeriodActuals.lastSuccessfulSyncAt;
  overlay.retainedRefresh = { observedAt: 'bad-date', attempt: { qualified: false, checkedAt: '2026-08-21T16:10:00Z' } };
  const page = await loadStackPage({ data });
  const root = page.document.__root;
  assert.equal(page.status(), 'no-recommendation');
  assert.equal(root.querySelector('[data-stack-updated]').textContent, '');
  assert.equal(root.querySelector('[data-stack-refresh-status]').textContent,
    'Refresh withheld. The last refresh time is unavailable.');
  assert.doesNotMatch(root.innerHTML, /data-stack-retry-state/);
  assert.equal(root.querySelector('[data-stack-cash-info]').innerHTML, '');
  vm.runInContext(`App.data.liveOverlay.retainedRefresh.observedAt = ${JSON.stringify(observedAt)}; App.rerender();`, page.sandbox);
  assert.equal(page.status(), 'rendered');
  assert.equal(page.errors.length, 0);
  assert.equal(root.querySelector('[data-stack-updated]').textContent, 'as of Aug 20, 9:10 a.m.');
}
module.exports = { proveStackUndatedRetainedRefresh };
