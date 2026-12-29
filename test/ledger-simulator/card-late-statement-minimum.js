'use strict';
// #1765: a posted payment in the next pay period can retire the one confirmed
// statement without rewriting the earlier cash close or spending the payment twice.
const assert = require('node:assert/strict');
const Live = require('../../scripts/live-plan');
const { loadStackPage } = require('../lib/budget-page-harness');
const identity = { rules: [], billPaymentPayees: [] };
const identityModule = require.resolve('../../docs/connectivity/transaction-identity.json');
const worldModule = require.resolve('../fixtures/card-coverage-aggregate-world');
const backfillModule = require.resolve('../fixtures/card-backfill-data');
const priorDue = '2026-09-25', payday = '2026-10-02', posted = '2026-10-03';
const minimum = 25;
const purchase = ['card', 80, '2026-09-20', 'purchase'];
function loadWorld() {
  const modules = [identityModule, backfillModule, worldModule];
  const prior = modules.map(id => require.cache[id]);
  require.cache[identityModule] = { id: identityModule, loaded: true, exports: identity };
  try { return require(worldModule).world; }
  finally {
    modules.forEach((id, i) => { if (prior[i]) require.cache[id] = prior[i]; else delete require.cache[id]; });
  }
}
function pair(amount = minimum, note = 'card payment: Travel Visa') {
  return [
    ['bills', amount, posted, 'cash', { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C',
      category_name: 'Transfer', notes: note }],
    ['card', -amount, posted, 'credit', { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU',
      category_name: 'Transfer' }],
  ];
}
async function read(world, rows, { newer = false, confirmed = true, reflected = false, twoCards = false, twoPrior = false } = {}) {
  const x = world(rows, { asOf: posted, minimumDate: priorDue, identity, twoCards, edit(example) {
    const row = example.data.plan.obligations[0];
    const statement = date => ({ scheduledDate: date, dueDate: date, minimum, currency: 'cad', confidence: 'confirmed' });
    if (confirmed) row.statementOccurrences = [{ ...statement(priorDue), ...(reflected ? { paymentsReflectedThrough: posted } : {}) }];
    if (twoPrior) example.data.plan.obligations.push({ ...row, id: 'another-invented-statement', date: '2026-09-27',
      statementOccurrences: [statement('2026-09-27')] });
    if (newer) example.data.plan.obligations.push({ ...row, id: 'new-invented-statement', date: '2026-10-06',
      statementOccurrences: [statement('2026-10-06')] });
    for (const account of example.payload.accounts) account.last_fetch = account.plaid_last_successful_update = account.updated_at;
  } });
  const { data } = Live.fromObservation(x);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectedKey(), payday);
  const { recommendation } = page.context();
  const view = recommendation.payPeriodViews.find(v => v.role === 'active');
  return { view, rows: view.bills.filter(b => b.carriedRemainder), coverage: recommendation.cardPurchaseCoverage,
    credit: view.stackSummary.credit.lines.find(line => line.id === x.cardId) };
}
async function proveLateStatementMinimum() {
  const world = loadWorld();
  const unpaid = await read(world, [purchase]);
  const paid = await read(world, [purchase, ...pair()]);
  assert.equal(paid.rows.length, 1, 'the one closed statement has one carried Bills row');
  assert.deepEqual([paid.rows[0].carriedRemainder.from, paid.rows[0].status, paid.rows[0].actual, paid.rows[0].remaining],
    [priorDue, 'PAID', minimum, 0]);
  const [payment] = paid.coverage.payments;
  assert.equal(paid.coverage.payments.length, 1, 'one pair stays one payment');
  assert.equal(payment.date, posted, 'do not rewrite the posting date');
  assert.deepEqual(Array.from(payment.minimumOccurrences, row => [row.scheduledDate, row.amount]),
    [[priorDue, minimum]], 'the payment settles the originating statement once');
  const closed = paid.coverage.minimumCoverage.find(m => !m.carriedFrom && m.scheduledDate === priorDue);
  assert.equal(closed.covered, 0, 'the late settlement does not rewrite the old period');
  assert.deepEqual([unpaid.credit.target.amount, unpaid.credit.stillToPayBack.amount, paid.credit.target.amount,
    paid.credit.paidBack.amount, paid.credit.stillToPayBack.amount],
  [80, 80, 80, minimum, 55], 'minimum is not added again to the independently qualified purchase remainder');
  // The 25 lowers Surplus once, whether it is still owed or already paid (amendment 3.1, part 3): unpaid it is reserved, paid it has left Bills.
  assert.equal(unpaid.view.stackSummary.surplus.amount - paid.view.stackSummary.surplus.amount, 0, 'the settled minimum lowers Surplus once, before and after it is paid');
  // The planned period close (unpaid minus paid, hand figure 0: one debt of 80, amendment 3.8) is in test/test-late-minimum-plan-close-known-red.js.


  // An unpaid minimum carries into this period and stays reserved until a payment for it is confirmed (amendments 3.1, part 3, and 3.3 item 4).
  // By hand: nothing paid 25; 20 paid 25 - 20 = 5; a payment whose purpose or receipt is missing meets nothing: 25.
  for (const [rows, options, label, carried] of [
    [[], {}, 'no payment', [25]],
    [pair(20), {}, 'not paid in full', [5]],
    [pair(minimum, null), {}, 'unconfirmed statement purpose', [25]],
    [[pair()[0]], {}, 'no qualified receipt', [25]],
    [pair(), { confirmed: false }, 'no confirmed statement', []],
    [pair(), { reflected: true }, 'already reflected through posting', []],
    [pair(), { newer: true }, 'new issuer statement already includes the past due', []],
  ]) {
    const { rows: carriedRows } = await read(world, rows, options);
    assert.equal(carriedRows.length, carried.length, label);
    assert.deepEqual(Array.from(carriedRows, row => row.remaining), carried, label + ': what is left of the minimum');
  }
  // `still` is what a payment that cannot be placed leaves of the carried minimum: a payment not placed on this statement marks no minimum
  // paid (amendment 3.3, decision 4), and a supported unpaid minimum carries forward (manual), so in the current period the whole 25 is
  // still due, reserved once, with no allocation. A pair beside the prior period's due date leaves no carried row.
  const unsettled = (observed, label, still = []) => {
    assert.deepEqual(Array.from(observed.rows, row => row.remaining), still, label + ': the carried Bills row is what is still due');
    assert.equal(observed.coverage.minimumCoverage.some(row => row.carriedFrom === priorDue), still.length > 0,
      label + ': the carried minimum in Forecast is the unpaid one, even when the page is held');
    assert.equal(observed.coverage.payments.some(payment => payment.minimumOccurrences.length > 0), false,
      label + ': no allocation to a statement');
  };

  // Keep the valid late pair present at a different amount. The extra
  // payment must genuinely reach the ambiguity-period guard; merely removing
  // the only eligible pair would make this proof pass without that guard.
  for (const [when, label] of [[posted, 'current'], [priorDue, 'prior']]) {
    // A competing pending debit can be a candidate, but is not a posted
    // unmatched debit that would trip a different guard and mask this test.
    const debit = ['bills', 10, when, 'cash', { is_pending: true }];
    const receipt = ['card', -10, when, 'credit'];
    const twoCards = await read(world, [purchase, ...pair(), debit, receipt, ['card2', ...receipt.slice(1)]],
      { twoCards: true });
    assert.equal(twoCards.coverage.issues.some(i => i.code === 'coverage-payment-pair-ambiguous'), true);
    assert.equal(twoCards.coverage.payments.length, 1, 'only the valid late pair is accepted');
    unsettled(twoCards, label + ' period: one debit with two card candidates', when === posted ? [minimum] : []);
    const twoDebits = await read(world, [purchase, ...pair(), debit, [...debit], receipt]);
    assert.equal(twoDebits.coverage.issues.some(i => i.code === 'coverage-payment-pair-ambiguous'), true);
    assert.equal(twoDebits.coverage.payments.length, 1, 'only the valid late pair is accepted');
    unsettled(twoDebits, label + ' period: two debit candidates for one receipt', when === posted ? [minimum] : []);
  }

  const twoPrior = await read(world, [purchase, ...pair()], { twoPrior: true });
  assert.equal(twoPrior.coverage.minimumCoverage.filter(row => !row.carriedFrom && row.date < payday).length, 2);
  // By hand (OD-055, #2719): both of 25 roll over, one payment of 25 settles one of them, the oldest, and the other 25 is still due.
  assert.deepEqual(Array.from(twoPrior.rows, row => row.remaining), [0, minimum], 'one late receipt settles one of two prior statements, never both');
  assert.equal(twoPrior.coverage.payments.flatMap(payment => payment.minimumOccurrences).reduce((sum, row) => sum + row.amount, 0), minimum, 'and it is spent once');
  const twoPairs = await read(world, [purchase, ...pair(), ...pair(10)]);
  assert.equal(twoPairs.coverage.payments.length, 2, 'both pairs are accepted');
  // By hand: two named card payments on the same day, 10 + 25 = 35, meet the 25 minimum once (10 first, then 15 of the 25): the row is
  // PAID for 25 with nothing left, and the 10 beyond the minimum is not a second allocation to the statement.
  assert.deepEqual(Array.from(twoPairs.rows, row => [row.status, row.actual, row.remaining]), [['PAID', minimum, 0]]);
  assert.equal(twoPairs.coverage.payments.flatMap(payment => payment.minimumOccurrences).reduce((sum, row) => sum + row.amount, 0), minimum,
    'two accepted pairs meet the one minimum once');
  const newer = await read(world, pair(), { newer: true });
  assert.equal(newer.view.bills.find(b => b.id === 'new-invented-statement')?.status, 'PAID');
  assert.deepEqual(Array.from(newer.coverage.payments[0].minimumOccurrences, row => [row.scheduledDate, row.amount]),
    [['2026-10-06', minimum]], 'a newer issuer case never gets a second allocation');
}
module.exports = { proveLateStatementMinimum, read, loadWorld, pair, purchase, minimum };
if (require.main === module) proveLateStatementMinimum().then(() => console.log('PASS late statement minimum'))
  .catch(error => { console.error(error); process.exitCode = 1; });
