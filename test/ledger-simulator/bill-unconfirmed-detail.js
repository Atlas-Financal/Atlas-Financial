'use strict';
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const { loadStackPage } = require('../lib/budget-page-harness');

const bill = { id: 'kiln-demo', label: 'Invented kiln service', payee: 'Invented kiln',
  amount: 90, frequency: 'monthly', day: 12, confidence: 'confirmed',
  rule: { lunchMoneyRecurringIds: ['8811'], lunchMoneyItemNames: ['Invented kiln service'] } };
const pay = (amount, extra = {}) => H.lm({ date: '2026-10-12', amount, category: 'Utilities',
  account: 'chequing-a', payee: bill.payee, ...extra });
const recurring = { raw: { recurring_id: 8811 } };

async function read(transactions, { exact = false } = {}) {
  const w = H.baseWorld();
  const target = JSON.parse(JSON.stringify(bill));
  if (exact) target.rule.settlesWhen = 'exact-scheduled-amount';
  w.bills = [target];
  w.transactions = [pay(90, { date: '2026-09-12', ...recurring }), ...transactions];
  const { data, error } = H.dataOf(w);
  if (error) throw error;
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const ctx = page.context();
  const view = ctx.recommendation.payPeriodViews.find(v => v.role === 'active');
  const rows = view.bills.filter(b => b.id === bill.id);
  assert.equal(rows.length, 1);
  const row = rows[0];
  const html = page.sandbox.StackSheet.html(ctx, 'bill:' + bill.id + '@' + row.date);
  return { row, html, view, packet: data.liveOverlay.currentPeriodActuals,
    other: view.householdBudget.find(x => x.id === 'other-spending') };
}

async function proveUnconfirmedBillDetail() {
  // This world publishes no Balance After Deductions (no pay period income), so each figure is checked on the Bills totals
  // and on the Bills account period balance. The bank reading of 2,000 already includes the payment:
  // 2,000 - bills still owed - (400 - Other spending) = 1,510 with nothing paid.
  const baseline = await read([]);
  const figures = x => [x.view.stackSummary.bills.paid, x.view.stackSummary.bills.other, x.view.billsAccountPeriodBalance.amount];
  assert.deepEqual(figures(baseline), [0, 90, 1510]);
  // A payee-named 41.27 is not tied to the 90 bill: it pays nothing and is ordinary spending inside the one Budget pot.
  const untied = await read([pay(41.27)]);
  assert.equal(untied.row.stackBillAmount, 90);
  assert.equal(untied.row.paymentState, undefined);
  assert.equal(untied.other?.spent, 41.27);
  assert.deepEqual(figures(untied), [0, 90, 1551.27]);
  assert.match(untied.html, /stack-sheet-big[^>]*>\$90</);
  assert.doesNotMatch(untied.html, /Unassigned payment/);
  assert.equal(untied.row.unconfirmedPaymentDetail, undefined);
  // With the recurring link it is paid in full at the posted amount (OD-050): 90 - 41.27 = 48.73 comes back.
  const partial = await read([pay(41.27, recurring)]);
  assert.equal(partial.row.stackBillAmount, 41.27);
  assert.deepEqual(figures(partial), [41.27, 41.27, 1600]);
  assert.equal(partial.other?.spent, baseline.other?.spent);
  assert.match(partial.html, /stack-sheet-big[^>]*>\$41</);
  assert.match(partial.html.split('<ul')[0], /aria-label="Paid"/);
  assert.doesNotMatch(partial.html, /Unassigned payment/);
  assert.equal(partial.row.unconfirmedPaymentDetail, undefined);
  assert.equal(partial.row.paymentState, undefined);
  const excess = await read([pay(102.34)]);
  assert.equal(excess.row.excess, 12.34);
  assert.match(excess.html, /stack-sheet-big[^>]*>\$102</);
  assert.doesNotMatch(excess.html, /Unassigned payment/);
  assert.equal(excess.row.unconfirmedPaymentDetail, undefined);
  // Over plan is paid at the actual, so the sheet carries the Paid mark and Bills counts the excess 12.34.
  assert.match(excess.html.split('<ul')[0], /aria-label="Paid"/);
  assert.deepEqual(figures(excess), [102.34, 102.34, 1600]);

  const mismatch = await read([pay(41.27, recurring)], { exact: true });
  const tx = mismatch.packet.transactions.find(tx => tx.date === '2026-10-12' && tx.amount === 41.27);
  assert.equal(tx.linkedBillMisfit?.check, 'amount', 'the observer rejected only the amount');
  assert.equal(tx.representedBill, false, 'the rejected debit was not consumed by the bill');
  assert.match(mismatch.html, /stack-sheet-big[^>]*>\$90</, 'keep the scheduled amount as the headline');
  assert.equal(mismatch.row.stackBillAmount, 90);
  assert.equal(mismatch.other.spent, 41.27, 'keeps counting the rejected debit where it already counted');
  assert.deepEqual(figures(mismatch), [0, 90, 1551.27]);
  assert.doesNotMatch(mismatch.html.split('<ul')[0], /aria-label="Paid"/);
  assert.match(mismatch.html, /Unassigned payment<\/dt><dd[^>]*>\$41\.27 · Oct 12/,
    'the amount-refused posting appears as unassigned in the actual bill sheet');
  assert.doesNotMatch((await read([pay(41.27, recurring), pay(42.26, recurring)], { exact: true })).html,
    /Unassigned payment/, 'two candidates do not pick a payment');
  const equal = await read([pay(90)]);
  assert.match(equal.html, /aria-label="Paid"/);
  assert.doesNotMatch(equal.html, /Unassigned payment/);
  assert.deepEqual(figures(equal), [90, 90, 1600]);
  // "bill verified" is only a tag beside a link; alone it ties nothing.
  const tagOnly = await read([pay(41.27, { notes: 'bill verified' })]);
  assert.equal(tagOnly.row.stackBillPaid, false);
  const verified = await read([pay(41.27, { notes: 'bill verified', ...recurring })]);
  assert.equal(verified.row.stackBillPaid, true);
  assert.doesNotMatch(verified.html, /Unassigned payment/);
  const twin = await read([pay(90, { id: 8801, pending: true, ...recurring }),
    pay(90, { id: 8802, raw: { recurring_id: 8811, pending_id: 8801 } })]);
  assert.equal(twin.row.stackBillPaid, true);
  assert.deepEqual(figures(twin), [90, 90, 1600]);
  assert.doesNotMatch(twin.html, /Unassigned payment/);
  const first = await read([pay(19.46, { payee: 'Invented first-time service' })]);
  assert.doesNotMatch(first.html, /Unassigned payment/);
  assert.equal(first.other.spent, 19.46, 'unrelated first-time charge stays in Other');
  const pending = await read([pay(41.27, { pending: true, ...recurring })]);
  assert.doesNotMatch(pending.html, /Unassigned payment/);
  const acrossCutoff = await read([pay(41.27, { ...recurring, date: '2026-10-08' })], { exact: true });
  assert.doesNotMatch(acrossCutoff.html, /Unassigned payment/);
  // Last, so the checks above always run: the linked pending 41.27 counts as paid (OD-089).
  assert.equal(pending.row.stackBillPaid, true);
}
module.exports = { proveUnconfirmedBillDetail };
if (require.main === module) proveUnconfirmedBillDetail().then(() => console.log('Unconfirmed Bills detail: pass'),
  error => { console.error(error); process.exitCode = 1; });
