'use strict';
/* The assistant's bills list includes the carried card minimum the page shows
 * (issue #2254; #1734 caveat; fix #2009).
 *
 * `scripts/assistant-packet.js` publishes `forecast.currentPeriodAction.bills`
 * from Forecast's `currentPeriodAction.bills`. Before #2009 that Forecast list
 * was assembled by `currentPeriodBills` without the separately synthesized card
 * carry, so a partly paid prior minimum that the Bills row and the cash walk
 * already showed was missing from the assistant's list (the #1734 first pass).
 * This proof pins the assistant projection to the page's carried row for an
 * invented carried minimum, and shows the check rejects that old omission.
 *
 * Invented world (test/fixtures/card-coverage-aggregate-world.js): Bills 500,
 * one 25 card minimum due 2026-09-25, pay periods 09-18..10-01 and
 * 10-02..10-15. Every expected amount is written by hand from the invented
 * inputs, not read from the code under test:
 *   20 of the 25 prior minimum paid  -> 5 carried into the current period;
 *   no payment this period           -> 5 still due;
 *   2 paid this period               -> 3 still due (5 - 2);
 *   5 paid this period               -> 0 still due (fully settled; the row stays);
 *   25 paid, or nothing paid          -> no carry (no known remainder).
 * `node test/test-assistant-packet-carried-card-minimum.js`
 */
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const A = require('../scripts/assistant-packet');
const { world, run } = require('./fixtures/card-coverage-aggregate-world');

