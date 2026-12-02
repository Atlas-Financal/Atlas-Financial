'use strict';

// #1853: click through both Budget views and their Credit receipts on the same invented packet.
const assert = require('node:assert/strict');
const { openBudget, closeBrowser, baseWorld, lm, dataOf } = require('./acceptance/harness');
const fixture = require('./fixtures/figures-inputs/stack-card-summary.json');

async function check(view, data) {
  const { page, errors, close } = await openBudget(data, { view });
  try {
    let rows, receipt;
    if (view === 'classic') {
      await page.locator('[data-blend-cat="groceries"]:visible').click();
      const sheet = page.locator('dialog[open]');
      const transactions = sheet.locator('.household-budget-tx');
      if (!(await transactions.first().isVisible())) await sheet.locator('.household-budget-spent-summary').click();
      rows = await transactions.allInnerTexts();
      await sheet.locator('[data-budget-detail-close]').click();
      await page.locator('[data-budget-card-toggle="travelvisa"]:visible').click();
      receipt = await page.locator('dialog[open] [data-card-movement-transaction="payment-a"]').innerText();
      assert.equal(receipt, 'Aug 18\nPayment - thank you\nPosted payment · household purpose unconfirmed\nPayment match or purchase purpose unconfirmed.\n−$100.00');
    } else {
      await page.locator('[data-stack-card="budget"] > summary').click();
      await page.locator('[data-stack-sheet="budget:groceries"]:visible').click();
      rows = await page.locator('.stack-sheet-tx li:visible').allInnerTexts();
      await page.locator('[data-stack-sheet-close]').click();
      await page.locator('[data-stack-credit-toggle]').click();
      await page.locator('[data-stack-sheet="card:travelvisa"]:visible').click();
      receipt = await page.locator('.stack-sheet .is-pay:visible').filter({ hasText: '+$100' }).innerText();
      assert.equal(receipt, 'Aug 18\nPayment - thank you\nCard-side receipt · Excluded from Paid back\n+$100');
    }
    assert.deepEqual(errors, []);
    return rows.filter(row => row.endsWith('$212.40') || row.endsWith('$96.15')).sort();
  } finally {
    await close();
  }
}

async function checkShoppingDetail() {
  const { shoppingData } = require('./ledger-simulator/shopping-row-ledger-category');
  const { page, errors, close } = await openBudget(shoppingData(), { view: 'stack' });
  try {
    await page.locator('[data-stack-card="budget"] > summary').click();
    await page.locator('[data-stack-sheet="budget:shopping"]:visible').click();
    const sheet = page.locator('.stack-sheet');
    assert.deepEqual(await sheet.locator('dl + ul li:visible').allInnerTexts(), ['Oct 12\nInvented shop one\n$31']);
    const headings = sheet.getByRole('heading', { name: /^Also counted in / });
    const linked = headings.locator('xpath=following-sibling::*[1]').locator('li:visible');
    assert.equal(await headings.count(), 2);
    assert.deepEqual((await linked.allInnerTexts()).sort(), ['Oct 12\nInvented shop two\n$29', 'Oct 13\nInvented shop three\n$11']);
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
}

async function checkRefundDetail() {
  const world = baseWorld();
  const row = (date, amount, fields) => lm({ date, amount, category: 'Restaurants', ...fields });
  world.transactions = [
    lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    row('2026-10-10', 60, { payee: 'Paper Kite Diner', notes: 'item: Blue ribbon' }),
    row('2026-10-11', -25, { raw: { is_group_parent: true, payee: '', original_name: 'BANK REFUND' } }),
    row('2026-10-12', -5, { raw: { is_group_parent: true, payee: '', original_name: '' } }),
    row('2026-10-13', -8, { payee: 'Standalone refund' }),
  ];
  const { data, error } = dataOf(world);
  assert.equal(error, null);
  const { page, errors, close } = await openBudget(data, { view: 'stack' });
  try {
    await page.locator('[data-stack-card="budget"] > summary').click();
    await page.locator('[data-stack-sheet="budget:restaurants"]:visible').click();
    const sheet = page.locator('.stack-sheet');
    assert.equal(await sheet.locator('.stack-sheet-big > span').innerText(), '$30');
    const rows = sheet.locator('.stack-sheet-tx li:visible');
    assert.deepEqual(await rows.evaluateAll(items => items.map(item =>
      Array.from(item.children, cell => cell.textContent))), [
      ['Oct 12', '', '−$5'], ['Oct 11', '', '−$25'], ['Oct 10', 'Paper Kite Diner', '$60'],
    ]);
    assert.deepEqual(errors, []);
  } finally {
    await close();
  }
}

async function main() {
  assert.equal(fixture.invented, true);
  const data = structuredClone(fixture.data);
  const rows = data.liveOverlay.currentPeriodActuals.transactions;
  Object.assign(rows.find(t => t.id === 'tx-3'), {
    displayedPayee: '  Paper Kite Market  ', originalMerchant: 'PAPERKITE POS', displayedNote: 'Blue ribbon',
  });
  const noPayee = rows.find(t => t.id === 'tx-6');
  delete noPayee.displayedPayee;
  Object.assign(noPayee, { originalMerchant: '  CLOUD BASKET POS  ', displayedNote: 'Green ribbon' });
  const expected = ['Aug 16\nPaper Kite Market\n$212.40', 'Aug 19\nCLOUD BASKET POS\n$96.15'];
  const classic = await check('classic', data);
  const stack = await check('stack', data);
  assert.deepEqual({ classic, stack }, { classic: expected, stack: expected });
  await checkShoppingDetail();
  await checkRefundDetail();
  console.log('PASS Budget names, dates, amounts and Credit receipts in Classic and Stack');
}

main().finally(closeBrowser).catch(error => { console.error(error); process.exitCode = 1; });
