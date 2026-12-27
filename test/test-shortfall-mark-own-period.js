'use strict';
// "Payday shortfall reported" stands on the pay period that is short and on no other (#2563): on the running one in its Bills account card, or
// above the page when that card is not drawn; on a later one above the page. Nothing is said in its place. Real bank reading and page scripts,
// an invented household with paydays Sep 18, Oct 2 and Oct 16, read on Sep 20, 1,000 of pay each payday:
//   Short now: Bills holds 5 and the everyday account nothing, against a bill of 25, groceries of 140 and 10 bought on the card. 175 - 5 = 170 short.
//   Short later: 400 and 200 less the same 175 leaves 425, so the running period is covered. Oct 2: 425 + 1,000 - 150 of groceries - a bill of
//   1,900 is 625 short. With the bill of 2,900 on Oct 20 instead: 425 + 850 + 850 - 2,900 is 775 short, in the period of Oct 16.
//   With 5,000 and 2,000 nothing is short.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const registry = require.resolve('../docs/connectivity/transaction-identity.json');
require.cache[registry] = { id: registry, loaded: true, exports: { rules: [], billPaymentPayees: [] } }; // invented payees need no registry
const { world } = require('./fixtures/card-coverage-aggregate-world');
const Live = require('../scripts/live-plan');
const Forecast = require('../public/forecast');
const { loadStackPage } = require('./lib/budget-page-harness');

const MARK = 'Payday shortfall reported', SEP18 = '2026-09-18', OCT2 = '2026-10-02', OCT16 = '2026-10-16';
function reading({ bills = 5, weekly = 0, asOf = '2026-09-20', bill = null } = {}) {
  const { data } = Live.fromObservation(world([['card', 10, null, 'purchase']], { asOf, windowStart: '2026-09-18', identity: { rules: [], billPaymentPayees: [] },
    edit(x) {
      x.payload.accounts[0].balance = x.data.plan.startingCash.breakdown[0].value = bills;
      x.payload.accounts[1].balance = x.data.plan.startingCash.breakdown[1].value = weekly;
      if (bill) x.data.plan.obligations.push({ id: 'yearly', label: 'Invented yearly bill', effect: 'expense', frequency: 'once', date: bill[0], amount: bill[1],
        payingAccount: 'chequing-a', confidence: 'confirmed' });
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
// Enough now, short later. The verdict is still the running period's to publish; it names the payday the money runs out on.
const covered = { bills: 400, weekly: 200 };
test('enough now and short in the next pay period: the words stand on the next one', async () => {
  const page = await loadStackPage({ data: reading({ ...covered, bill: ['2026-10-05', 1900] }) });
  assert.equal(running(page).start, SEP18);
  assert.deepEqual([running(page).fromTodayFunding.gap.payday, running(page).fromTodayFunding.gap.shortBy], [OCT2, 625]);
  assert.deepEqual(where(page), only(page, OCT2, 'above'));
});
test('a bill at the end of the next period, and a shortfall one period further on: the period that is short, not the one before it', async () => {
  assert.deepEqual(await (async page => where(page))(await loadStackPage({ data: reading({ ...covered, bill: ['2026-10-14', 1900] }) })),
    only(await loadStackPage({ data: reading() }), OCT2, 'above'));
  const page = await loadStackPage({ data: reading({ ...covered, bill: ['2026-10-20', 2900] }) });
  assert.equal(running(page).fromTodayFunding.gap.shortBy, 775);
  assert.deepEqual(where(page), only(page, OCT16, 'above'));
});
test('short now and in the next period: on the running one, the first that is short', async () => {
  const page = await loadStackPage({ data: reading({ bill: ['2026-10-05', 1900] }) });
  assert.deepEqual(where(page), only(page, SEP18, 'card'));
});
test('the short period becomes the running one on its payday: the words are in its card', async () => {
  const bill = ['2026-10-05', 1900], page = await loadStackPage({ data: reading({ ...covered, bill, asOf: '2026-10-01' }) });
  assert.deepEqual(where(page), only(page, OCT2, 'above'));
  assert.equal(await page.refreshInPlace(reading({ bills: 1000, weekly: 200, bill, asOf: OCT2 })), true);
  assert.equal(running(page).start, OCT2);
  assert.deepEqual(where(page), only(page, OCT2, 'card'));
});
