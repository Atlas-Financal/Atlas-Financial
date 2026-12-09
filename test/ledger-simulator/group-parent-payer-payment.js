'use strict';
// #2001: invented provider rows through the served Stack page and assistant.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const { spawnSync } = require('node:child_process');
const GUARD = 'if (!card && tx.isGroup !== true && payDownOnly.has(tx.cardPaymentDestination)';
if (process.argv[2] === '--mutant') {
  const original = Module._extensions['.js'];
  Module._extensions['.js'] = (module, filename) => {
    if (!filename.endsWith('forecast-card-purchase-matching.js')) return original(module, filename);
    const code = fs.readFileSync(filename, 'utf8');
    assert.equal(code.split(GUARD).length, 2, 'unique group-parent guard');
    module._compile(code.replace(GUARD, 'if (!card && payDownOnly.has(tx.cardPaymentDestination)'), filename);
  };
}
const { world, account } = require('./household');
const { observation, publish } = require('./replay');
const { loadStackPage } = require('../lib/budget-page-harness');
const { buildPacket } = require('../../scripts/assistant-packet');

const seen = {};
async function read(kind) {
  const rows = [{ id: 773001, key: 'bills', cents: 1000, payee: 'ZZ123 MBNA PAYMENT', label: 'Credit Card Payment',
    notes: 'card payment: MBNA', raw: kind === 'parent' ? { is_group_parent: true } : kind === 'pair' ? { group_parent_id: 773999 } : {}, when: 3, sync: 3 }];
  if (kind === 'pair') rows.push({ id: 773002, key: 'manual', cents: -1000, payee: 'PAYMENT RECEIVED',
    label: 'Credit Card Payment', raw: { group_parent_id: 773999 }, when: 3, sync: 3 });
  const events = [{ start: 3, rows, entries: rows.map(({ id, key, cents }) => ({ id, key, cents, day: 3 })) }];
  const result = publish(await observation(73, 3, events, undefined, world(73, 3, events)));
  assert.ok(result.view.qualified && !result.view.retained, 'invented observation qualifies');
  const data = result.raw.data;
  // The harness normally loads the browser engine scripts in a VM. In the mutant
  // child, inject the mutated CommonJS engine too, so both page and packet use it.
  const Forecast = process.argv[2] === '--mutant' ? require('../../public/forecast') : null;
  const page = await loadStackPage({ data, Forecast });
  assert.equal(page.status(), 'rendered');
  assert.deepEqual(page.errors, []);
  const view = page.context().recommendation.payPeriodViews.find(v => v.role === 'active');
  const line = view.stackSummary.credit.lines.find(l => l.id === account.manual);
  const packet = buildPacket({ data, periods: null, questionsMarkdown: '' }).forecast;
  const button = page.blockHtml('credit').match(new RegExp('<button\\b[^>]*data-stack-sheet="card:' + account.manual + '"[^>]*>[\\s\\S]*?<\\/button>'))?.[0];
  assert.ok(button, 'the served Credit card row is present');
  const paid = line.paidBack.amount;
  // #2281 (b): the row prints the proved repayment of current spending, not the paying-side payment (published above as `paid`). No purchase is proved
  // repaid in this invented world, so the row prints no Paid back amount; the paying-side figure is asserted on the published line, and via the assistant below.
  assert.equal(line.currentPurchaseRepayment.amount, null);
  // This is a hand-entered-statement card (no transaction feed): its row prints its own published pair (Dale, 2026-12-09), asserted
  // by the caller below from `seen` so a mutant still fails the grouped-parent figure assertion first.
  assert.ok(line.headPair, 'a manual-statement card publishes its own pair');
  seen[kind] = { pair: line.headPair, row: /aria-label="Paid back/.test(button) };
  assert.equal(packet.predictedEndingBalance.amount, view.predictedEndingBalance, 'the assistant reads the same published ending balance');
  const terms = view.predictedEndingBalanceTerms;
  assert.ok(!Object.hasOwn(terms, 'manualCardPaymentBeyondMinimum') || Number.isFinite(terms.manualCardPaymentBeyondMinimum),
    'a present deduction must have a known numeric amount');
  return { paid, beyond: terms.manualCardPaymentBeyondMinimum ?? 0 };
}

async function proveGroupParentPayerPayment() {
  // Hand-calculated: one parent without children supplies no payment evidence;
  // a standalone debit and a two-child group each provide one payment of 10.
  assert.deepEqual(await read('parent'), { paid: 0, beyond: 0 }, 'a group parent is not an independent payment');
  assert.deepEqual(await read('plain'), { paid: 10, beyond: 10 }, 'ungrouped destination-identified debit counts once');
  assert.deepEqual(await read('pair'), { paid: 10, beyond: 10 }, 'the independently paired two-child payment counts once');
  // The card's own Credit pair (the ledger-noted payments over its latest balance): a group parent supplies no payment evidence, so the
  // pair's repaid side is withheld (a dash on the row), never the coerced zero the paid-back figure shows; a proved payment is counted once.
  assert.equal(seen.parent.pair.repaid.amount, null, 'a group parent does not give the pair a payment or a zero');
  assert.equal(seen.parent.row, false, 'the row prints no paying-side payment for the group parent');
  for (const kind of ['plain', 'pair']) {
    assert.equal(seen[kind].pair.repaid.amount, 10, kind + ': the pair repaid is the one noted payment');
    assert.equal(seen[kind].pair.repaid.trust, 'calculated');
    assert.equal(seen[kind].pair.owed.amount, 4105, kind + ': the balance is not reduced by the payment');
    assert.equal(seen[kind].row, true, kind + ': the row prints the noted payment');
  }
}

async function run() {
  await proveGroupParentPayerPayment();
  const child = spawnSync(process.execPath, [__filename, '--mutant'], { encoding: 'utf8', timeout: 120000 });
  assert.equal(child.status, 0, 'the old shortcut must be caught: ' + child.stdout + child.stderr);
  assert.match(child.stdout, /MUTANT CAUGHT: a group parent is not an independent payment/,
    'the mutant must fail the specific grouped-parent figure assertion');
}
if (require.main === module) {
  (process.argv[2] === '--mutant' ? proveGroupParentPayerPayment().then(
    () => { console.log('MUTANT SURVIVED'); process.exitCode = 1; },
    error => { console.log('MUTANT CAUGHT: ' + error.message.split('\n')[0]); }) : run())
    .catch(error => { console.error(error); process.exitCode = 1; });
}
module.exports = { proveGroupParentPayerPayment: run };
