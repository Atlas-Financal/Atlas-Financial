'use strict';
// "Payday shortfall reported" is the running period's word (#2563). It stands in that period's Bills account card, or above the page when that
// card is not drawn, and on no other period. Nothing is said in its place. Real bank reading and page scripts, an invented household:
//   Bills holds 5 and the everyday account nothing; bills of 25 and groceries of 150 are still to come, so the money is short on both paydays.
//   With 5,000 and 2,000 it is not. Paydays Sep 18, Oct 2, Oct 16.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const registry = require.resolve('../docs/connectivity/transaction-identity.json');
require.cache[registry] = { id: registry, loaded: true, exports: { rules: [], billPaymentPayees: [] } }; // invented payees need no registry
const { world } = require('./fixtures/card-coverage-aggregate-world');
const Live = require('../scripts/live-plan');
const Forecast = require('../public/forecast');
const { loadStackPage } = require('./lib/budget-page-harness');

const MARK = 'Payday shortfall reported', SEP18 = '2026-09-18', OCT2 = '2026-10-02';
function reading({ bills = 5, weekly = 0, asOf = '2026-09-20' } = {}) {
  const { data } = Live.fromObservation(world([['card', 10, null, 'purchase']], { asOf, windowStart: '2026-09-18', identity: { rules: [], billPaymentPayees: [] },
    edit(x) {
      x.payload.accounts[0].balance = x.data.plan.startingCash.breakdown[0].value = bills;
      x.payload.accounts[1].balance = x.data.plan.startingCash.breakdown[1].value = weekly;
    } }));
  assert.equal(data.liveOverlay.applied, true);
  return data;
}
// The page without its Bills account card, as on a reading that carries no balance for it.
const noBillsCard = { ...Forecast, recommend(...args) {
  const answer = Forecast.recommend(...args);
  return { ...answer, payPeriodViews: answer.payPeriodViews.map(view => ({ ...view, stackSummary: { ...view.stackSummary, billsAccount: null } })) };
} };
const inCard = page => {
  const head = /data-stack-card="billsacct"[^>]*>\s*<summary[^>]*>([\s\S]*?)<\/summary>/.exec(page.blockHtml('cards'))?.[1] || '';
  return head.includes(MARK);
};
const above = page => page.document.__root.querySelector('[data-stack-payday-marker]').textContent;
// Where the words stand on every period: in the card, above the page, nowhere. Twice round, so each is also reached from every other.
function where(page) {
  const start = page.selectedKey(), seen = {};
  for (const key of [...page.periodKeys(), ...page.periodKeys().reverse()]) {
    assert.equal(page.selectPeriod(key), key);
    const all = ['timeline', 'waterfall', 'cards', 'credit'].map(name => page.blockHtml(name)).join('') + above(page);
    const said = inCard(page) ? 'card' : above(page) === MARK ? 'above' : 'nowhere';
    assert.equal(all.split(MARK).length - 1, said === 'nowhere' ? 0 : 1, key + ': said once at most');
    if (said !== 'above') assert.equal(above(page), '', key + ': nothing else above the page');
    assert.equal(seen[key] ?? said, said, key + ': the same whichever period was open before');
    seen[key] = said;
  }
  page.selectPeriod(start);
  return seen;
}
const only = (page, key, place) => Object.fromEntries(page.periodKeys().map(k => [k, k === key ? place : 'nowhere']));
const running = page => page.context().recommendation.payPeriodViews.find(view => view.role === 'active');

test('the running period says it in its Bills account card, every other period says nothing', async () => {
  const page = await loadStackPage({ data: reading() });
  assert.equal(page.status(), 'rendered');
  assert.equal(running(page).fromTodayFunding.status, 'funding-gap', 'the money is short');
  assert.equal(page.selectedKey(), SEP18);
  const keys = page.periodKeys();
  assert.ok(keys.some(k => k < SEP18) && keys.some(k => k > SEP18), 'a finished and a later period are on the page');
  assert.deepEqual(where(page), only(page, SEP18, 'card'));
});
test('without a Bills account card it stands above the running period only', async () => {
  const page = await loadStackPage({ data: reading(), Forecast: noBillsCard });
  assert.equal(page.status(), 'rendered');
  assert.deepEqual(where(page), only(page, SEP18, 'above'));
});
test('after the next payday it goes to the new running period', async () => {
  const page = await loadStackPage({ data: reading({ asOf: '2026-10-01' }) }), next = reading({ asOf: OCT2 });
  assert.deepEqual(where(page), only(page, SEP18, 'card'));
  assert.equal(await page.refreshInPlace(next), true);
  assert.equal(page.status(), 'rendered');
  assert.equal(running(page).start, OCT2);
  assert.equal(running(page).fromTodayFunding.status, 'funding-gap');
  assert.deepEqual(where(page), only(page, OCT2, 'card'));
});
test('a refresh on another open period changes nothing about it', async () => {
  const page = await loadStackPage({ data: reading() }), later = page.periodKeys().find(k => k > SEP18);
  page.selectPeriod(later);
  assert.equal(await page.refreshInPlace(reading()), true);
  assert.equal(page.selectedKey(), later);
  assert.equal(above(page), '');
  assert.deepEqual(where(page), only(page, SEP18, 'card'));
});
test('with enough money no period says it', async () => {
  const page = await loadStackPage({ data: reading({ bills: 5000, weekly: 2000 }) });
  assert.equal(running(page).fromTodayFunding.status, 'ready');
  assert.deepEqual(where(page), only(page, SEP18, 'nowhere'));
});
