'use strict';

// Amendment 3.3, decision 1: "One unsorted item does not withhold it." Decision 2: "A credit of unknown purpose on a card is ignored
// until identified. So while anything is unsorted the figure can be low, never high." Decision 4: "no spending permission, transfer or
// sweep amount, and no card minimum marked paid, from unidentified evidence."
// A cold start: no earlier picture exists. Invented household, in cents. Surplus with nothing extra: 163206.
//   an unknown 50.00 or 9,000.00 credit into Bills: ignored, 163206.
//   an unnamed 60.00 debit: 163206 - 6000 = 157206, with or without the 50.00 credit.
//   an unnamed 8,000.00 debit: 163206 - 800000 = -636794, with or without the 50.00 credit.
const assert = require('node:assert/strict');
const { loadWithInventedIdentity } = require('../lib/invented-identity');
const { world } = require('./household');
const { observation, publish } = require('./replay');
const F = require('../../public/forecast');
const Assistant = require('../../scripts/assistant-packet');
const Operating = require('../../scripts/operating-answer');
const Live = require('../../scripts/live-plan');
const aggregate = loadWithInventedIdentity('card-coverage-aggregate-world');
const { loadStackPage, stripMarkup } = require('../lib/budget-page-harness');
const { withSimulatorCardEvidence } = require('../lib/invented-card-evidence');
// The two places that state money available in words: the assistant's spendable cash and the operating answer.
const spendable = data => [Assistant.buildPacket({ data, periods: null, questionsMarkdown: '' }).current.spendableHouseholdCash,
  Operating.fromRefreshedState(data, {}).moneyAvailable];
const SEED = 73, DAY = 3;
const debit = cents => ({ id: 2, key: 'bills', cents, label: 'Payment, Transfer', payee: 'ZZ123 TFR-TO C/C', when: DAY, sync: DAY });
const credit = cents => ({ id: 4, key: 'bills', cents: -cents, label: 'Credit Card Payment', payee: 'PAYMENT - THANK YOU', when: DAY, sync: DAY, pending: false });

async function read(rows) {
  const event = { start: DAY, rows, entries: rows.map(({ id, key, cents, when }) => ({ id, key, cents, day: when })) };
  const { data } = publish(await observation(SEED, DAY, [event], undefined, world(SEED, DAY, [event]))).raw;
  const advice = F.recommend(data.plan, F.budgetAsOf(data), F.budgetRecommendInputs(data));
  const view = advice.payPeriodViews.find(row => row.role === 'active');
  return { data, advice, view, surplus: view.stackSummary.surplus };
}

async function proveUnknownBillsCreditKeepsSurplus() {
  for (const [name, rows, expected] of [
    ['a 50.00 credit', [credit(5000)], 163206],
    ['a 9,000.00 credit', [credit(900000)], 163206],
    ['a 60.00 debit alone', [debit(6000)], 157206],
    ['a 60.00 debit and a 50.00 credit', [debit(6000), credit(5000)], 157206],
    ['an 8,000.00 debit and a 50.00 credit', [debit(800000), credit(5000)], -636794],
  ]) {
    const { data, advice, view, surplus } = await read(rows);
    const credited = rows.some(row => row.cents < 0);
    assert.equal(surplus.amount === null ? null : Math.round(surplus.amount * 100), expected, name + ': Surplus');
    assert.equal(surplus.trust, 'estimated', name + ': an estimate, never surer');
    assert.equal(view.fromTodayFunding.availableNow, null, name + ': no movable money is published from it');
    assert.equal(advice.weekly, null, name + ': no weekly cap');
    assert.equal(advice.paydayAllocation.spendPermission, null, name + ': no spending permission');
    const [cash, operating] = spendable(data);
    assert.equal(cash.value === null, credited, name + ': the assistant withholds spendable cash only beside the unknown credit');
    assert.equal(operating.value === null, credited, name + ': the operating answer states no money available beside it');
  }
  proveSpendableFigures();
  proveCancelledPayment();
  await provePageSaysNothingNew();
}

// Bills 500, an 80 card purchase. An unknown 80 back into Bills: 580 is on the account, and the 80 is nobody's to spend yet.
function proveSpendableFigures() {
  const purchase = ['card', 80, null, 'purchase'];
  const known = aggregate.run(aggregate.world([purchase])), unknown = aggregate.run(aggregate.world([purchase, ['bills', -80, null, 'cash']]));
  // One card, with a feed, and no other unnamed row: the credit alone makes the coverage an estimate, which is what withholds the figures.
  assert.deepEqual([known, unknown].map(x => [x.coverage.status, x.coverage.trust === 'estimated', x.coverage.unidentifiedReturn === true]),
    [['ready', false, false], ['ready', true, true]], 'nothing else is uncertain in this household');
  assert.deepEqual(spendable(known.observed.data).map(row => row.value), [500, 500], 'nothing unknown: 500 and 500');
  const [cash, operating] = spendable(unknown.observed.data);
  assert.deepEqual([cash.status, cash.value, cash.reason], ['unavailable', null, 'A credit into Bills is not identified yet.'], 'the assistant: withheld, with its reason');
  assert.equal(operating.value, null, 'the operating answer: withheld');
  assert.deepEqual([known, unknown].map(s => s.advice.paydayAllocation.available), [500, null], 'the page reads its Money available here: withheld');
  assert.equal(unknown.advice.paydayShellTrust.available, 'unknown', 'and it carries no trust');
}

