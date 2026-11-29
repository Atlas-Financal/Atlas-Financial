'use strict';

// #1762 (mortgage follow-up to #1784): the Stack bill sheet lists the current period's linked payment, but the
// mortgage's sheet, opened from the waterfall's Mortgage line, did not. Both sheets are the same renderer; the
// linked-payment row was gated on the "Bill" kicker, so the "Mortgage" kicker never read the existing BillDetail
// evidence. Invented household through the acceptance harness observer and the served Stack scripts: a monthly
// mortgage payment on the first day of the pay period, tied to its debit by an identity rule.
const assert = require('node:assert/strict');
const path = require('node:path');
const { capturePages } = require('../../scripts/figures-page-capture');
const H = require('../acceptance/harness');
const { walk } = require('../lib/served-visibility');

const ROOT = path.join(__dirname, '..', '..');
const id = 'invented-mortgage-payment';
const period = '2026-10-09';
const dueOn = '2026-10-09';
const lender = 'Invented lender';

function mortgageObservation(state = 'posted') {
  H.resetCaptures();
  const w = H.baseWorld('2026-10-14');
  w.debts = [{ id: 'mortgage', label: 'Invented mortgage', structure: 'Amortizing', secured: true,
    balance: 200000, pending: 0, rate: 0.05, limit: null, interestTreatment: 'paid-in-payment' }];
  w.obligations = [{ id, label: 'Invented mortgage', debtId: 'mortgage', effect: 'payment', frequency: 'monthly',
    day: 9, amount: 900, confidence: 'confirmed', payingAccount: 'chequing-a' }];
  w.identityRules.push({ eventId: id, payeePattern: lender, atlasAccountId: 'chequing-a', direction: 'debit' });
  const debit = (date, extra) => H.lm({ date, amount: 900, category: 'Uncategorised', account: 'chequing-a',
    payee: lender, ...extra });
  w.transactions = [
    H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    debit('2026-09-09'),
    debit(dueOn, state === 'pending' ? { pending: true }
      : state === 'unlinked' ? { payee: 'Invented independent merchant' } : {}),
  ];
  w.amountHistory = { transactions: w.transactions };
  const observation = H.dataOf(w);
  assert.ifError(observation.error);
  assert.equal(observation.data.liveOverlay.applied, true);
  return observation;
}

function mortgageSheets(data) {
  const page = capturePages(data, [], ROOT, { recordHtml: true });
  assert.deepEqual(page.runs[0].loadErrors, []);
  return (start, due) => {
    const state = page.stack.states.find(row => row.id === 'stack:' + start);
    assert.equal(state?.blocks.sheet, 'ok');
    const sheet = state.html.sheets[`mortgage:${id}@${due}`];
    assert.ok(sheet, 'the waterfall\'s Mortgage line has a sheet for the selected occurrence');
    return sheet;
  };
}

const historyText = sheet => Array.from(sheet.matchAll(/<li>([\s\S]*?)<\/li>/g), row => walk(row[1]).text);

function proveCurrentMortgagePayment() {
  const { data, packet } = mortgageObservation();
  const link = packet.representedActuals.find(row => row.id === id && row.date === dueOn);
  assert.ok(link?.transactionId, 'the incumbent observer ties the debit to the mortgage occurrence');
  const debit = packet.transactions.find(row => row.id === link.transactionId);
  assert.deepEqual([debit.date, debit.amount, debit.pending], [dueOn, 900, false]);

  const sheetFor = mortgageSheets(data);
  const current = sheetFor(period, dueOn);
  assert.match(walk(current).text, /^Mortgage · /, 'the sheet is the Mortgage sheet');
  assert.match(current, /stack-sheet-big[^>]*>\$900<\/div><span class="stack-sheet-check"/,
    'the current amount and paid check stay in the existing headline');
  assert.deepEqual(historyText(current).slice(0, 2), ['Oct 9 | $900 | ✓', 'Sep 9 | $900 | ✓'],
    'the tied payment at the start of the period appears ahead of the earlier payment');
  assert.equal(historyText(current).filter(row => row.startsWith('Oct 9 | ')).length, 1, 'listed once');
  assert.doesNotMatch(current, new RegExp(lender + '|tx-\\d+'), 'the sheet prints only the existing date and amount');

  const prior = sheetFor('2026-08-28', '2026-09-09');
  assert.match(prior, /stack-sheet-big[^>]*>\$900<\/div>/, 'the historical headline keeps its own amount');
  assert.ok(historyText(prior).every(row => !/^Oct 9|^Sep 9/.test(row)), 'the historical list keeps its original cutoff');

  for (const state of ['pending', 'unlinked']) {
    const control = mortgageSheets(mortgageObservation(state).data)(period, dueOn);
    assert.ok(historyText(control).includes('Sep 9 | $900 | ✓'), state + ': the prior payment remains visible');
    assert.ok(historyText(control).every(row => !/^Oct 9 \|/.test(row)), state + ': no current posted payment');
  }
}

module.exports = { proveCurrentMortgagePayment };

if (require.main === module) {
  proveCurrentMortgagePayment();
  console.log('Stack mortgage sheet shows the tied current payment and preserves the existing details.');
}
