'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { capturePages } = require('../../scripts/figures-page-capture');
const H = require('../acceptance/harness');
const { loadStackPage } = require('../lib/budget-page-harness');
const { walk } = require('../lib/served-visibility');

const ROOT = path.join(__dirname, '..', '..');
const billId = 'invented-utility';
const dueOn = '2026-10-12';
const postedOn = '2026-10-13';

function billPaymentObservation(state = 'posted', fixed = false) {
  H.resetCaptures();
  const w = H.baseWorld('2026-10-14');
  const bill = { id: billId, label: 'Invented utility', payee: 'Invented utility company',
    amount: 71, frequency: 'monthly', day: 12, confidence: 'confirmed',
    rule: { postingDateRule: 'due-or-up-to-two-days-after' } };
  const debit = (date, amount, extra) => H.lm({ date, amount, category: 'Utilities',
    account: 'chequing-a', payee: bill.payee, ...extra });
  const pending = state === 'pending';
  // A short payment pays the bill only when the ledger ties it: 'partial' carries the note that names the bill,
  // 'partial-untied' is the same 31 named by payee only (the two earlier payments are 61).
  const short = state === 'partial' || state === 'partial-untied';
  if (state === 'partial') bill.rule.lunchMoneyItemNames = ['Invented utility'];
  w.bills = [bill];
  w.transactions = [
    H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    // The bill's first payment has no history of its own; one earlier posted payment lets payee history tie the Sept 12 payment.
    debit('2026-08-12', 61, { notes: 'bill verified' }),
    debit('2026-09-12', 61, { notes: 'bill verified' }),
    debit(pending ? dueOn : postedOn, short ? 31 : 71, state === 'unlinked' ? { payee: 'Invented independent merchant' }
      : { pending, ...(state === 'partial' ? { notes: 'bill paid: Invented utility' } : {}) }),
  ];
  w.amountHistory = { transactions: w.transactions };
  const observation = H.dataOf(w);
  assert.ifError(observation.error);
  assert.equal(observation.data.liveOverlay.applied, true);
  if (fixed) observation.data.plan.bills.find(row => row.id === billId).amountFixed = true;
  return observation;
}

function captureBillSheets(data) {
  const page = capturePages(data, [], ROOT, { recordHtml: true });
  assert.deepEqual(page.runs[0].loadErrors, []);
  assert.ok(page.stack?.states.length, 'Stack page renderers have periods to show');
  return (period, due = dueOn) => {
    const state = page.stack.states.find(row => row.id === 'stack:' + period);
    assert.equal(state?.blocks.sheet, 'ok');
    const sheet = state.html.sheets[`bill:${billId}@${due}`];
    assert.ok(sheet, 'the selected occurrence has a Stack sheet');
    return sheet;
  };
}

function historyText(sheet) {
  return Array.from(sheet.matchAll(/<li>([\s\S]*?)<\/li>/g), row => walk(row[1]).text);
}

