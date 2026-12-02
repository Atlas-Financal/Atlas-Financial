'use strict';

const assert = require('node:assert/strict');
const { loadStackPage } = require('../lib/budget-page-harness');
const H = require('../acceptance/harness');
const opening = require('../fixtures/card-coverage-opening');
const { date } = require('./household');
const { observation } = require('./replay');

// #1873. The invented ledger has one named card payment and its issuer receipt.
async function read(day, payment) {
  const w = H.baseWorld(date(day));
  w.accounts.push({ id: 'travelvisa', providerId: 9004, role: 'revolving-credit',
    collection: 'debts', label: 'Invented card', value: 400 - payment });
  w.accounts.find(account => account.id === 'chequing-a').value -= payment;
  w.debts = [{ id: 'travelvisa', label: 'Invented card', structure: 'Revolving',
    balance: 400, pending: 0, secured: false, rate: 0, limit: 1000, statementCloseDay: 9 }];
  w.obligations = [{ id: 'travel-minimum', label: 'Invented minimum', debtId: 'travelvisa',
    effect: 'payment', frequency: 'once', date: date(4), amount: 25,
    payingAccount: 'chequing-a', confidence: 'confirmed' }];
  w.planPatch = plan => { plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', ...opening(date(0)) }; };
  for (let payday = 0; payday <= day; payday += 14) {
    w.transactions.push(H.lm({ date: date(payday), amount: -1400, account: 'chequing-a', payee: 'Invented employer', category: 'Payroll' }));
  }
  w.transactions.push(
    H.lm({ date: date(4), amount: payment, account: 'chequing-a', category: 'Transfer',
      payee: 'AB123 TFR-TO C/C', notes: 'card payment: Travel Visa' }),
    H.lm({ date: date(4), amount: -payment, account: 'travelvisa', providerAccountId: 9004,
      category: 'Transfer', payee: 'PAYMENT - THANK YOU' })
  );
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.manual_accounts = [];
  for (const account of payload.plaid_accounts) account.last_fetch = w.asOf + 'T12:00:00Z';
  const input = { asOf: w.asOf, data: H.canonicalOf(w, H.planOf(w)), payload,
    identity: H.identityOf(w), accountMap: H.accountMapOf(w) };
  const result = await observation(73, day, [], undefined, input);
  assert.ok(result.qualified);
  return result.data;
}

async function render(data, start) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectPeriod(start), start);
  const html = page.sandbox.StackWaterfall.html(page.context(), { creditOpen: true });
  const text = html => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  const head = html.match(/<li class="wf-line wf-credit[\s\S]*?<\/button>/)[0];
  const row = html.match(/data-debt-id="travelvisa"[\s\S]*?<\/li>/)[0];
  return { head: text(head), row: text(row) };
}

async function proveCreditDropdownPaymentDetails() {
  // The closed period deducted its scheduled minimum. The journal paid part of that minimum.
  const complete = await render(await read(14, 20), date(0));
  assert.match(complete.head, /Credit \$20 \/ \$25/);
  assert.match(complete.row, /\$20 \/ \$25/);
  assert.match(complete.row, /Minimum \$25/);
  assert.match(complete.row, /Left \$5/);
  assert.doesNotMatch(complete.row, /≥/);

  // Isolate the issuer-side evidence. The ledger-named Bills debit remains known.
  const incomplete = await read(13, 25);
  incomplete.liveOverlay.currentPeriodActuals.syncEvidence.find(row => row.id === 'travelvisa').syncEvidence = 'failed';
  const uncertain = await render(incomplete, date(0));
  assert.match(uncertain.row, /\$25 \/ \$25/);
  assert.match(uncertain.row, /Minimum \$25/);
  assert.match(uncertain.row, /Left \$0/);
  assert.doesNotMatch(uncertain.row, /≥/);
}

module.exports = { proveCreditDropdownPaymentDetails };
