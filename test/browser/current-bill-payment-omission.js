'use strict';

// Local triage for #1762 item 1. It records the existing omission on the served page.
// Run: node test/browser/current-bill-payment-omission.js
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');

const bill = { id: 'invented-utility', label: 'Invented utility', payee: 'Invented utility company',
  amount: 71, frequency: 'monthly', day: 12, confidence: 'confirmed' };
const occurrence = '2026-10-12';

function observation() {
  const w = H.baseWorld('2026-10-14');
  const payment = (date, amount, notes) => H.lm({ date, amount, notes, category: 'Utilities',
    account: 'chequing-a', payee: bill.payee });
  w.bills = [bill];
  w.transactions = [
    H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    payment('2026-09-12', 61, 'bill verified'),
    payment(occurrence, 71),
  ];
  w.amountHistory = { transactions: w.transactions };
  const { data, packet, error } = H.dataOf(w);
  assert.ifError(error);
  const tied = packet.representedActuals.find(row => row.id === bill.id && row.date === occurrence);
  assert.ok(tied?.transactionId, 'observer tied the current occurrence to the debit');
  assert.deepEqual([tied.postedOn, tied.actual], [occurrence, 71]);
  const debit = packet.transactions.find(row => row.id === tied.transactionId);
  assert.deepEqual([debit.date, debit.amount, debit.atlasAccountId, debit.pending], [occurrence, 71, 'chequing-a', false]);
  return data;
}

async function proveOmission(data) {
  const app = await H.openBudget(data, { view: 'stack' });
  const { page } = app;
  try {
    await page.locator('[data-stack-card="bills"] > summary').click();
    await page.locator(`[data-stack-sheet="bill:${bill.id}@${occurrence}"]`).click();
    const sheet = page.locator('.stack-sheet[role="dialog"]');
    assert.equal(await sheet.locator('.stack-sheet-big').innerText(), '$71');
    assert.equal(await sheet.locator('.stack-sheet-big + .stack-sheet-check[aria-label="Paid"]').count(), 1);
    const history = await sheet.locator('.stack-sheet-hist li').allInnerTexts();
    assert.ok(history.some(row => /Sep 12\s+\$61\s+✓/.test(row)), 'previous confirmed payment is visible');
    assert.doesNotMatch(await sheet.innerText(), /Oct 12|Invented bills/,
      'current main omits the current posted date and account even though the page checks the bill as paid');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
}

async function proveClassicControl(data) {
  const app = await H.openBudget(data, { view: 'classic' });
  const { page } = app;
  try {
    await page.getByRole('button', { name: 'Bills detail', exact: true }).click();
    await page.locator(`[data-budget-bill-open="${bill.id}"]`).click();
    const sheet = page.locator('[data-budget-detail-sheet][open]');
    const evidence = sheet.locator('.bill-detail-payments li');
    assert.equal(await evidence.count(), 1);
    assert.deepEqual(await evidence.locator('dd').allInnerTexts(),
      [occurrence, '$71.00 (debit)', 'Invented bills', 'Posted']);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
}

async function main() {
  try {
    const data = observation();
    await proveOmission(data);
    await proveClassicControl(data);
  } finally { await H.closeBrowser(); }
  console.log('Confirmed the current payment omission in Stack and its linked payment in Classic.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