async function proveCurrentBillPayment() {
  const { data, packet } = billPaymentObservation();
  const link = packet.representedActuals.find(row => row.id === billId && row.date === dueOn);
  assert.ok(link?.transactionId, 'the incumbent observer ties the late debit to the bill');
  assert.deepEqual([link.postedOn, link.actual], [postedOn, 71]);
  const debit = packet.transactions.find(row => row.id === link.transactionId);
  assert.deepEqual([debit.date, debit.amount, debit.atlasAccountId, debit.pending], [postedOn, 71, 'chequing-a', false]);

  const sheetFor = captureBillSheets(data);
  const current = sheetFor('2026-10-09');
  assert.match(current, /stack-sheet-big[^>]*>\$71<\/div><span class="stack-sheet-check"/,
    'the current amount and paid check stay in the existing headline');
  // The Sept 12 payment of 61 on a 71 bill is tied by payee history (Aug 12): paid at 61, ticked.
  assert.deepEqual(historyText(current).slice(0, 2), ['Oct 13 | $71 | ✓', 'Sep 12 | $61 | ✓'],
    'the tied debit appears at its actual posted date ahead of the earlier payment');
  assert.equal(historyText(current).filter(row => row.startsWith('Oct 13 | ')).length, 1);
  assert.doesNotMatch(current, /Invented utility company|tx-\d+/, 'the sheet prints the existing date and amount fields');

  const later = sheetFor('2026-11-06', '2026-11-12');
  assert.ok(historyText(later).includes('Oct 13 | $71 | ✓'),
    'the same linked posting keeps its date when viewed from the next bill occurrence');
  assert.ok(historyText(later).every(row => !row.startsWith('Oct 12 | $71')),
    'the occurrence’s scheduled date cannot replace its proved posting date');

  const prior = sheetFor('2026-09-11', '2026-09-12');
  assert.match(prior, /stack-sheet-big[^>]*>\$61<\/div>/, 'the historical headline keeps its own amount');
  assert.ok(historyText(prior).every(row => !/^Oct 13|^Sep 12/.test(row)), 'the historical list keeps its original cutoff');

  // OD-089: the pending 71, tied by history, reads as a posted one, at its own date. An unlinked debit adds no current row.
  for (const [state, expected] of [['pending', ['Oct 12 | $71 | ✓']], ['unlinked', []]]) {
    const control = captureBillSheets(billPaymentObservation(state).data)('2026-10-09');
    assert.ok(historyText(control).includes('Sep 12 | $61 | ✓'), state + ': prior payment remains visible');
    assert.deepEqual(historyText(control).filter(row => /^Oct (?:12|13) \|/.test(row)), expected, state + ': current payment rows');
  }
  for (const [state, fixed] of [['partial', true], ['partial', false], ['posted', true], ['partial-untied', true]]) {
    const page = await loadStackPage({ data: billPaymentObservation(state, fixed).data });
    assert.equal(page.status(), 'rendered');
    const context = page.context();
    const view = context.recommendation.payPeriodViews.find(v => v.start === page.selectedKey());
    const row = view.bills.find(r => r.id === billId && r.date === dueOn);
    const sheet = page.sandbox.StackSheet.html(context, 'bill:' + billId + '@' + dueOn);
    const card = page.blockHtml('cards').match(/data-stack-sheet="bill:invented-utility@2026-10-12"[\s\S]*?<\/li>/)?.[0] || '';
    // A tied 31 on the fixed 71 bill is credited, and the 40 remainder is kept.
    if (state === 'partial-untied') {
      assert.deepEqual([row.actual, row.remaining, row.stackBillPaid], [null, 71, false], 'an untied 31 pays nothing');
      assert.doesNotMatch(card + sheet, /<dt>Left<\/dt>| · Left /);
      assert.doesNotMatch(card + sheet.split('<ul class="stack-sheet-hist">')[0], /aria-label="Paid"/, 'no paid mark');
    } else if (state === 'partial' && fixed) {
      assert.deepEqual([row.actual, row.remaining, row.stackBillPaid], [31, 40, false]);
      assert.equal(view.stackSummary.bills.paid, 31, 'the posted piece counts in Bills paid, without a check');
      assert.match(card, /Paid \$31 · Left \$40/, 'both amounts are visible on the row');
      assert.match(sheet, /<dt>Paid<\/dt>[^]*?\$31[^]*?<dt>Left<\/dt>[^]*?\$40/);
      assert.match(sheet, /Oct 12/, 'the bill retains its own due date');
      assert.doesNotMatch(card + sheet.split('<ul class="stack-sheet-hist">')[0], /aria-label="Paid"/);
      const old = '2026-09-11';
      assert.ok(old && page.selectPeriod(old) === old);
      const saved = page.sandbox.StackSheet.html(page.context(), 'bill:' + billId + '@2026-09-12');
      assert.doesNotMatch(saved, /<dt>Left<\/dt>|\$40/, 'no current partial facts in a prior period');
    } else {
      assert.equal(row.remaining, 0, 'a settled variable or exact fixed bill invents no remainder');
      assert.doesNotMatch(card + sheet, /<dt>Left<\/dt>| · Left /);
    }
  }
}

module.exports = { billId, dueOn, postedOn, billPaymentObservation, proveCurrentBillPayment };

if (require.main === module) {
  proveCurrentBillPayment().then(() => {
    console.log('Stack bill sheet shows the tied current posting and preserves the existing details.');
  }).catch(error => { console.error(error); process.exitCode = 1; });
}
