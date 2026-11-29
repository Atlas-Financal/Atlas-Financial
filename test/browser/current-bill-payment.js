'use strict';

// #1762 item 1. Run: node test/browser/current-bill-payment.js
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const { billId, dueOn, postedOn, billPaymentObservation } = require('../ledger-simulator/current-bill-payment');

async function proveStackPayment(data) {
  const app = await H.openBudget(data, { view: 'stack' });
  const { page } = app;
  try {
    await page.locator('[data-stack-card="bills"] > summary').click();
    await page.locator(`[data-stack-sheet="bill:${billId}@${dueOn}"]`).click();
    const sheet = page.locator('.stack-sheet[role="dialog"]');
    assert.equal(await sheet.locator('.stack-sheet-big').innerText(), '$71');
    assert.equal(await sheet.locator('.stack-sheet-big + .stack-sheet-check[aria-label="Paid"]').count(), 1);
    const history = (await sheet.locator('.stack-sheet-hist li').allInnerTexts())
      .map(row => row.replace(/\s+/g, ' ').trim());
    assert.deepEqual(history.slice(0, 2), ['Oct 13 $71 ✓', 'Sep 12 $61 ✓']);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
}

async function proveClassicControl(data) {
  const app = await H.openBudget(data, { view: 'classic' });
  const { page } = app;
  try {
    await page.getByRole('button', { name: 'Bills detail', exact: true }).click();
    await page.locator(`[data-budget-bill-open="${billId}"]`).click();
    const sheet = page.locator('[data-budget-detail-sheet][open]');
    const evidence = sheet.locator('.bill-detail-payments li');
    assert.equal(await evidence.count(), 1);
    assert.deepEqual(await evidence.locator('dd').allInnerTexts(),
      [postedOn, '$71.00 (debit)', 'Invented bills', 'Posted']);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
}

async function main() {
  try {
    const { data } = billPaymentObservation();
    await proveStackPayment(data);
    await proveClassicControl(data);
  } finally { await H.closeBrowser(); }
  console.log('Verified the tied current payment in Stack and Classic on the served page.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
