'use strict';

const assert = require('node:assert/strict');
const Assistant = require('../../scripts/assistant-packet');
const H = require('../acceptance/harness');
const { loadStackPage } = require('../lib/budget-page-harness');

function powerBill(pending, amount = 84, sorted = true) {
  const world = H.baseWorld();
  world.bills = [{ id: 'power', label: 'Invented power', amount: 90, frequency: 'monthly', day: 12,
    confidence: 'confirmed', payee: 'Invented power', payingAccount: 'chequing-a',
    rule: { lunchMoneyRecurringIds: ['777'], lunchMoneyItemNames: ['Invented power'] } }];
  const pay = (date, paid, extra) => H.lm({ date, amount: paid, category: 'Utilities',
    account: 'chequing-a', payee: 'Invented power', ...extra });
  world.transactions = [pay('2026-09-12', 90), pay('2026-10-12', amount, { pending, ...(sorted ? { notes: 'bill paid: Invented power' } : { category: 'Groceries' }) })];
  const { data, error } = H.dataOf(world);
  assert.equal(error, null);
  return data;
}

async function compare(data, expected, served) {
  const action = Assistant.buildPacket({ data, periods: null, questionsMarkdown: '' }).forecast.currentPeriodAction;
  // Neither expectation is selected from Forecast's bill partition.
  assert.ok(Array.isArray(action.stackBills), 'the packet publishes a separate Stack Bills list');
  assert.deepEqual(action.stackBills.map(row => [row.id + '@' + row.date, row.label, row.amount, row.stackBillPaid,
    row.stackBillPaymentEvidence, row.paidCheck]), expected.map(([key, label, amount, paid, evidence, mark]) =>
    [key, label, amount, paid, evidence, mark === 'Paid']));

  let html;
  if (served) {
    const browser = await H.openBudget(data, { view: 'stack' });
    try {
      const card = browser.page.locator('[data-stack-card="bills"]');
      await card.locator('summary').click();
      assert.equal(await card.locator('ul').isVisible(), true);
      html = await card.innerHTML();
      assert.deepEqual(browser.errors, []);
    } finally { await browser.close(); }
  } else {
    const page = await loadStackPage({ data });
    assert.equal(page.status(), 'rendered');
    html = /data-stack-card="bills"[^>]*>([\s\S]*?)<\/details>/.exec(page.blockHtml('cards'))[1];
  }
  const rows = [...html.matchAll(/<li\b([^>]*)>([\s\S]*?)<\/li>/g)].map(([, attrs, body]) => [
    /data-stack-sheet="bill:([^"]+)"/.exec(attrs)?.[1],
    /class="sc-n">([^<]+)</.exec(body)?.[1],
    /class="sc-a[^"]*"[^>]*>([^<]+)</.exec(body)?.[1],
    /role="img" aria-label="([^"]+)"/.exec(body)?.[1] ?? null,
  ]);
  assert.deepEqual(rows, expected.map(([key, label, amount, , , mark]) => [key, label, '$' + amount.toLocaleString('en-CA'), mark]));
  const pageChecks = rows.map(([, , , mark]) => mark === 'Paid');
  const checkPacket = list => assert.deepEqual(list.map(row => row.paidCheck === true), pageChecks);
  checkPacket(action.stackBills);
  if (action.stackBills.some(row => row.stackBillPaymentEvidence === 'pending-tied')) {
    // Mutant: treating every counted payment as a visible paid check disagrees with the pending icon.
    assert.throws(() => checkPacket(action.stackBills.map(row => ({ ...row, paidCheck: row.stackBillPaid }))),
      { code: 'ERR_ASSERTION' });
  }
  return action;
}

