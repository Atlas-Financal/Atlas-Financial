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
  const baseline = await read([]);
  const partial = await read([pay(41.27)]);
  assert.equal(partial.row.paymentState, 'partly-paid');
  assert.match(partial.html, /stack-sheet-big[^>]*>\$41</);
  assert.doesNotMatch(partial.html, /Unconfirmed payment/);
  assert.equal(partial.row.unconfirmedPaymentDetail, undefined);
  assert.equal(partial.row.stackBillAmount, 90);
  assert.equal(partial.view.balanceAfterDeductions, baseline.view.balanceAfterDeductions);
  assert.equal(partial.other?.spent, baseline.other?.spent);
  const excess = await read([pay(102.34)]);
  assert.equal(excess.row.excess, 12.34);
  assert.match(excess.html, /stack-sheet-big[^>]*>\$102</);
  assert.doesNotMatch(excess.html, /Unconfirmed payment/);
  assert.equal(excess.row.unconfirmedPaymentDetail, undefined);
  assert.doesNotMatch(excess.html.split('<ul')[0], /aria-label="Paid"/);

  const mismatch = await read([pay(41.27, recurring)], { exact: true });
  const tx = mismatch.packet.transactions.find(tx => tx.date === '2026-10-12' && tx.amount === 41.27);
  assert.equal(tx.linkedBillMisfit?.check, 'amount', 'the observer rejected only the amount');
  assert.equal(tx.representedBill, false, 'the rejected debit was not consumed by the bill');
  assert.match(mismatch.html, /Unconfirmed payment<\/dt><dd[^>]*>\$41\.27 · Oct 12/,
    'the amount-refused posting appears as unconfirmed in the actual bill sheet');
  assert.match(mismatch.html, /stack-sheet-big[^>]*>\$90</, 'keep the scheduled amount as the headline');
  assert.equal(mismatch.row.stackBillAmount, 90);
  assert.equal(mismatch.other.spent, 41.27, 'keeps counting the rejected debit where it already counted');
  assert.equal(mismatch.view.balanceAfterDeductions, baseline.view.balanceAfterDeductions - 41.27);
  assert.doesNotMatch(mismatch.html.split('<ul')[0], /aria-label="Paid"/);
  assert.doesNotMatch((await read([pay(41.27, recurring), pay(42.26, recurring)], { exact: true })).html,
    /Unconfirmed payment/, 'two candidates do not pick a payment');
  const equal = await read([pay(90)]);
  assert.match(equal.html, /aria-label="Paid"/);
  assert.doesNotMatch(equal.html, /Unconfirmed payment/);
  assert.equal(equal.view.balanceAfterDeductions, baseline.view.balanceAfterDeductions);
  const verified = await read([pay(41.27, { notes: 'bill verified' })]);
  assert.equal(verified.row.stackBillPaid, true);
  assert.doesNotMatch(verified.html, /Unconfirmed payment/);
  const twin = await read([pay(90, { id: 8801, pending: true, ...recurring }),
    pay(90, { id: 8802, raw: { recurring_id: 8811, pending_id: 8801 } })]);
  assert.equal(twin.row.stackBillPaid, true);
  assert.equal(twin.view.balanceAfterDeductions, baseline.view.balanceAfterDeductions);
  assert.doesNotMatch(twin.html, /Unconfirmed payment/);
  const first = await read([pay(19.46, { payee: 'Invented first-time service' })]);
  assert.doesNotMatch(first.html, /Unconfirmed payment/);
  assert.equal(first.other.spent, 19.46, 'unrelated first-time charge stays in Other');
  const pending = await read([pay(41.27, { pending: true, ...recurring })]);
  assert.doesNotMatch(pending.html, /Unconfirmed payment/);
  const acrossCutoff = await read([pay(41.27, { ...recurring, date: '2026-10-08' })], { exact: true });
  assert.doesNotMatch(acrossCutoff.html, /Unconfirmed payment/);
}
module.exports = { proveUnconfirmedBillDetail };
if (require.main === module) proveUnconfirmedBillDetail().then(() => console.log('Unconfirmed Bills detail: pass'),
  error => { console.error(error); process.exitCode = 1; });