// Decision 3: the page gets no new explanation. Every visible line of the current period, with and without the unknown 80.
async function provePageSaysNothingNew() {
  const lines = async rows => {
    const { data } = Live.fromObservation(aggregate.world(rows));
    withSimulatorCardEvidence(data, F);
    const page = await loadStackPage({ data });
    assert.equal(page.status(), 'rendered');
    const root = page.document.__root, panel = root.querySelector('#stack-budget-today-evidence');
    const parts = ['timeline', 'waterfall', 'cards', 'credit'].map(name => [name, root.querySelector('[data-stack-block="' + name + '"]')])
      .concat([['cash panel', panel], ['cash panel', panel.querySelector('[data-stack-operating-cash]')]]);
    return parts.flatMap(([name, el]) => el.innerHTML.replace(/<(p|div|h\d|li|details|summary|section|button|span)\b/g, '\n<$1').split('\n')
      .map(stripMarkup).filter(Boolean).map(text => name + ': ' + text));
  };
  const purchase = ['card', 80, null, 'purchase'];
  const without = await lines([purchase]), beside = await lines([purchase, ['bills', -80, null, 'cash']]);
  const minus = (a, b) => { const left = b.slice(); return a.filter(line => { const i = left.indexOf(line); if (i !== -1) left.splice(i, 1); return i === -1; }); };
  assert.deepEqual(minus(without, beside), ['cards: $500 now', 'cash panel: $500.00', 'cash panel: Cash until payday Covered', 'cash panel: Open · Sep 20 $500',
    'cash panel: Low · Oct 1 $405', 'cash panel: Close · Oct 1 $405', 'cash panel: As of Sep 20. Same-day pay is counted before bills.'],
  'gone beside the unknown 80: only the money-available figures, and the old balance');
  assert.deepEqual(minus(beside, without).sort(), [
    // The bank balance and the bank row itself, as for any posted row.
    'cards: $580 now', 'cards: Transaction', 'cards: Sep 20', 'cards: +$80',
    // The page's own existing rows for an unmatched reversal (stack-waterfall.js, stack-credit.js): shown before this change too.
    'waterfall: Reversal Sep 20', 'waterfall: −$80', 'credit: Unassigned payments', 'credit: Sep 20 · Reversal −$80',
    // The page's own existing notes for a withheld figure.
    'cash panel: Unavailable', 'cash panel: Money available: unavailable.', 'cash panel: Cash until payday —'].sort(), 'new beside the unknown 80: nothing else, and no explanation');
  assert(!beside.some(line => /identified yet/.test(line)), 'the assistant\'s reason never reaches the page');
}

// The bank cancels a card payment: 60 leaves Bills and comes back the same day, both posted, both filed as a card payment. The notes are
// ordinary words, which name no card Atlas can read. By hand nothing moved: Surplus 1,000 pay - 150 budget = 850. The 80 purchase covers
// the card's 25 minimum (Amendment 3.8: the larger of the two, never both) and sits inside the budget.
// This file was written before the change for Amendment 3.8, with 825 and 765 as temporary figures, 25 low. That change is in: 850.
// KNOWN LIMIT: the engine cannot see that the credit cancels the payment. It counts the 60 out and ignores the 60 back, so Surplus reads
// 850 - 60 = 790 here: 60 low from the cancelled payment, until the cancellation is recognised. That is the cautious side.
function proveCancelledPayment() {
  const row = (amount, payee, notes, extra) => ['bills', amount, null, 'cash', { payee, original_name: payee, category_name: 'Credit Card Payment', notes, ...extra }];
  const name = x => { x.data.debts[0].label = 'Harbour Card'; x.payload.accounts[3].name = 'Harbour Card 1234'; };
  const purchase = ['card', 80, null, 'purchase'];
  assert.equal(aggregate.run(aggregate.world([purchase], { edit: name })).period.stackSummary.surplus.amount, 850, 'without the two rows: 1,000 - 150');
  for (const [how, extra] of [['ungrouped', {}], ['grouped', { group_parent_id: 777001 }]]) {
    const s = aggregate.run(aggregate.world([purchase, row(60, 'AUTOPAY', 'autopay to Harbour Card ...1234', extra),
      row(-60, 'AUTOPAY DELETED', 'reverses autopay to Harbour Card ...1234', extra)], { edit: name }));
    const credit = s.period.stackSummary.credit.lines.find(line => line.id === 'travelvisa');
    assert.equal(s.period.stackSummary.surplus.amount, 790, how + ' cancelled payment: Surplus 790 is the current reading (by hand 850: 60 for the cancelled payment)');
    assert.equal(s.period.fromTodayFunding.availableNow, null, how + ' cancelled payment: available now is withheld');
    assert.deepEqual(spendable(s.observed.data).map(item => item.value), [null, null], how + ' cancelled payment: the returned 60 is not spendable');
    assert.equal(credit.paidBack.amount, null, how + ' cancelled payment: the card shows nothing paid back');
    assert.notEqual(credit.minimumCovered.value, true, how + ' cancelled payment: the minimum is not marked paid');
  }
}

module.exports = { proveUnknownBillsCreditKeepsSurplus };
if (require.main === module) proveUnknownBillsCreditKeepsSurplus().then(() => console.log('PASS unknown Bills credit keeps Surplus')).catch(error => { console.error(error); process.exitCode = 1; });
