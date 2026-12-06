'use strict';
const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const { fixture } = require('../fixtures/card-posted-period-movement-data');
const { loadStackPage } = require('../lib/budget-page-harness');

const FIRST = '2026-08-18', THROUGH = '2026-08-20';
const payment = { id: 'sent', date: FIRST, atlasAccountId: 'chequing-a', accountRole: 'household-cash',
  categoryLabel: 'Credit Card Payment', kindHint: 'payment', amount: 43, currency: 'cad', pending: false };
const receipt = { id: 'received', date: THROUGH, atlasAccountId: 'travelvisa', accountRole: 'revolving-credit',
  displayedPayee: 'Invented receipt', original_name: 'PAYMENT - THANK YOU', kindHint: 'payment',
  amount: -43, currency: 'cad', pending: false };
const purchase = { id: 'purchase', date: THROUGH, atlasAccountId: 'travelvisa', accountRole: 'revolving-credit',
  categoryLabel: 'Groceries', displayedPayee: 'Invented market', amount: 41, currency: 'cad', pending: false };
const pendingPurchase = { ...purchase, id: 'pending-purchase', pending: true };
const interest = { ...purchase, id: 'interest', displayedPayee: 'Invented interest',
  categoryLabel: 'Interest', kindHint: 'interest', amount: 7 };
const secondReceipt = { ...receipt, id: 'other-receipt', atlasAccountId: 'cashback', displayedPayee: 'Invented other receipt' };
const named = { ...payment, notes: 'card payment: Travel Visa' };

function world(rows, edit) {
  const { plan, debts, overlay, packet } = fixture();
  plan.obligations.find(o => o.debtId === 'travelvisa').amount = 20;
  plan.cardPurchaseCoverage.opening.asOf = '2026-08-13';
  packet.syncEvidence.push({ id: 'chequing-a', role: 'household-cash',
    syncEvidence: 'proven', fields: { last_fetch: true } });
  packet.transactions = rows.map(raw => {
    const { notes, original_name, ...safe } = raw;
    return { ...safe, ...Forecast.classifyCurrentPeriodTransaction.derivedFlags(raw, plan),
      coverageRef: 'invented-' + safe.id, savingsPostingEvidence: safe.pending ? 'pending' : 'posted' };
  });
  overlay.overlays = overlay.overlays.map(row => ({ ...row, evidenceDate: THROUGH }));
  const data = { meta: { asOf: THROUGH }, accounts: [], revolvingExtra: [], plan, debts,
    liveOverlay: { ...overlay, operatingPlan: 'live', currentPeriodActuals: packet } };
  edit?.(data, packet);
  return data;
}

async function render(rows, edit) {
  const page = await loadStackPage({ data: world(rows, edit) });
  assert.equal(page.status(), 'rendered');
  const ctx = page.context();
  const view = ctx.recommendation.payPeriodViews.find(v => v.start === page.selectedKey());
  assert.equal(view.start, '2026-08-14');
  return { page, view,
    line: id => view.stackSummary.credit.lines.find(row => row.id === id),
    sheet: id => page.sandbox.StackSheet.html(ctx, 'card:' + id) };
}

function activity(html, section) {
  const found = html.match(new RegExp('<section[^>]*data-credit-activity="' + section + '"[^>]*>([\\s\\S]*?)</section>'));
  assert.ok(found, 'the served card sheet publishes ' + section + ' activity');
  return found[1];
}

