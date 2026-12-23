'use strict';
/* What a close may keep of a figure read before it (scripts/private-period-history-details.js openReading and detailsFor): the Savings
 * balance and the Budget target of the last open reading only where nothing moved since, and the Credit line that was really taken off.
 * Invented data; both savers and the page are test-finished-period-details.js. `node test/test-finished-period-details-capture.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
const Details = require('../scripts/private-period-history-details');
const ClosedPeriods = require('../scripts/closed-period-display');

const known = (amount, trust = 'calculated') => ({ amount, trust }), unknown = reason => ({ amount: null, reason });
const clone = value => JSON.parse(JSON.stringify(value));

// A period of Feb 1 to 14 and what its last open reading left. The bank's rows and the plan are as they were unless a case changes them.
const period = { start: '2030-02-01', end: '2030-02-14' };
const row = (date, amount, more) => ({ atlasAccountId: 'savings', date, amount, savingsPostingEvidence: 'posted', ...more });
const data = (rows = [row('2030-02-01', -300)], payday = 400) => ({ meta: { asOf: '2030-02-10' }, plan: { budget: { categories: [{ id: 'groceries', plannedPayday: payday }] } },
  liveOverlay: { fetchedAt: '2030-02-10T20:00:00.000Z', currentPeriodActuals: { transactions: rows, transactionCoverage: 'complete', transactionWindow: { complete: true, startDate: '2029-12-01' } } } });
const view = summary => ({ ...period, role: 'active', income: [], budgetProgress: { household: { planned: { amount: 400, trust: 'calculated', completeness: 'complete' } } }, stackSummary: summary });
const advice = (date = '2030-02-10') => ({ payPeriodViews: [view({ savings: { totals: { balance: 900 } }, surplus: { terms: { credit: 70 } } })],
  savingsFunding: { stock: { reportedStock: { freshness: 'current', balanceDates: [{ accountId: 'savings', date }] } } } });
const at = (day, value) => { const asOf = clone(value); asOf.meta.asOf = day; return asOf; };
const close = (readings, now = data(), summary = {}) => Details.detailsFor({ period, data: now, payload: {}, readings,
  advice: { payPeriodViews: [{ ...view(summary), role: 'lookback' }] } });
const reading = Details.openReading(at('2030-02-10', data()), advice());

test('the Savings balance and the Budget target of an earlier day count only while nothing moved since', () => {
  assert.equal(reading.savings.amount, 900);
  const good = close([reading]);
  assert.deepEqual([good.savings, good.budgetTarget], [known(900), known(400)]);
  const moved = { 'a later move': [row('2030-02-01', -300), row('2030-02-12', 50)], 'one of the same day that came after': [row('2030-02-01', -300), row('2030-02-10', 50)],
    'one that went away': [], 'a hold that posted at another amount': [row('2030-02-01', -299)] };
  for (const [what, rows] of Object.entries(moved)) assert.deepEqual(close([reading], data(rows)).savings, unknown('reading-not-proved'), what);
  const after = [row('2030-02-01', -300), row('2030-02-15', -500), row('2030-02-12', 50, { atlasAccountId: 'chequing-a' }), row('2030-02-12', 20, { savingsPostingEvidence: 'pending' })];
  assert.deepEqual(close([reading], data(after)).savings, known(900), 'the payday move, another account and a hold change nothing');
  const short = data(); short.liveOverlay.currentPeriodActuals.transactionWindow.startDate = '2030-02-05';
  assert.deepEqual(close([reading], short).savings, unknown('reading-not-proved'), 'a bank read that does not reach back proves nothing');
  assert.deepEqual(close([reading], data(undefined, 450)).budgetTarget, unknown('reading-not-proved'), 'a target changed since');
  const last = Details.openReading(at('2030-02-14', data()), advice());
  assert.deepEqual(close([last], data(undefined, 450)).budgetTarget, known(400), 'read on the last day, it is the target the period ended with');
  assert.deepEqual([close([]).savings, close([]).budgetTarget], [unknown('no-open-reading'), unknown('no-open-reading')]);
});

test('a detail the archive would refuse becomes unknown, so that the period is still saved', () => {
  const huge = { ...reading, savings: { ...reading.savings, amount: 1e13 } }, block = close([huge], data(), { surplus: { terms: { credit: 40 }, trust: 'estimated' } });
  assert.equal(Details.valid({ kind: 'closing', closeDetails: block }), true);
  assert.deepEqual([block.savings, block.credit], [unknown('not-published'), unknown('not-published')]);
  assert.equal(Details.valid({ kind: 'closing', closeDetails: Details.detailsFor({ period, data: null, advice: null, payload: null, readings: [null, 7] }) }), true, 'nothing at all to go by');
});

test('the Credit line comes from the close, and from the last day only where the close has no sum of its own', () => {
  const last = Details.openReading(at('2030-02-14', data()), advice());
  const swept = { surplus: { terms: null, basis: 'posted-payday-transfer', trust: 'calculated', deductions: { credit: 125, creditTrust: 'calculated' } } };
  assert.deepEqual(close([last], data(), swept).credit, known(125));
  assert.deepEqual(close([last], data(), { surplus: { terms: { credit: 40 }, trust: 'estimated' } }).credit, known(40, 'estimated'));
  // Forecast's fallback without a sum is the minimums, which is not what came off Surplus.
  const fallback = { surplus: { terms: null, trust: 'unavailable', deductions: { credit: 140 } } };
  assert.deepEqual(close([last], data(), fallback).credit, known(70, 'estimated'));
  assert.deepEqual(close([reading], data(), fallback).credit, unknown('not-published'), 'a reading of Feb 10 does not say what the last day held');
});

test('a figure a later reading lacks keeps the one before it, across servers too', () => {
  const plan = { bills: [], income: [{ id: 'payroll', frequency: 'biweekly', anchor: '2030-02-01', amount: 2000 }] };
  const picture = (asOf, closedPeriods) => ({ householdAccountId: 'h', context: 'c', checkedAt: asOf + 'T20:00:00.000Z',
    data: { meta: { asOf }, plan, liveOverlay: { applied: true, observedAsOf: asOf, ...(closedPeriods ? { closedPeriods } : {}) } } });
  const { savings, ...without } = Details.openReading(at('2030-02-11', data()), advice());
  const kept = ClosedPeriods.carry(picture('2030-02-10', { lastOpen: [reading] }), picture('2030-02-11').data, null, without).lastOpen;
  assert.equal(kept.length, 1);
  assert.deepEqual([kept[0].savings, kept[0].target.asOf], [reading.savings, '2030-02-11']);
  assert.ok(savings);
  const fresh = picture('2030-02-16', { reads: [] });
  ClosedPeriods.keepKnown(fresh, picture('2030-02-14', { lastOpen: kept }), null);
  assert.deepEqual(fresh.data.liveOverlay.closedPeriods.lastOpen, kept, 'a server that began without the picture does not save it away');
  const older = clone(reading); older.savings.amount = 1; older.savings.at = '2030-02-09T20:00:00.000Z';
  for (const readings of [[older, reading], [reading, older]]) assert.deepEqual(close(readings).savings, known(900), 'the newest counts');
});
