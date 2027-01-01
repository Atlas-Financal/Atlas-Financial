'use strict';
// #1875 / OD-055. Invented provider observation -> real Stack mount. A 100 purchase
// less a single 45 posted pair leaves 55. The historical cash reserve is separately 80.
const assert = require('node:assert/strict');
const Live = require('../../scripts/live-plan');
const { loadStackPage } = require('../lib/budget-page-harness');
const identity = { rules: [], billPaymentPayees: [] };
const registry = require.resolve('../../docs/connectivity/transaction-identity.json');
const worldPath = require.resolve('../fixtures/card-coverage-aggregate-world');
const backfill = require.resolve('../fixtures/card-backfill-data');
const BASE = '2026-09-18', CLOSE = '2026-10-01', NEXT = '2026-10-02', NEXT_LATE = '2026-10-03';
const purchase = ['card', 100, '2026-09-20', 'purchase'];
function loadWorld() {
  const modules = [registry, backfill, worldPath];
  const prior = modules.map(id => require.cache[id]);
  require.cache[registry] = { id: registry, loaded: true, exports: identity };
  try { return require(worldPath).world; }
  finally {
    modules.forEach((id, i) => { if (prior[i]) require.cache[id] = prior[i]; else delete require.cache[id]; });
  }
}
function paid(amount, date = '2026-09-30') {
  return [
    ['bills', amount, date, 'cash', { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C',
      category_name: 'Transfer', notes: 'card payment: Travel Visa' }],
    ['card', -amount, date, 'credit', { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU',
      category_name: 'Transfer' }],
  ];
}
async function read(world, day, rows, { stale = false, minimum = 25, secondMinimum = null, cardBalance = null, limit = null, statement = false } = {}) {
  const expectedStart = day === CLOSE ? BASE : NEXT;
  const input = world(rows, { asOf: day, minimumDate: '2026-09-25', identity, edit(candidate) {
    candidate.data.plan.obligations[0].amount = minimum;
    if (cardBalance !== null) candidate.payload.accounts[3].balance = cardBalance;
    if (limit !== null) candidate.data.debts.find(debt => debt.id === 'travelvisa').limit = limit;
    if (secondMinimum !== null) candidate.data.plan.obligations.push({ ...candidate.data.plan.obligations[0],
      id: 'invented-next-card-minimum', date: '2026-10-11', amount: secondMinimum });
    // Only a shortfall against a statement minimum carries (Dale, #821 7551918654; #2379).
    if (statement) candidate.data.plan.obligations[0].statementOccurrences = [{ scheduledDate: '2026-09-25',
      dueDate: '2026-09-25', minimum, currency: 'cad', confidence: 'confirmed' }];
    for (const account of candidate.payload.accounts) {
      const observed = stale && account === candidate.payload.accounts[3] ? '2026-09-16' : day;
      account.last_fetch = account.plaid_last_successful_update
        = account.updated_at = account.balance_last_update = observed + 'T17:00:00Z';
    }
  } });
  const { data } = Live.fromObservation(input);
  assert.equal(data.liveOverlay.applied, true);
  assert.equal(data.liveOverlay.operatingPlan, 'live');
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectedKey(), expectedStart);
  const { recommendation } = page.context();
  const view = recommendation.payPeriodViews.find(row => row.start === expectedStart);
  const line = view.stackSummary.credit.lines.find(row => row.id === 'travelvisa');
  const row = page.blockHtml('credit').match(/data-stack-sheet="card:travelvisa"[^>]*>([\s\S]*?)<\/button>/)?.[1];
  assert.equal(view.role, 'active');
  assert.ok(row, 'the real Credit renderer has the card');
  if (!stale) {
    assert.equal(line.balance.asOf, day);
    assert.equal(line.balance.trust, 'calculated');
  }
  const sheet = page.sandbox.StackSheet.html(page.context(), 'card:travelvisa');
  return { line, row, sheet, view, coverage: recommendation.cardPurchaseCoverage };
}
async function proveUnpaidCardPurchaseCarry() {
  const world = loadWorld(), history = [purchase, ...paid(45)];
  const before = await read(world, CLOSE, history);
  assert.deepEqual([before.line.target.amount, before.line.paidBack.amount, before.line.stillToPayBack.amount],
    [100, 45, 55], 'one posted pair pays the prior target once');
  assert.match(before.row, / \/ \$100<\/i>/);
  const minimumOnly = await read(world, NEXT, paid(20), { statement: true });
  assert.deepEqual([minimumOnly.line.minimum.amount, minimumOnly.line.target.amount, minimumOnly.line.stillToPayBack.amount],
    [5, 5, 5], 'the existing minimum-only carry remains five');
  // The same 20-of-25 payment against a planned (not statement) minimum carries nothing (#2379).
  const plannedOnly = await read(world, NEXT, paid(20));
  assert.deepEqual([plannedOnly.line.minimum.amount, plannedOnly.line.target.amount, plannedOnly.line.stillToPayBack.amount],
    [null, 0, 0], 'a shortfall against a planned minimum is not carried');
  const settled = await read(world, NEXT, [purchase, ...paid(100)]);
  assert.deepEqual([settled.line.target.amount, settled.line.stillToPayBack.amount], [0, 0]);
  assert.doesNotMatch(settled.sheet, /Earlier purchases to repay/);
  // The first 25 of what was paid met the minimum, so the Bills account still holds 100 - 75 = 25 for the purchase; the card itself carries
  // nothing, 100 - 100.
  assert.equal(settled.view.billsAccountPeriodBalance.additionalCardCash, 25, 'cash reserve is not card repayment principal');
  const carried = reading => Array.from(reading.coverage.periods, row => [row.start, row.uncoveredCarried]);
  assert.deepEqual(carried(settled), [[BASE, 0]], 'a settled period carries nothing');

  const stale = await read(world, NEXT, history, { stale: true });
  assert.notEqual(stale.line.balance.asOf, NEXT);
  assert.equal(stale.line.stillToPayBack.amount, null, 'unreadable or stale balance cannot prove a carry');
  assert.doesNotMatch(stale.row, / \/ \$55<\/i>/);
  assert.doesNotMatch(stale.sheet, /Earlier purchases to repay/);

  const contradictory = await read(world, NEXT, history, { cardBalance: 20 });
  assert.equal(contradictory.line.balance.amount, 20, 'the accepted card balance is not the carry amount');
  assert.deepEqual([contradictory.line.target.amount, contradictory.line.stillToPayBack.amount],
    [null, null], 'an observed balance below the unresolved purchase carry is to confirm, not a cap or false zero');

  const next = await read(world, NEXT, history);
  assert.equal(next.line.spent.amount, 0);
  assert.equal(next.line.paidBack.amount, 0);
  assert.deepEqual(carried(next), [[BASE, 55]], '100 spent less 45 paid carries 55 once');
  // Bills: 100 - (45 - 25) = 80 held for the purchase, once. 500 - 45 = 455 in the account, less 150 budget, less 80 = 225.
  const bills = next.view.billsAccountPeriodBalance;
  assert.deepEqual([bills.additionalCardCash, bills.observedCash, bills.amount], [80, 455, 225], 'the prior purchase is held once');
  assert.deepEqual([next.line.deduction.amount, next.view.stackSummary.surplus.amount],
    [0, 850], 'no second cash deduction for a prior purchase');
  assert.deepEqual([next.line.target.amount, next.line.stillToPayBack.amount, / \/ \$55<\/i>/.test(next.row)],
    [55, 55, false], 'one prior unpaid purchase remainder reaches Forecast (the row prints spent, 0 here, so not the carry: #2281 b); the sheet line below carries it');
  assert.match(next.sheet, /<dt>Earlier purchases to repay<\/dt><dd[^>]*>\$55<\/dd>/);

  const latePair = paid(20, NEXT_LATE);
  const late = await read(world, NEXT_LATE, [...history, ...latePair], { secondMinimum: 30, statement: true });
  // The last figure is what the period takes off for the card: nothing. 20 of the 45 and these 20 meet the 30, and all of it repays the 100 that came
  // off when it was bought (the one card rule, sentences 2 and 6; #2525).
  assert.deepEqual([late.line.minimum.amount, late.line.target.amount, late.line.paidBack.amount,
    late.line.stillToPayBack.amount, late.line.deduction.amount],
    [30, 85, 20, 65, 0], 'the confirmed minimum payment reduces the combined target exactly once');
  assert.equal(late.line.target.priorPurchaseRemaining, 35, 'Forecast: 55 less 20');
  assert.match(late.sheet, /<dt>Earlier purchases to repay<\/dt><dd[^>]*>\$55<\/dd>/, 'the sheet prints them before the 20, which Paid back takes off (#2577)');

  const cleared = await read(world, NEXT_LATE, [...history, ...paid(55, NEXT_LATE)], { secondMinimum: 60 });
  assert.ok(cleared.line.stillToPayBack.amount > 0, 'other minimum remains after clearing the earlier purchases');
  assert.match(cleared.sheet, /<dt>Earlier purchases to repay<\/dt><dd[^>]*>\$55<\/dd>/, '45 = 25 old minimum + 20 next minimum; 55 = 40 next minimum + 15 backfill: print the 55 opening earlier purchases before Paid back takes them off');

  // Still owing on the sheet is the larger of the unpaid purchases and what is left of the minimum, never both (amendment 3.8), each after
  // the payments. Forecast's own remainder of the combined target (minimum on top) is unchanged beside it: 60, 65 and 55.
  // 55 paid: 55 - 55 = 0 of the purchases, 60 - 55 = 5 of the minimum. 20 paid: 55 - 20 = 35, and 30 - 20 = 10. 60 paid: 0 and 0.
  const owes = reading => /<dt>Still owing<\/dt><dd[^>]*>([^<]*)</.exec(reading.sheet)[1];
  assert.deepEqual([cleared.line.stillToPayBack.amount, owes(cleared)], [60, '$0'], '45 = 25 old minimum + 20 next minimum; 55 = 40 next minimum + 15 backfill: 55 earlier purchases and 40 remaining minimum are both covered');
  const minimumMet = await read(world, NEXT_LATE, [...history, ...paid(60, NEXT_LATE)], { secondMinimum: 60 });
  assert.equal(owes(late), '$35', '55 less the 20 payment, once');
  assert.equal(minimumMet.line.stillToPayBack.amount, 55, 'Forecast: 115 less 60');
  assert.equal(owes(minimumMet), '$0', 'both are covered by the one payment');
  assert.equal(owes(next), '$55', 'nothing paid yet and no minimum: the earlier purchases');

  // Same purchases and payments, but the next statement closes October 1.
  // The September 30 payment is before that close: it allocates 25 to the old minimum and 20 to purchases, nothing to the next minimum.
  const beforeNextStatement = (rows, options) => world(rows, { ...options, edit(candidate) {
    options.edit(candidate);
    candidate.data.debts.find(debt => debt.id === 'travelvisa').statementCloseDay = 1;
  } });
  const stillFive = await read(beforeNextStatement, NEXT_LATE, [...history, ...paid(55, NEXT_LATE)], { secondMinimum: 60 });
  assert.deepEqual([stillFive.line.minimumPaidBefore || 0, stillFive.line.creditRow.paid, stillFive.line.creditRow.total, owes(stillFive),
    JSON.parse(JSON.stringify(stillFive.coverage.payments.map(payment => payment.minimumOccurrences.map(occurrence => [occurrence.scheduledDate, occurrence.amount]))))],
  [0, 55, 60, '$5', [[['2026-09-25', 25]], [['2026-10-11', 55]]]],
  'with no earlier payment allocated to the next minimum, 55 clears the 55 purchases but leaves 60 - 55 = 5 of the minimum');

  const backfill = await read(world, NEXT_LATE, [...history, ...latePair]);
  assert.deepEqual([backfill.line.target.amount, backfill.line.paidBack.amount,
    backfill.line.stillToPayBack.amount, backfill.line.deduction.amount],
    [55, 20, 55, 0], 'a posted pair without a minimum allocation is backfill, not carry settlement');

  const unmarked = latePair.map(row => [...row]);
  unmarked[0][4] = { ...unmarked[0][4], notes: null };
  const unmarkedWithMinimum = await read(world, NEXT_LATE, [...history, ...unmarked], { secondMinimum: 30 });
  assert.equal(unmarkedWithMinimum.line.paidBack.amount, 20, 'the receipt can still support ordinary payment activity');
  assert.deepEqual([unmarkedWithMinimum.line.target.amount, unmarkedWithMinimum.line.stillToPayBack.amount],
    [85, 85], 'amount/destination alone cannot turn backfill into a minimum-confirmed carry repayment');

  const partlyPaid = await read(world, NEXT, [purchase, ...paid(20)], { secondMinimum: 30, statement: true });
  assert.deepEqual([partlyPaid.line.minimum.amount, partlyPaid.line.target.amount,
    partlyPaid.line.stillToPayBack.amount, partlyPaid.line.deduction.amount],
    [35, 110, 110, 35], '80 carry includes the older five: add this period’s own 30, not the combined 35');

  const [namedButUnpaired] = paid(20, NEXT_LATE);
  const unpaired = await read(world, NEXT_LATE, [...history, namedButUnpaired]);
  assert.equal(unpaired.line.paidBack.amount, 20, 'separate paying-side evidence can be shown');
  assert.doesNotMatch(unpaired.sheet, /Earlier purchases to repay/);
  assert.equal(unpaired.line.stillToPayBack.amount, null, 'never retire a purchase carry from an unpaired debit');
  const inFlight = [...namedButUnpaired];
  inFlight[4] = { ...inFlight[4], is_pending: true, status: 'pending' };
  const pending = await read(world, NEXT_LATE, [...history, inFlight]);
  const disappeared = await read(world, NEXT_LATE, history);
  assert.equal(pending.line.paidBack.amount, 20, 'the incumbent paid display can show a pending debit');
  assert.deepEqual([pending.line.stillToPayBack.amount, disappeared.line.stillToPayBack.amount],
    [55, 55], 'an in-flight or disappeared payment cannot settle the carry');
}
module.exports = { proveUnpaidCardPurchaseCarry, read, loadWorld, paid, purchase, NEXT, NEXT_LATE };
if (require.main === module) {
  proveUnpaidCardPurchaseCarry().then(() => console.log('PASS unpaid card purchase carry'))
    .catch(error => { console.error(error); process.exitCode = 1; });
}
