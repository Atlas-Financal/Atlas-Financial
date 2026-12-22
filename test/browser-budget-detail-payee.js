'use strict';

// #1853: click through the Budget page and its Credit receipts on an invented packet.
const assert = require('node:assert/strict');
const { openBudget, closeBrowser, baseWorld, lm, dataOf } = require('./acceptance/harness');
const fixture = require('./fixtures/figures-inputs/stack-card-summary.json');

async function check(data) {
  const { page, errors, close } = await openBudget(data, { view: 'stack' });
  try {
    let rows, receipt;
    await page.locator('[data-stack-card="budget"] > summary').click();
    await page.locator('[data-stack-sheet="budget:groceries"]:visible').click();
    rows = await page.locator('.stack-sheet-tx li:visible').allInnerTexts();
    await page.locator('[data-stack-sheet-close]').click();
    await page.locator('[data-stack-credit-toggle]').click();
    await page.locator('[data-stack-sheet="card:travelvisa"]:visible').click();
    // The payment is listed once, from the account that paid it. The card's own copy has no place on the sheet
    // (owner, Dale, 2026-12-10). $172.40 + $63.75 + $6.25 + $28.60 = $271 spent; $271 - $100 = $171 still owing.
    receipt = await page.locator('.stack-sheet li:visible').filter({ hasText: '$100' }).allInnerTexts();
    assert.deepEqual(receipt, ['Aug 18\nPayment sent\n+$100']);
    // One list, newest day first; on one day the purchase before the payment.
    assert.deepEqual((await page.locator('.stack-sheet-tx li:visible').allInnerTexts()).map(row => row.split('\n').filter((_, i, a) => i === 0 || i === a.length - 1).join(' ')),
      ['Aug 20 $28.60', 'Aug 19 $6.25', 'Aug 18 $63.75', 'Aug 18 +$100', 'Aug 16 $172.40']);
    assert.equal(await page.locator('.stack-sheet').getByText('Card-side').count(), 0, 'no card-side copy of the payment');
    assert.deepEqual(await page.locator('.stack-sheet dl > *').allInnerTexts(),
      ['Spent\n$271', 'Paid back\n$100', 'Still owing\n$171']);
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
    // Shopping has no budget of its own, so its purchases are read in Other spending, one row, never both.
    // Only the $31 nobody claimed is counted there; the $29 and $11 are counted for the people they name.
    assert.equal(await page.locator('[data-stack-sheet="budget:shopping"]').count(), 0);
    assert.equal(await page.locator('[data-stack-sheet="budget:other-spending"]:visible').innerText(), 'Other spending\n$31');
    await page.locator('[data-stack-sheet="budget:other-spending"]:visible').click();
    const sheet = page.locator('.stack-sheet');
    assert.deepEqual(await sheet.locator('.stack-sheet-tx').first().locator('li:visible').allInnerTexts(), ['Oct 12\nInvented shop one\n$31']);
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
    row('2026-10-12', 30, { raw: { id: 880310, is_group_parent: true } }),
    row('2026-10-10', 60, { payee: 'Paper Kite Diner', notes: 'item: Blue ribbon', raw: { parent_id: 880310 } }),
    row('2026-10-11', -25, { raw: { parent_id: 880310, payee: '', original_name: 'BANK REFUND' } }),
    row('2026-10-12', -5, { raw: { parent_id: 880310, payee: '', original_name: '' } }),
    row('2026-10-13', -8, { payee: 'Standalone refund' }),
  ];
  const { data, error } = dataOf(world);
  assert.equal(error, null);
  const { page, errors, close } = await openBudget(data, { view: 'stack' });
  try {
    await page.locator('[data-stack-card="budget"] > summary').click();
    await page.locator('[data-stack-sheet="budget:restaurants"]:visible').click();
    const sheet = page.locator('.stack-sheet');
    // 60 - 25 - 5 = 30 for the group; a posted refund in the same category also counts against it (owner rule R23): 30 - 8 = 22.
    assert.equal(await sheet.locator('.stack-sheet-big > span').innerText(), '$22');
    const rows = sheet.locator('.stack-sheet-tx li:visible');
    assert.deepEqual(await rows.evaluateAll(items => items.map(item =>
      Array.from(item.children, cell => cell.textContent))), [
      // The reading publishes no payee for a credit, so the row prints none.
      ['Oct 13', '', '−$8'], ['Oct 12', '', '−$5'], ['Oct 11', '', '−$25'], ['Oct 10', 'Paper Kite Diner', '$60'],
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
  // The Bills-account debit of the invented $100 payment names its card, as the ledger note does.
  Object.assign(rows.find(t => t.id === 'cash-leg-a'), { cardPaymentIdentity: true, cardPaymentNoteDestination: 'travelvisa',
    cardPaymentNoteByAmount: false, savingsPostingEvidence: 'posted' });
  const expected = ['Aug 16\nPaper Kite Market\n$212.40', 'Aug 19\nCLOUD BASKET POS\n$96.15'];
  assert.deepEqual(await check(data), expected);
  await checkShoppingDetail();
  await checkRefundDetail();
  console.log('PASS Budget names, dates, amounts and Credit receipts');
}

main().finally(closeBrowser).catch(error => { console.error(error); process.exitCode = 1; });
