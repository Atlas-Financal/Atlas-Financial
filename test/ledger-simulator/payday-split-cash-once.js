'use strict';

const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');

function provePaydaySplitCashOnce() {
  const openingDate = '2026-10-09';
  const payday = '2026-10-23';
  const plan = {
    opening: { asOf: openingDate },
    startingCash: { amount: 950, breakdown: [
      { id: 'chequing-a', value: 600 },
      { id: 'chequing-b', value: 350 },
    ] },
  };
  const row = (id, amount, rest = {}) => ({
    id, amount, date: '2026-10-20', accountRole: 'household-cash',
    atlasAccountId: 'chequing-b', pending: false, ...rest,
  });
  const parent = row('parent', 60, { isGroup: true });
  const children = [
    row('child-one', 40, { parentId: parent.id }),
    row('child-two', 20, { parentId: parent.id }),
  ];
  const snapshot = (transactions, windowComplete = true) => {
    const paydayGapCash = Live.paydayGapCashFromReport({
      currentPeriodActuals: { transactions, paydayGapComplete: true, transactionCoverage: 'complete' },
      transactionWindow: { startDate: openingDate, endDate: payday, complete: windowComplete },
    }, plan, payday);
    return Forecast.establishPaydaySnapshot(plan, payday, { paydayGapCash });
  };

  // The independent expected opening is the two balances minus one debit.
  const expected = 600 + 350 - 60;
  assert.equal(snapshot([parent])?.opening, expected, 'a parent-only post is a real movement');
  assert.equal(snapshot(children)?.opening, expected, 'children alone show the whole debit');
  assert.equal(snapshot([parent, ...children])?.opening, expected, 'parent plus split children counts the same debit once');
  assert.equal(snapshot([parent, ...children], false), null, 'truncated/incomplete coverage cannot establish the opening');
  const outside = children.map(child => ({ ...child, date: payday }));
  assert.equal(snapshot([parent, ...outside]), null,
    'an in-gap aggregate cannot disappear just because every child is outside the gap');
  assert.equal(snapshot([parent, children[0], outside[1]]), null,
    'one in-gap child cannot establish a partial debit for a boundary-spanning split');
  assert.equal(snapshot([{ ...parent, date: payday }, ...children]), null,
    'an outside aggregate cannot make its in-gap children an exact opening debit');
  assert.equal(snapshot([{ ...parent, date: payday }, ...outside])?.opening, 950,
    'a split wholly outside the gap does not affect the opening');
  assert.equal(snapshot([{ ...parent, amount: 'invalid' }, ...children]), null,
    'a malformed posted parent does not bypass the existing amount gate');
  assert.equal(snapshot([{ ...parent, pending: true }, ...children]), null,
    'a pending parent still prevents attestation on the gap reader');
}
module.exports = { provePaydaySplitCashOnce };
if (require.main === module) provePaydaySplitCashOnce();
