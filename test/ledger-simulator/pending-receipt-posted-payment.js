'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const { spawnSync } = require('node:child_process');

const GUARD = 'if (!notedBesidePending) cash[0].paired = true;';
// Child mode (below): patch the module before anything loads it.
if (process.argv[2] === '--mutated' && require.main === module) {
  const original = Module._extensions['.js'];
  Module._extensions['.js'] = (module, filename) => {
    if (!filename.endsWith('forecast-card-purchase-matching.js')) return original(module, filename);
    const source = fs.readFileSync(filename, 'utf8');
    if (!source.includes(GUARD)) { console.log('GUARD NOT FOUND'); process.exit(2); }
    return module._compile(source.replace(GUARD, 'cash[0].paired = true;'), filename);
  };
}

const Forecast = require('../../public/forecast');
const { world } = require('./household');
const { observation, publish } = require('./replay');

// #1835 / OD-044. A posted Bills debit whose own ledger note names the card is
// a payment toward that card. The card's matching receipt still pending must
// not make it look unpaid: the posted payment counts once, with the receipt
// absent, pending or posted. A debit with no note is a control that is
// unchanged by this fix.
const SEED = 73, START = 3, AMOUNT = 20;
const debit = { id: 773001, key: 'bills', cents: AMOUNT * 100, label: 'Payment, Transfer',
  payee: 'ZZ123 TFR-TO C/C', notes: 'card payment: Travel Visa', when: START, sync: START };
const receipt = pending => ({ id: 773002, key: 'card', cents: -AMOUNT * 100, label: 'Credit Card Payment',
  payee: 'PAYMENT THANK YOU', when: START, sync: START, pending });

async function read(rows) {
  const entries = rows.filter(row => !row.pending).map(({ id, key, cents, when }) => ({ id, key, cents, day: when }));
  const events = [{ start: START, rows, entries }];
  const input = world(SEED, START, events);
  input.data.plan.obligations.find(row => row.id === 'sim-card-minimum').amount = AMOUNT;
  const result = publish(await observation(SEED, START, events, undefined, input));
  assert.ok(result.view.qualified && !result.view.retained, 'the invented reading qualifies');
  const { data } = result.raw;
  const advice = Forecast.recommend(data.plan, Forecast.budgetAsOf(data), Forecast.budgetRecommendInputs(data));
  const credit = advice.payPeriodViews.find(view => view.role === 'active').stackSummary.credit;
  const card = credit.lines.find(line => line.id === 'travelvisa');
  return { ledger: advice.cardPurchaseCoverage, view: result.view, card, paid: result.view.amounts.cardPaid, covered: card.minimumCovered.value };
}

async function provePendingReceiptPostedPayment() {
  const absent = await read([debit]);
  const pending = await read([debit, receipt(true)]);
  const posted = await read([debit, receipt(false)]);
  for (const [label, result] of [['absent', absent], ['pending', pending], ['posted', posted]]) {
    assert.equal(result.paid, AMOUNT * 100, label + ': Budget Paid back counts the posted payment once');
    assert.equal(result.covered, true, label + ': the minimum is covered');
    assert.deepEqual(result.view.coverageIssues, absent.view.coverageIssues, label + ': no new coverage issue');
  }
  // The ledger's own reading, which the figures above no longer depend on alone (#1982: Bills also follows Credit's
  // posted paying-side reading): the pending receipt must not claim the posted noted debit, so the noted payment is
  // reconciled to the minimum exactly as with the receipt absent.
  for (const [label, result] of [['absent', absent], ['pending', pending], ['posted', posted]]) {
    assert.deepEqual(result.ledger.minimumCoverage.map(row => [row.status, row.covered]),
      absent.ledger.minimumCoverage.map(row => [row.status, row.covered]), label + ': the ledger reads the same coverage');
    assert.ok(result.ledger.minimumCoverage.some(row => row.status === 'covered-by-payment' && row.covered === AMOUNT),
      label + ': the ledger itself reconciles the noted payment to the minimum');
  }
  // The money left on Bills is the figure the household reads: the same with
  // the receipt absent, pending or posted, so the payment is held out once.
  for (const field of ['billsEnd', 'bad', 'surplus', 'cardPaid']) {
    assert.equal(pending.view.amounts[field], absent.view.amounts[field], field + ': a pending receipt changes nothing');
    assert.equal(posted.view.amounts[field], absent.view.amounts[field], field + ': the receipt posting later does not count it twice');
  }
  // Control: with no note on the debit nothing is claimed ahead of the
  // receipt. A pending receipt leaves the figures exactly as with no receipt
  // (unchanged by this fix), and they differ from the noted payment's.
  const bare = { ...debit, notes: undefined };
  const bareAbsent = await read([bare]), barePending = await read([bare, receipt(true)]);
  for (const field of ['billsEnd', 'bad', 'surplus']) {
    assert.equal(barePending.view.amounts[field], bareAbsent.view.amounts[field], field + ': unnoted control is unchanged');
  }
  // "Paid back" is the one figure that differs. By hand: with no receipt nothing names this card, so 0 was paid back. With the pending
  // receipt of 20 on the card it is 0 or 20, and nothing says which yet: a zero that is not proved is withheld (amendment 3.1, parts 1 and 2).
  assert.equal(bareAbsent.view.amounts.cardPaid, 0, 'no payment names the card: nothing paid back');
  assert.equal(barePending.view.amounts.cardPaid, null, 'a pending receipt nobody confirmed: withheld, neither 0 nor 20');
  // Amendment 3.2: a payment nobody named is kept reserved until it is confirmed. By hand: the 20 has left Bills and the minimum of 20
  // is still held, so Bills ends 20 below the noted payment's figure (5,923.51 - 20 = 5,903.51), and Surplus with it.
  for (const field of ['billsEnd', 'surplus']) {
    assert.equal(barePending.view.amounts[field], absent.view.amounts[field] - AMOUNT * 100, field + ': the unnoted debit does not release the minimum');
  }
}

// Mutation check: with the one guard in pairLegs removed (the pending receipt
// claims the posted noted debit again), the same proof must fail. Run in a
// child process so the mutated module never reaches this one.
async function provePendingReceiptMutationCaught() {
  const child = spawnSync(process.execPath, [__filename, '--mutated'], { encoding: 'utf8', timeout: 120000 });
  assert.equal(child.status, 0, 'the mutant must be caught: ' + child.stdout + child.stderr);
  assert.match(child.stdout, /MUTANT CAUGHT/);
}

if (process.argv[2] === '--mutated' && require.main === module) {
  provePendingReceiptPostedPayment().then(
    () => { console.log('MUTANT SURVIVED'); process.exit(1); },
    error => { console.log('MUTANT CAUGHT: ' + String(error.message).split('\n')[0]); process.exit(0); });
}

module.exports = { provePendingReceiptPostedPayment: async () => {
  await provePendingReceiptPostedPayment();
  await provePendingReceiptMutationCaught();
} };
