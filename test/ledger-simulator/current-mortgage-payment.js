'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { capturePages } = require('../../scripts/figures-page-capture');
const BillDetail = require('../../public/bill-detail');
const Forecast = require('../../public/forecast');
const H = require('../acceptance/harness');
const { walk } = require('../lib/served-visibility');

const root = path.join(__dirname, '..', '..');
const dueOn = '2026-10-09';
const postedOn = '2026-10-10';
const sheetKey = `mortgage:mortgage@${dueOn}`;

function mortgageObservation(state = 'posted') {
  H.resetCaptures();
  const w = H.baseWorld('2026-10-14');
  const payee = 'Invented property lender';
  const amount = 817;
  w.debts = [{ id: 'mortgage', label: 'Invented mortgage', structure: 'Amortizing',
    secured: true, balance: 218000, pending: 0, limit: null, rate: 4.35 }];
  w.obligations = [{ id: 'mortgage', debtId: 'mortgage', effect: 'payment', label: 'Invented mortgage',
    frequency: 'monthly', day: 9, amount, confidence: 'confirmed', payingAccount: 'chequing-a' }];
  w.identityRules.push({ eventId: 'mortgage', payeePattern: payee, atlasAccountId: 'chequing-a',
    direction: 'debit', postingDateRule: 'due-or-up-to-two-days-after' });
  const debit = (date, value, fields) => H.lm({ date, amount: value, account: 'chequing-a',
    payee, category: 'Utilities', ...fields });
  w.transactions = [
    H.lm({ date: dueOn, amount: -1400, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' }),
    debit('2026-09-09', 799, { notes: 'bill verified' }),
    debit(state === 'pending' ? dueOn : postedOn, amount,
      state === 'unlinked' ? { payee: 'Invented independent merchant' } : { pending: state === 'pending' }),
  ];
  const observation = H.dataOf(w);
  assert.ifError(observation.error);
  assert.equal(observation.data.liveOverlay.applied, true);
  return observation;
}

function stackMortgage(data) {
  const page = capturePages(data, [], root, { recordHtml: true });
  assert.deepEqual(page.runs[0].loadErrors, []);
  const active = page.stack?.states.find(row => row.id === 'stack:' + dueOn);
  assert.equal(active?.blocks.sheet, 'ok');
  assert.ok(active.html.blocks.waterfall.includes(`data-stack-sheet="${sheetKey}"`));
  const sheet = active.html.sheets[sheetKey];
  assert.ok(sheet, 'the waterfall opens the selected mortgage sheet');
  return { markup: sheet, history: Array.from(sheet.matchAll(/<li>([\s\S]*?)<\/li>/g), m => walk(m[1]).text) };
}

function proveCurrentMortgagePayment() {
  const { data, packet } = mortgageObservation();
  const link = packet.representedActuals.find(row => row.id === 'mortgage' && row.date === dueOn);
  assert.ok(link?.transactionId, 'the observer linked the current mortgage debit');
  assert.deepEqual([link.postedOn, link.actual], [postedOn, 817]);
  const advice = Forecast.recommend(data.plan, data.meta.asOf, Forecast.budgetRecommendInputs(data, { periods: [] }));
  const active = advice.payPeriodViews.find(row => row.role === 'active');
  const bill = active.bills.find(row => row.id === 'mortgage' && row.date === dueOn);
  assert.deepEqual([bill.stackBillPart, bill.paidState, bill.displayAmountBasis], ['mortgage', 'paid', 'posted-actual']);
  assert.equal(active.stackSummary.bills.mortgage, 817);
  assert.deepEqual(BillDetail.evidence(bill, data).payments,
    [{ date: postedOn, amount: 817, account: 'chequing-a', pending: false }]);

  const current = stackMortgage(data);
  assert.match(current.markup, /stack-sheet-big[^>]*>\$817<\/div><span class="stack-sheet-check"/);
  assert.deepEqual(current.history, ['Oct 10 | $817 | ✓', 'Sep 9 | $799 | ✓', 'Aug 9 | $817'],
    'the tied posting is shown once at its actual date ahead of the existing history');
  assert.doesNotMatch(current.markup, /Invented property lender|tx-\d+/);

  for (const state of ['pending', 'unlinked']) {
    const control = stackMortgage(mortgageObservation(state).data);
    assert.deepEqual(control.history, ['Sep 9 | $799 | ✓', 'Aug 9 | $817'], state + ': only prior entries are listed');
    const headline = control.markup.split('<ul class="stack-sheet-hist">')[0];
    assert.doesNotMatch(headline, /class="stack-sheet-check"/, state + ': no confirmed-paid headline');
  }
}

module.exports = { mortgageObservation, proveCurrentMortgagePayment, sheetKey };

if (require.main === module) {
  proveCurrentMortgagePayment();
  console.log('The Stack mortgage sheet shows its linked posting with the existing history.');
}
