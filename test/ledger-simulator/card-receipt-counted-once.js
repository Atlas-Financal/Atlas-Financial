'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const { spawnSync } = require('node:child_process');

const GUARD = 'if (mine.length !== 1) continue;';
// Child mode (below): patch the module before anything loads it.
if (process.argv[2] === '--mutated' && require.main === module) {
  const original = Module._extensions['.js'];
  Module._extensions['.js'] = (module, filename) => {
    if (!filename.endsWith('forecast-card-period.js')) return original(module, filename);
    const source = fs.readFileSync(filename, 'utf8');
    if (!source.includes(GUARD)) { console.log('GUARD NOT FOUND'); process.exit(2); }
    return module._compile(source.replace(GUARD, "if (!mine.length && landings.length) { debit.inferred = { cardId: landings[0].cardId }; continue; } " + GUARD), filename);
  };
}

const Forecast = require('../../public/forecast');
const { world } = require('./household');
const { observation, publish } = require('./replay');

// #1862 / OD-044. Two un-noted Bills debits fit the card's one minimum. Only the
// first has a posted receipt of the same amount on the card. That receipt
// already accounts for the minimum, so the second debit has no evidence left:
// it stays unassigned and Paid back counts the receipt once. Alone, the second
// debit has no independent receipt or named destination.
const SEED = 73, START = 3, AMOUNT = 20;
const first = { id: 774001, key: 'bills', cents: AMOUNT * 100, label: 'Payment, Transfer',
  payee: 'ZZ123 TFR-TO C/C', when: START, sync: START };
const second = { id: 774002, key: 'bills', cents: AMOUNT * 100 + 50, label: 'Payment, Transfer',
  payee: 'ZZ124 TFR-TO C/C', when: START, sync: START };
const receipt = { id: 774003, key: 'card', cents: -AMOUNT * 100, label: 'Credit Card Payment',
  payee: 'PAYMENT THANK YOU', when: START, sync: START, pending: false };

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
  return { view: result.view, card, paid: result.view.amounts.cardPaid, unassigned: credit.unconfirmedPayments.map(p => p.amount) };
}

async function proveCardReceiptCountedOnce() {
  const both = await read([first, second, receipt]);
  assert.equal(both.paid, AMOUNT * 100, 'Budget Paid back counts the receipt-backed payment once');
  assert.equal(both.card.paidBack.amount, AMOUNT, 'Credit line: the receipt-backed payment only');
  assert.deepEqual(both.unassigned, [AMOUNT + 0.5], 'the other debit stays on the list that needs a destination');
  assert.equal(both.card.minimumCovered.value, true, 'the minimum is covered by the one receipt-backed payment');
  // A receipted payment above the minimum covers it too.
  const over = await read([{ ...first, cents: 2500 }, second, { ...receipt, cents: -2500 }]);
  assert.equal(over.paid, 2500, 'an overpayment with its own receipt counts once');
  assert.deepEqual(over.unassigned, [AMOUNT + 0.5], 'the other debit stays unassigned');
  // Amendments 3.1-3 and 3.2, H7: neither a ledger note nor a receipt supports attribution.
  const alone = await read([second]);
  assert.equal(alone.paid, 0, 'amount alone proves no payment');
  assert.equal(alone.card.paidBack.trust, 'estimated');
  assert.deepEqual(alone.unassigned, [AMOUNT + 0.5]);
}

// Mutation check: if an unmatched debit can reuse a receipt,
// the same proof must fail. Run in a child process so the mutated module never
// reaches this one.
async function proveCardReceiptMutationCaught() {
  const child = spawnSync(process.execPath, [__filename, '--mutated'], { encoding: 'utf8', timeout: 120000 });
  assert.equal(child.status, 0, 'the mutant must be caught: ' + child.stdout + child.stderr);
  assert.match(child.stdout, /MUTANT CAUGHT/);
}

if (process.argv[2] === '--mutated' && require.main === module) {
  proveCardReceiptCountedOnce().then(
    () => { console.log('MUTANT SURVIVED'); process.exit(1); },
    error => { assert.equal(error.code, 'ERR_ASSERTION'); console.log('MUTANT CAUGHT: ' + String(error.message).split('\n')[0]); process.exit(0); });
}

module.exports = { proveCardReceiptCountedOnce: async () => {
  await proveCardReceiptCountedOnce();
  await proveCardReceiptMutationCaught();
} };