async function proveCreditCardActivity() {
  const one = await render([payment, receipt, purchase, pendingPurchase, interest,
    { ...purchase, id: 'old', date: '2026-08-10', displayedPayee: 'Earlier period' },
    { ...purchase, id: 'future', date: '2026-08-21', displayedPayee: 'After cutoff' }]);
  const sheet = one.sheet('travelvisa');
  const charges = activity(sheet, 'charges'), payments = activity(sheet, 'payments');
  assert.equal((charges.match(/Invented market/g) || []).length, 1, 'posted twin appears once');
  assert.match(charges, /Invented interest/);
  assert.doesNotMatch(charges, /Earlier period|After cutoff|is-pending/);
  assert.equal((payments.match(/Payment sent/g) || []).length, 1, 'payer debit and issuer receipt are one payment');
  assert.match(payments, /Aug 18[\s\S]*\+\$43/);
  assert.doesNotMatch(payments, /Card-side receipt/);
  assert.match(sheet, /Card-side receipt/);
  const line = one.line('travelvisa');
  assert.deepEqual([line.paidBack.amount, line.target.amount, line.deduction.amount], [43, 48, 7]);
  // Of the 48 target, 41 was already counted in Budget. Only the 7 interest
  // remains in the Credit term, although the full 43 payment appears in the sheet.
  assert.equal(one.view.stackSummary.creditBreakdown.total, 7, 'the activity does not add a second deduction');
  assert.equal(one.view.stackSummary.surplus.amount, null, 'the activity does not bypass the existing whole hold');
  assert.doesNotMatch(one.page.blockHtml('credit'), /Charges out|Payments in|Aug 18/,
    'the card overview retains its bare ratios');

  const ambiguous = await render([payment, receipt, secondReceipt]);
  for (const id of ['travelvisa', 'cashback']) {
    assert.equal(ambiguous.line(id).paidBack.amount, 0, 'two candidate cards count toward neither');
    assert.doesNotMatch(activity(ambiguous.sheet(id), 'payments'), /Payment sent|\$43/);
  }
  assert.equal(ambiguous.view.stackSummary.credit.unconfirmedPayments.length, 1);

  const pending = await render([{ ...named, pending: true }, pendingPurchase]);
  assert.match(activity(pending.sheet('travelvisa'), 'charges'), /is-pending/);
  assert.match(activity(pending.sheet('travelvisa'), 'payments'), /is-pending[\s\S]*Payment sent/);

  const held = await render([named, purchase], (_data, packet) => {
    packet.syncEvidence.find(row => row.id === 'travelvisa').syncEvidence = 'failed';
  });
  assert.match(activity(held.sheet('travelvisa'), 'charges'), /aria-label="not available"/);
  assert.doesNotMatch(activity(held.sheet('travelvisa'), 'charges'), /Invented market/);
  assert.match(activity(held.sheet('travelvisa'), 'payments'), /Payment sent/,
    'a card-side hold does not erase a qualified independently attributed payer movement');
  const retained = await render([named], (data, packet) => {
    data.meta.asOf = '2026-08-21';
    packet.observationAsOf = packet.coverageThrough = packet.transactionWindow.endDate = data.meta.asOf;
    packet.syncEvidence.find(row => row.id === 'travelvisa').syncEvidence = 'failed';
    const { deduction, ...prior } = one.line('travelvisa');
    data.liveOverlay.lastKnownCardActivity = { start: one.view.start, end: one.view.end,
      cards: [{ ...prior, asOf: THROUGH, observedAt: THROUGH + 'T18:00:00Z' }] };
  });
  assert.match(retained.sheet('travelvisa'), /As of Aug 20/, 'the retained card list keeps its own date');
  assert.match(activity(retained.sheet('travelvisa'), 'charges'), /Invented market/);
  assert.doesNotMatch(retained.page.blockHtml('credit'), /As of/);
  const oldKey = one.page.periodKeys().find(s => s < one.view.start);
  assert.ok(oldKey && one.page.selectPeriod(oldKey) === oldKey);
  const oldCtx = one.page.context();
  const oldSheet = one.page.sandbox.StackSheet.html(oldCtx, 'card:travelvisa');
  assert.doesNotMatch(oldSheet, /Invented market|Payment sent/, 'another period does not reuse the active list');
}

module.exports = { proveCreditCardActivity };
if (require.main === module) proveCreditCardActivity().catch(error => { console.error(error); process.exitCode = 1; });