async function proveAssistantStackBills({ served = false } = {}) {
  const { data } = require('../fixtures/figures-inputs/stack-card-summary.json');
  const action = await compare(data, [
    ['invented-2@2026-08-15', 'invented-3', 1400, false, 'pending', null],
    ['hydro@2026-08-18', 'Hydro', 120, false, 'none', null],
    ['internet@2026-08-24', 'Internet', 85, false, 'none', null],
  ], served);
  assert.equal(action.bills.find(row => row.id === 'invented-2').settlement, 'represented');
  assert.ok(action.bills.some(row => row.id === 'card-minimum' && row.date === '2026-08-22'));
  await compare(powerBill(false), [['power@2026-10-12', 'Invented power', 84, true, 'posted-verified', 'Paid']], served);
  // A short sorted pending payment leaves the remainder. The row keeps the plan and draws neither Paid nor Payment pending.
  await compare(powerBill(true), [['power@2026-10-12', 'Invented power', 90, false, 'pending', null]], served);
  // A fully sorted payment counts as paid on both surfaces at first evidence.
  await compare(powerBill(true, 90), [['power@2026-10-12', 'Invented power', 90, true, 'sorted-pending', 'Paid']], served);
  // A fixed 71 with a posted 31 leaves 40. Its Stack amount still shows the
  // whole plan and its paid check is off, but no payment is pending.
  const { billId, dueOn, billPaymentObservation } = require('./current-bill-payment');
  for (const [data, amount, pending, planned, paid] of [
    [powerBill(true, 90), '$90', false, false, true],
    [powerBill(true, 90, false), '$90', true, true, false],
    [powerBill(true), '$84', false, false, false],
    [powerBill(false), '$84', false, false, true],
  ]) {
    const page = await loadStackPage({ data });
    const sheet = page.sandbox.StackSheet.html(page.context(), 'bill:power@2026-10-12').split('stack-sheet-hist')[0];
    assert.ok(sheet.includes(amount));
    assert.equal(sheet.includes('aria-label="Paid"'), paid);
    assert.equal(sheet.includes('Payment pending'), pending);
    assert.equal(sheet.includes('Planned'), planned);
    if (pending) assert.match(sheet, /Oct 12[\s\S]*Bills/i);
  }
  const partial = billPaymentObservation('partial', true).data;
  const above = await loadStackPage({ data: powerBill(true, 105) });
  const aboveSheet = above.sandbox.StackSheet.html(above.context(), 'bill:power@2026-10-12').split('stack-sheet-hist')[0];
  assert.match(aboveSheet, /\$90[\s\S]*aria-label="Paid"[\s\S]*Charge[\s\S]*\$105/);
  assert.doesNotMatch(aboveSheet, /Payment pending|posted/i);
  const partialPage = await loadStackPage({ data: partial });
  assert.match(partialPage.blockHtml('cards'), /Paid \$31 · Left \$40/);
  const current = Assistant.buildPacket({ data: partial, periods: null, questionsMarkdown: '', env: {} })
    .forecast.currentPeriodAction;
  const posted = current.bills.find(row => row.id === billId && row.date === dueOn);
  assert.deepEqual([posted.actual, posted.remaining, posted.settlement], [31, 40, 'represented']);
  const stack = current.stackBills.find(row => row.id === billId && row.date === dueOn);
  assert.deepEqual([stack.amount, stack.stackBillPaid, stack.paidCheck, stack.stackBillPaymentEvidence],
    [71, false, false, 'posted-differs']);
  assert.deepEqual(Object.keys(stack).sort(), ['amount', 'amountTrust', 'date', 'id', 'label', 'paidCheck',
    'stackBillPaid', 'stackBillPaymentEvidence'], 'no new fields');
  const missingPrice = powerBill(false);
  missingPrice.plan.bills.push({ id: 'unpriced', label: 'Invented unpriced bill', frequency: 'once',
    date: '2026-10-19', amount: null, confidence: 'unknown', payingAccount: 'chequing-a' });
  const page = await loadStackPage({ data: missingPrice });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(v => v.start === page.selectedKey());
  assert.deepEqual([view.stackSummary.bills.paid, view.stackSummary.bills.other], [null, null],
    'an unknown bill never creates a subtotal from the visible subset');
  const card = /data-stack-card="bills"[^>]*>([\s\S]*?)<\/details>/.exec(page.blockHtml('cards'))[1];
  assert.match(card, /bill:power@2026-10-12[\s\S]*?\$84[\s\S]*?aria-label="Paid"/,
    'independently proved payment survives on its own row');
  assert.match(card, /bill:unpriced@2026-10-19[\s\S]*?Invented unpriced bill[\s\S]*?—/,
    'the unpriced occurrence remains visible without a fabricated zero');
  const actionWithoutTotal = Assistant.buildPacket({ data: missingPrice, periods: null,
    questionsMarkdown: '' }).forecast.currentPeriodAction;
  assert.deepEqual(actionWithoutTotal.stackBills.map(row => [row.id, row.amount, row.paidCheck]),
    [['power', 84, true], ['unpriced', null, null]], 'the assistant uses the same two published rows');
  assert.match(page.sandbox.StackSheet.html(page.context(), 'bill:power@2026-10-12'), /\$84/);
  assert.match(page.sandbox.StackSheet.html(page.context(), 'bill:unpriced@2026-10-19'), /Oct 19/);
}

module.exports = { proveAssistantStackBills };
if (require.main === module) {
  proveAssistantStackBills({ served: process.argv.includes('--served') }).finally(() => H.closeBrowser())
    .catch(error => { console.error(error); process.exitCode = 1; });
}
