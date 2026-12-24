'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const { spawnSync } = require('node:child_process');

const GUARD = 'const payDownReceipt = payDownCredit && tx.isGroup !== true';
const PAYMENT_LIKE_GUARD = 'const ownPaymentLike = tx => tx.isGroup !== true';
// Child mode (below): patch the module before anything loads it.
if ((process.argv[2] === '--mutated' || process.argv[2] === '--mutated-payment-like') && require.main === module) {
  const original = Module._extensions['.js'];
  Module._extensions['.js'] = (module, filename) => {
    if (!filename.endsWith('forecast-card-purchase-matching.js')) return original(module, filename);
    const source = fs.readFileSync(filename, 'utf8');
    if (process.argv[2] === '--mutated') {
      if (!source.includes(GUARD)) { console.log('GUARD NOT FOUND'); process.exit(2); }
      const mutated = source.replace(
        /const payDownReceipt = payDownCredit && tx\.isGroup !== true[\s\S]*?\);/,
        'const payDownReceipt = payDownCredit;'
      );
      return module._compile(mutated, filename);
    }
    if (!source.includes(PAYMENT_LIKE_GUARD)) { console.log('PAYMENT_LIKE_GUARD NOT FOUND'); process.exit(2); }
    const mutated = source.replace(
      /const ownPaymentLike = tx => tx\.isGroup !== true\s*&& \(([^;]+)\);/,
      'const ownPaymentLike = tx => $1;'
    );
    return module._compile(mutated, filename);
  };
}

const Forecast = require('../../public/forecast');
const { account, world } = require('./household');
const { observation, publish } = require('./replay');

// #1983 / OD-044 / Rule 17. A shop refund (grouped or ungrouped) on a
// pay-down-only card is not a card-payment receipt and must not pair with an
// unnoted same-day Bills transfer. Balance After Deductions keeps
// manualCardPaymentBeyondMinimum at 0 and preserves the unconfirmed-destination
// warning, matching Credit ($0 paid) and ordinary spending cards. A genuine
// pay-down receipt still pairs cleanly on both readers.
const SEED = 73, DAY = 3, CENTS = 1000;
const DEBIT = { id: 774001, key: 'bills', cents: CENTS, payee: 'ZZ123 TFR-TO C/C', label: 'Payment, Transfer' };

async function read(key, rows) {
  const shaped = rows.map(row => ({ ...row, when: DAY, sync: DAY }));
  const events = [{ start: DAY, rows: shaped, entries: shaped.map(({ id, key: k, cents }) => ({ id, key: k, cents, day: DAY })) }];
  const result = publish(await observation(SEED, DAY, events, undefined, world(SEED, DAY, events)));
  assert.ok(result.view.qualified && !result.view.retained, 'the invented reading qualifies');
  const { data } = result.raw;
  const advice = Forecast.recommend(data.plan, Forecast.budgetAsOf(data), Forecast.budgetRecommendInputs(data));
  const active = advice.payPeriodViews.find(view => view.role === 'active');
  const creditLine = active.stackSummary.credit.lines.find(line => line.id === account[key]);
  const namedPaymentTerm = active.predictedEndingBalanceTerms?.manualCardPaymentBeyondMinimum || 0;
  return {
    view: result.view,
    creditPaid: creditLine.paidBack.amount,
    creditRow: creditLine.creditRow, // the pair the page prints
    namedPaymentTerm,
    estimateBasis: advice.cardPurchaseCoverage.estimateBasis ?? null,
  };
}