let checks = 0, failures = 0;
const ok = (cond, label, detail = '') => {
  checks++;
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${!cond && detail ? ' — ' + detail : ''}`);
};
const cents = value => Math.round(Number(value) * 100);
const CARRIED = '#carried@';

// Invented card payments only: a Bills debit noted to the Travel card and the
// card-side credit. Rule 17: only a note naming the card makes or pays a carry.
const pay = (amount, date) => [
  ['bills', amount, date, 'cash', { notes: 'card payment: Travel Visa' }],
  ['card', -amount, date, 'credit'],
];
const OPTS = { asOf: '2026-10-05', minimumDate: '2026-09-25' };

// The real assistant packet on the fixture's served document. periods:null
// leaves the packet's historical block unavailable; the forecast action list
// this proof reads does not depend on it.
function packetFor(state) {
  return A.buildPacket({
    data: JSON.parse(JSON.stringify(state.observed.data)),
    periods: null,
    questionsMarkdown: '',
    env: {},
  });
}

const carriedRows = bills => (Array.isArray(bills) ? bills : [])
  .filter(row => row && typeof row.id === 'string' && row.id.includes(CARRIED));

function currentView(state) {
  return (state.advice.payPeriodViews || []).find(view => view && view.timelineRole === 'current') || null;
}

// Strict form so the old-omission control below exercises the same predicate
// the live cases use. Throws on a missing or duplicated carried minimum.
function assertCarried(packet, expected) {
  const action = packet.forecast && packet.forecast.currentPeriodAction;
  assert.ok(action && action.status === 'ok', 'the assistant publishes the current-period action');
  const rows = carriedRows(action.bills);
  assert.ok(rows.length === 1, 'the assistant bills list carries exactly one carried card minimum');
  const [row] = rows;
  assert.equal(row.id, expected.id, 'the carried row identity');
  assert.equal(row.date, expected.date, 'the carried row date');
  assert.equal(cents(row.planned), expected.planned, 'the carried row planned amount');
  assert.equal(cents(row.actual), expected.actual, 'the carried row paid amount');
  assert.equal(cents(row.remaining), expected.remaining, 'the carried row remaining amount');
  return row;
}

const report = (label, fn) => {
  try { fn(); ok(true, label); } catch (err) { ok(false, label, err.message); }
};

// Hand-computed expectations. The carried line is the unpaid part of the
// invented 25 minimum (25 - 20 = 5); this period's payments reduce it by their
// own amount. Dates are the fixture's as-of, which falls inside the named
// current pay period.
const EXPECTED = {
  partial: { id: 'travel#carried@2026-09-25', date: '2026-10-05', planned: 500, actual: 0, remaining: 500 },
  further: { id: 'travel#carried@2026-09-25', date: '2026-10-05', planned: 500, actual: 200, remaining: 300 },
  paid: { id: 'travel#carried@2026-09-25', date: '2026-10-05', planned: 500, actual: 500, remaining: 0 },
};

console.log('1. A partly paid prior minimum reaches the assistant bills list once');
{
  const state = run(world(pay(20, '2026-09-26'), OPTS));
  const packet = packetFor(state);
  report('the 5.00 carried minimum is in the assistant bills list', () => assertCarried(packet, EXPECTED.partial));
  const pageRows = carriedRows(currentView(state) && currentView(state).bills);
  ok(pageRows.length === 1, 'the page\'s current-pay-period Bills row also carries it once');
  const packetRows = carriedRows(packet.forecast.currentPeriodAction.bills);
  ok(packetRows.length === 1 && pageRows.length === 1
    && packetRows[0].id === pageRows[0].id && packetRows[0].date === pageRows[0].date
    && cents(packetRows[0].planned) === cents(pageRows[0].planned)
    && cents(packetRows[0].actual) === cents(pageRows[0].actual)
    && cents(packetRows[0].remaining) === cents(pageRows[0].remaining),
    'the assistant row equals the page\'s carried row (identity, date, planned, paid, remaining)');
}

console.log('\n2. This period\'s payments pay the carry down, never twice');
{
  const state = run(world([...pay(20, '2026-09-26'), ...pay(2, '2026-10-03')], OPTS));
  const packet = packetFor(state);
  report('a further 2.00 leaves the 3.00 remainder (5 - 2) in the assistant list', () => assertCarried(packet, EXPECTED.further));
  ok(carriedRows(packet.forecast.currentPeriodAction.bills).length === 1,
    'the part-paid carry appears exactly once, not once per payment');
}
{
  const state = run(world([...pay(20, '2026-09-26'), ...pay(5, '2026-10-03')], OPTS));
  const packet = packetFor(state);
  report('a 5.00 payment settles the carry: the row stays with 0.00 remaining', () => assertCarried(packet, EXPECTED.paid));
  ok(carriedRows(packet.forecast.currentPeriodAction.bills).length === 1,
    'the settled carry is still one row, not a duplicated paid and unpaid copy');
}

console.log('\n3. No carry when nothing is known to carry');
{
  const paid = run(world(pay(25, '2026-09-26'), OPTS));
  const packet = packetFor(paid);
  ok(carriedRows(currentView(paid) && currentView(paid).bills).length === 0,
    'paid in full at the prior minimum: the page carries nothing');
  ok(carriedRows(packet.forecast.currentPeriodAction.bills).length === 0,
    'paid in full at the prior minimum: the assistant list carries nothing');
}
{
  const none = run(world([], OPTS));
  const packet = packetFor(none);
  ok(carriedRows(currentView(none) && currentView(none).bills).length === 0,
    'not paid at all (remainder unknown): the page carries nothing');
  ok(carriedRows(packet.forecast.currentPeriodAction.bills).length === 0,
    'not paid at all (remainder unknown): the assistant list carries nothing');
}

console.log('\n4. The old omission is rejected, so this proof would have caught it');
{
  // #1734 first pass: the Bills row and cash walk showed the carry, but
  // Forecast's currentPeriodAction.bills did not, because currentPeriodBills
  // did not enumerate the carried line (fixed by #2009). Reproduce exactly
  // that publication — carry present on the page view, absent from the action
  // list — and prove the live predicate fails on it.
  const state = run(world(pay(20, '2026-09-26'), OPTS));
  const realRecommend = F.recommend;
  F.recommend = function spiedRecommend(...args) {
    const advice = realRecommend.apply(this, args);
    if (advice && advice.currentPeriodAction && Array.isArray(advice.currentPeriodAction.bills)) {
      advice.currentPeriodAction.bills = advice.currentPeriodAction.bills
        .filter(row => !(row && typeof row.id === 'string' && row.id.includes(CARRIED)));
    }
    return advice;
  };
  let oldPacket;
  try {
    oldPacket = packetFor(state);
  } finally {
    F.recommend = realRecommend;
  }
  ok(carriedRows(currentView(state) && currentView(state).bills).length === 1,
    'old control: the page still shows the carried row');
  assert.throws(() => assertCarried(oldPacket, EXPECTED.partial), /carried card minimum/);
  ok(carriedRows(oldPacket.forecast.currentPeriodAction.bills).length === 0,
    'the proof rejects an assistant list that omits the carried minimum');
}

console.log(`\n${failures ? 'FAIL' : 'PASS'} assistant packet carries the card minimum (${checks - failures}/${checks})`);
if (failures) process.exit(1);
