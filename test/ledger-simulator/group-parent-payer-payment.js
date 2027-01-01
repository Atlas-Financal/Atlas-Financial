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
    if (filename.endsWith('forecast-card-rule.js')) {
      const code = fs.readFileSync(filename,'utf8'), guard = '&& tx.isGroup !== true && !skipSplitParent(tx,packet) && tx.representedBill';
      assert.equal(code.split(guard).length,2,'unique payer-walk group-parent guard');
      return module._compile(code.replace(guard,'&& tx.representedBill'),filename);
    }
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
  // Owner, Dec 18 2026: every row reads paid / total. Amendment 3.6: a side with nothing known reads $0. Nothing was bought and no minimum is due, so the
  // total is 0. No purchase is there to be repaid: that figure is 0, or unknown, never the 10.
  assert.equal(line.currentPurchaseRepayment.amount || 0, 0);
  const printed = [...button.matchAll(/aria-label="(Paid back|Total) ([^"]*)"/g)].map(m => m[2]);
  assert.deepEqual(printed, ['$' + (paid ?? 0), '$0'], 'the row prints what was paid of the total');
  assert.equal(packet.predictedEndingBalance.amount, view.predictedEndingBalance, 'the assistant reads the same published ending balance');
  const terms = view.predictedEndingBalanceTerms;
  assert.ok(!Object.hasOwn(terms, 'manualCardPaymentBeyondMinimum') || Number.isFinite(terms.manualCardPaymentBeyondMinimum),
    'a present deduction must have a known numeric amount');
  return { surplus: view.predictedEndingBalance, paid, beyond: terms.manualCardPaymentBeyondMinimum ?? 0 };
}

async function proveGroupParentPayerPayment() {
  // Hand-calculated: one parent without children supplies no payment evidence;
  // a standalone debit and a two-child group each provide one payment of 10.
  // The parent's own payment is unknown, not a known 0 (Amendment 3.6 keeps the two apart below the page).
  assert.deepEqual(await read('parent'), { surplus: 1632.06, paid: null, beyond: 0 }, 'a group parent is not an independent payment');
  assert.deepEqual(await read('plain'), { surplus: 1622.06, paid: 10, beyond: 10 }, 'ungrouped destination-identified debit counts once');
  assert.deepEqual(await read('pair'), { surplus: 1622.06, paid: 10, beyond: 10 }, 'the independently paired two-child payment counts once');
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