// 3.1-1 dash when unsupported, zero only when verified; 3.1-3 the unnamed debit is on no card; 3.3 item 2 a card-side credit of
// unknown purpose is ignored until identified: with such a credit on the card its Paid cannot be a verified zero, so the engine keeps it unproven (null) while the row the household reads prints $0 (3.6).
async function provePayDownCardShopRefund() {
  const debitOnly = await read('manual', [DEBIT]);
  assert.equal(debitOnly.creditPaid, 0, 'debit-only: Credit paid is 0');
  assert.equal(debitOnly.namedPaymentTerm, 0, 'debit-only: manualCardPaymentBeyondMinimum is 0');
  assert.equal(debitOnly.estimateBasis, 'card-payment-destination-unconfirmed', 'debit-only: destination unconfirmed');

  const spendingRefund = await read('card', [
    DEBIT,
    { id: 774002, key: 'card', cents: -CENTS, payee: 'Invented shop', label: 'Groceries',
      notes: 'Refund for returned groceries', raw: { is_group_parent: true } },
  ]);
  assert.equal(spendingRefund.creditRow.paid, 0, 'spending-card-refund: the Credit row prints $0 paid (3.6)');
  assert.equal(spendingRefund.creditPaid, null, 'spending-card-refund: paidBack stays unproven in the engine (3.6(b), 3.3 item 2)');
  assert.equal(spendingRefund.namedPaymentTerm, 0, 'spending-card-refund: manualCardPaymentBeyondMinimum is 0');
  assert.equal(spendingRefund.estimateBasis, 'card-coverage-rows-unconfirmed',
    'parent-only credit and unpaired debit both stay unconfirmed');

  const paydownGroupedRefund = await read('manual', [
    DEBIT,
    { id: 774003, key: 'manual', cents: -CENTS, payee: 'Invented shop', label: 'Groceries',
      notes: 'Refund for returned groceries', raw: { is_group_parent: true } },
  ]);
  assert.deepEqual(paydownGroupedRefund.view.coverageIssues, [], 'paydown-card-refund: no unexpected-activity withhold');
  assert.equal(paydownGroupedRefund.creditRow.paid, 0, 'paydown-card-refund: the Credit row prints $0 paid (3.6)');
  assert.equal(paydownGroupedRefund.creditPaid, null, 'paydown-card-refund: paidBack stays unproven in the engine (3.6(b), 3.3 item 2)');
  assert.equal(paydownGroupedRefund.namedPaymentTerm, 0,
    'paydown-card-refund: grouped shop refund must not move money into manualCardPaymentBeyondMinimum');
  assert.equal(paydownGroupedRefund.estimateBasis, 'card-coverage-rows-unconfirmed',
    'parent-only credit and unpaired debit both stay unconfirmed');

  const paydownUngroupedRefund = await read('manual', [
    DEBIT,
    { id: 774004, key: 'manual', cents: -CENTS, payee: 'Invented shop', label: 'Groceries',
      notes: 'Refund for returned groceries', raw: {} },
  ]);
  assert.deepEqual(paydownUngroupedRefund.view.coverageIssues, [], 'ungrouped refund: no unexpected-activity withhold');
  assert.equal(paydownUngroupedRefund.creditRow.paid, 0, 'ungrouped refund: the Credit row prints $0 paid (3.6)');
  assert.equal(paydownUngroupedRefund.creditPaid, null, 'ungrouped refund: paidBack stays unproven in the engine (3.6(b), 3.3 item 2)');
  assert.equal(paydownUngroupedRefund.namedPaymentTerm, 0,
    'ungrouped refund: must not move money into manualCardPaymentBeyondMinimum');
  assert.equal(paydownUngroupedRefund.estimateBasis, 'card-coverage-rows-unconfirmed',
    'ungrouped refund: both destination and credit purpose stay unconfirmed');

  const standalonePaydownParent = await read('manual', [
    DEBIT,
    { id: 774006, key: 'manual', cents: -CENTS, payee: 'PAYMENT RECEIVED', label: 'Credit Card Payment',
      raw: { is_group_parent: true } },
  ]);
  assert.deepEqual(standalonePaydownParent.view.coverageIssues, [],
    'standalone paydown group parent: no unexpected-activity withhold');
  assert.equal(standalonePaydownParent.creditRow.paid, 0, 'standalone paydown group parent: the Credit row prints $0 paid (3.6)');
  assert.equal(standalonePaydownParent.creditPaid, null, 'standalone paydown group parent: paidBack stays unproven in the engine (3.6(b), 3.3 item 2)');
  assert.equal(standalonePaydownParent.namedPaymentTerm, 0,
    'standalone paydown group parent: must not assign unrelated Bills cash to manualCardPaymentBeyondMinimum');
  assert.equal(standalonePaydownParent.estimateBasis, 'card-coverage-rows-unconfirmed',
    'standalone paydown group parent: unconfirmed destination and credit purpose stay intact');

  const standaloneSpendingParent = await read('card', [
    DEBIT,
    { id: 774007, key: 'card', cents: -CENTS, payee: 'PAYMENT RECEIVED', label: 'Credit Card Payment',
      raw: { is_group_parent: true } },
  ]);
  assert.deepEqual(standaloneSpendingParent.view.coverageIssues, [],
    'standalone spending group parent: coverage ready');
  assert.equal(standaloneSpendingParent.creditRow.paid, 0, 'standalone spending group parent: the Credit row prints $0 paid (3.6)');
  assert.equal(standaloneSpendingParent.creditPaid, null, 'standalone spending group parent: paidBack stays unproven in the engine (3.6(b), 3.3 item 2)');
  assert.equal(standaloneSpendingParent.namedPaymentTerm, 0,
    'standalone spending group parent: manualCardPaymentBeyondMinimum is 0');
  assert.equal(standaloneSpendingParent.estimateBasis, 'card-coverage-rows-unconfirmed',
    'standalone spending group parent: unconfirmed destination and credit purpose stay intact');

  const realReceipt = await read('manual', [
    DEBIT,
    { id: 774005, key: 'manual', cents: -CENTS, payee: 'PAYMENT RECEIVED', label: 'Payment, Transfer',
      notes: 'card payment: MBNA; from Bills', raw: {} },
  ]);
  assert.deepEqual(realReceipt.view.coverageIssues, [], 'real-paydown-receipt: coverage ready');
  assert.equal(realReceipt.creditPaid, 10, 'real-paydown-receipt: Credit paid is 10');
  assert.equal(realReceipt.namedPaymentTerm, 10, 'real-paydown-receipt: manualCardPaymentBeyondMinimum is 10');
  assert.equal(realReceipt.estimateBasis, null, 'real-paydown-receipt: no unconfirmed estimate');
}

async function provePayDownCardShopRefundMutationCaught() {
  for (const flag of ['--mutated', '--mutated-payment-like']) {
    const child = spawnSync(process.execPath, [__filename, flag], { encoding: 'utf8', timeout: 120000 });
    assert.equal(child.status, 0, `the mutant (${flag}) must be caught: ` + child.stdout + child.stderr);
    assert.match(child.stdout, /MUTANT CAUGHT/);
  }
}

if ((process.argv[2] === '--mutated' || process.argv[2] === '--mutated-payment-like') && require.main === module) {
  provePayDownCardShopRefund().then(
    () => { console.log('MUTANT SURVIVED'); process.exit(1); },
    error => { console.log('MUTANT CAUGHT: ' + String(error.message).split('\n')[0]); process.exit(0); });
}

module.exports = {
  provePayDownCardShopRefund: async () => {
    await provePayDownCardShopRefund();
    await provePayDownCardShopRefundMutationCaught();
  },
};
