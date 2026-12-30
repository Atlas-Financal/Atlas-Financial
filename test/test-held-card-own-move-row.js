'use strict';
/* While a card is in doubt, a move between the household's own accounts or an e-transfer that the ledger files under card payments does not
 * keep the earlier page. Forecast marks such a row for the page (ownMove, or the name 'E-transfer'); the server's check of a refresh with a
 * held card (scripts/scoped-card-admission.js) knows exactly these two marks and refuses any other value of them.
 *
 * Invented household, Sep 20, one card held by an authorization with two receipts. Bills reads 610. By hand: income 1,000, Budget 220 and the
 * 20 minimum inside what was bought, so 780 on Sep 19; every row of 19 out of Bills comes off once more: 761, and 742 with both.
 * `node test/test-held-card-own-move-row.js` */
const assert = require('node:assert/strict');
const { onCardHoldWorld } = require('./ledger-simulator/card-hold-retained-picture');
const { scopedCardAdmission } = require('../scripts/scoped-card-admission');
const Forecast = require('../public/forecast');

const out = (id, payee) => ({ id, account_id: 3001, date: '2026-09-20', amount: 19, payee, original_name: payee,
  category_name: 'Credit Card Payment', currency: 'cad', is_pending: false, status: 'reviewed' });
const OWN = out(7770021, 'QW101 TFR-TO 6359999'), PERSON = out(7770022, 'SEND E-TFR ***A1b');
const advise = data => Forecast.recommend(data.plan, Forecast.budgetAsOf(data), Forecast.budgetRecommendInputs(data));

onCardHoldWorld(async ({ fixture, fetch, fromClear, nativeGroup, baseRows, active, billsRow }) => {
  const rows = [...nativeGroup('card', 7762000, 'twin-one', 71), ...baseRows];
  const read = async more => {
    await fromClear();
    return fetch(fixture(rows, 610, input => input.payload.transactions.push(...more.map(row => ({ ...row }))), '2026-09-20', true));
  };
  const listed = data => active(data).stackSummary.credit.unconfirmedPayments.map(({ amount, ownMove, name }) => [amount, ownMove, name]);
  const without = active(await read([])).stackSummary.surplus.amount;
  let both;
  for (const [what, more, marks] of [['an own move', [OWN], [[19, true, undefined]]], ['an e-transfer', [PERSON], [[19, undefined, 'E-transfer']]],
    ['both', [OWN, PERSON], [[19, true, undefined], [19, undefined, 'E-transfer']]]]) {
    const data = await read(more), credit = active(data).stackSummary.credit;
    assert.equal(data.liveOverlay.scopedCardRefresh, true, what + ': the refresh is admitted');
    assert.equal(billsRow(data).value, 610, what + ': the new balance is on the page');
    assert.equal(credit.lines.find(line => line.id === 'travelvisa').cardActivityHold, true, what + ': the card in doubt stays held');
    assert.deepEqual(listed(data), marks, what);
    assert.equal(active(data).stackSummary.surplus.amount, without - 19 * more.length, what + ': comes off Surplus once');
    both = data;
  }
  console.log('PASS the refresh is admitted with each kind of row');

  // The door itself, on the reading with both rows: as published it opens; with any other value of the two marks it does not.
  const plainAdvice = data => JSON.parse(JSON.stringify(advise(data)));
  const { scopedCardRefresh, ...overlay } = both.liveOverlay;
  const unscoped = plainAdvice({ ...both, liveOverlay: overlay });
  const door = change => {
    const scoped = plainAdvice(both), payments = scoped.payPeriodViews.find(view => view.role === 'active').stackSummary.credit.unconfirmedPayments;
    change(payments);
    return scopedCardAdmission(scoped, unscoped);
  };
  assert.deepEqual(door(() => {}), { admit: true, clause: null });
  for (const [key, value] of [['ownMove', false], ['ownMove', 'true'], ['ownMove', 1], ['ownMove', null], ['name', 'Card payment'], ['name', 'e-transfer'], ['name', ''], ['name', null],
    ['name', ['E-transfer']], ['ownmove', true], ['label', 'E-transfer']]) {
    assert.deepEqual(door(payments => { payments[0][key] = value; }), { admit: false, clause: 'e-surplus-not-exact-under-hold' }, key + ' ' + JSON.stringify(value));
  }
  // An own move is still part of the sum that has to be right.
  assert.equal(door(payments => { payments.find(row => row.ownMove).amount = 18; }).admit, false);
  console.log('PASS any other value is refused');
}).catch(error => { console.error(error); process.exitCode = 1; });
