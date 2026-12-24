'use strict';
const assert = require('node:assert/strict');
const { loadWithInventedIdentity } = require('../lib/invented-identity');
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

// The sheet lists charges and payments in ONE date-ordered list (owner, 2026-12-10). These helpers split that one list back
// by row kind (a payment row is the "is-sent" row, "Payment sent"), so each earlier check still reads its own kind of row.
const rowsOf = html => html.match(/<li[\s\S]*?<\/li>/g) || [];
function part(html, kind) {
  const list = activity(html, 'transactions');
  const rows = rowsOf(list);
  return kind === 'payments' ? rows.filter(row => /is-sent/.test(row)).join('')
    : rows.filter(row => !/is-sent/.test(row)).join('') + (list.match(/<p>[\s\S]*?<\/p>/g) || []).join('');
}

// Same posted payer/card legs; the existing qualified split alone says
// whether the money went to current purchases or to the previous balance.
async function proveCurrentPurchaseRepayment() {
  const fixture = loadWithInventedIdentity('card-purchase-coverage-data');
  const Live = require('../../scripts/live-plan');
  const read = async (purpose, edit) => {
    const x = fixture('backfill');
    x.payload.transactions.slice(1).forEach(tx => { tx.category_name = 'Payment, Transfer'; tx.notes = null; });
    x.payload.transactions[2].payee = x.payload.transactions[2].original_name = 'PAYMENT - THANK YOU';
    x.payload.accounts.forEach(row => { row.last_fetch = x.asOf + 'T17:00:00Z'; });
    edit?.(x);
    if (purpose) fixture.confirm(x, 'invented-purpose', 80002, 80003,
      purpose === 'purchases' ? [[80001, 80]] : [], purpose === 'purchases' ? 0 : 80,
      purpose === 'purchases' ? null : 'prior-debt');
    const page = await loadStackPage({ data: Live.fromObservation(x).data });
    assert.equal(page.status(), 'rendered');
    const view = page.context().recommendation.payPeriodViews.find(v => v.start === page.selectedKey());
    const line = view.stackSummary.credit.lines.find(row => row.id === x.cardId);
    return { line, view };
  };
  const old = await read('prior-debt'), current = await read('purchases'), ambiguous = await read(null);
  const crossed = await read('prior-debt', x => {
    const [, debit, receipt] = x.payload.transactions;
    x.payload.transactionWindow.startDate = '2026-09-16';
    x.data.plan.cardPurchaseCoverage.opening.asOf = '2026-09-16';
    debit.date = '2026-09-17';
    receipt.date = '2026-09-18';
    x.payload.transactions.push({ ...debit, id: 80004, date: x.asOf, notes: 'card payment: Travel Visa' });
    x.payload.accounts[0].balance -= 80;
  });
  assert.equal(crossed.line.paidBack.amount, 80, 'only the new paying-side debit is in this window');
  assert.equal(crossed.line.currentPurchaseRepayment?.amount, null,
    'the earlier debit’s receipt does not explain the equal unallocated current debit');
  assert.equal(old.line.paidBack.amount, current.line.paidBack.amount, 'the generic posted payment is the same in both');
  assert.equal(old.line.spent.amount, current.line.spent.amount, 'the period purchase cost is the same in both');
  assert.equal(old.line.currentPurchaseRepayment?.amount, 0, 'a payment proved to be prior debt did not repay the new charge');
  assert.equal(current.line.currentPurchaseRepayment?.amount, 80, 'the proved current purchase paid once');
  assert.equal(ambiguous.line.currentPurchaseRepayment?.amount ?? null, null, 'an unallocated payment is not a proved zero');
  assert.equal(old.line.minimumPaid.amount, current.line.minimumPaid.amount, 'the new statistic cannot pay the minimum');
  assert.equal(old.line.deduction.amount, current.line.deduction.amount, 'does not replace the independent deduction');
  assert.equal(old.view.stackSummary.surplus.amount, current.view.stackSummary.surplus.amount);

  // FOUNDATION (#2281): the Credit stack's own head totals, published once by Forecast over the listed cards (the HELOC has
  // its own ledger). currentSpent is the cards' period spending and currentRepaid the part proved repaid; both are withheld
  // whole (null, never a zero) while any listed card lacks either figure. The page does not read them yet (next PR), and
  // totals.paidBack / totals.target (the income dropdown and the old head) are unchanged.
  // In this served world four other cards have no proved purchases, so the head is withheld in every case, with the reason.
  for (const [name, read] of [['prior debt only', old], ['proved current purchase', current], ['unallocated payment', ambiguous],
    ['unallocated equal debit', crossed]]) {
    const totals = read.view.stackSummary.credit.totals;
    for (const key of ['currentSpent', 'currentRepaid']) {
      assert.equal(totals[key].amount, null, name + ': ' + key + ' is withheld while another listed card is incomplete, never a sum or a zero');
      assert.equal(totals[key].trust, 'unavailable', name + ': ' + key + ' says unavailable');
      assert.ok(totals[key].reasons.includes('current-purchase-allocation-unavailable'), name + ': ' + key + ' names why');
    }
  }
  assert.equal(old.view.stackSummary.credit.totals.paidBack.amount, current.view.stackSummary.credit.totals.paidBack.amount,
    'the income dropdown\'s paid-back total does not read the new totals');
  // The sums themselves, on invented complete lines: cards add, the HELOC is outside, the weakest trust carries, and one
  // incomplete card withholds both totals whole.
  const Cards = require('../../public/forecast-card-period');
  const figure = (amount, trust = 'calculated') => ({ amount, trust, reasons: amount == null ? ['current-purchase-allocation-unavailable'] : [] });
  const card = (id, spent, repaid, spentTrust) => ({ id, spent: figure(spent, spentTrust), currentPurchaseRepayment: figure(repaid),
    paidBack: figure(0), target: figure(0), targetCovered: { value: false, trust: 'calculated', reasons: [] }, minimum: figure(0),
    minimumPaid: figure(0), minimumCovered: { value: false, trust: 'calculated', reasons: [] }, stillToPayBack: figure(0), paid: figure(0) });
  const whole = Cards.creditHeadTotals([card('a', 100, 60), card('b', 40.25, 40.25, 'estimated'), card('heloc', 999, 999)], []);
  assert.deepEqual([whole.currentSpent.amount, whole.currentRepaid.amount], [140.25, 100.25], 'complete cards add, the HELOC is outside');
  assert.equal(whole.currentSpent.trust, 'estimated', 'the weakest trust carries');
  const part = Cards.creditHeadTotals([card('a', 100, 60), card('b', 40, null)], []);
  assert.deepEqual([part.currentSpent.amount, part.currentRepaid.amount], [null, null], 'one incomplete card withholds both totals');
  assert.ok(part.currentSpent.reasons.includes('current-purchase-allocation-unavailable'));
  assert.equal(Cards.creditHeadTotals([card('heloc', 1, 1)], []).currentSpent.amount, null, 'no listed card is no total, never a zero');
}

async function proveCreditCardActivity() {
  await proveCurrentPurchaseRepayment();
  const one = await render([payment, receipt, purchase, pendingPurchase, interest,
    { ...purchase, id: 'old', date: '2026-08-10', displayedPayee: 'Earlier period' },
    { ...purchase, id: 'future', date: '2026-08-21', displayedPayee: 'After cutoff' }]);
  const sheet = one.sheet('travelvisa');
  const charges = part(sheet, 'charges'), payments = part(sheet, 'payments');
  // Amendment 3.3, effects: a linked pair counts once, unlinked look-alikes stay separate. No link here, so two purchases of 41.
  assert.equal((charges.match(/Invented market/g) || []).length, 2, 'a posted and a pending purchase with no link are two');
  // RE-POINT (FL-C2): a card's own interest charge prints its closed label (CORE1-r4 R10b L1b, forecast-card-period.js), not the ledger payee.
  assert.match(charges, /Interest charge/);
  assert.doesNotMatch(charges, /Earlier period|After cutoff/);
  assert.equal(rowsOf(charges).filter(row => /is-pending/.test(row)).length, 1, 'one of the two carries the pending mark');
  assert.equal((payments.match(/Payment sent/g) || []).length, 1, 'payer debit and issuer receipt are one payment');
  assert.match(payments, /Aug 18[\s\S]*\+\$43/);
  assert.doesNotMatch(payments, /Card-side receipt/);
  // Card-side evidence is internal and no longer on the sheet at all (owner, 2026-12-10; #2005).
  assert.doesNotMatch(sheet, /Card-side receipt|Card-side evidence|Charges out|Payments in/);
  // One list, newest first (display order, public/stack-sheet.js): every printed date is not later than the one before it. RE-POINT (FL-C2).
  const days = rowsOf(activity(sheet, 'transactions')).map(row => row.match(/stack-sheet-txd">([^<]+)</)[1]);
  assert.ok(days.length >= 3 && days.every((day, i) => !i || Date.parse(day + ' 2026') <= Date.parse(days[i - 1] + ' 2026')), 'the one list is newest first: ' + days.join(', '));
  const line = one.line('travelvisa');
  assert.deepEqual([line.paidBack.amount, line.target.amount, line.deduction.amount], [43, 89, 7]);
  // By hand: 41 + 41 + 7 = 89 to repay, above the minimum of 20. 82 of it is already counted in Budget. Only the 7 interest
  // remains in the Credit term, although the full 43 payment appears in the sheet.
  assert.equal(one.view.stackSummary.creditBreakdown.total, 7, 'the activity does not add a second deduction');
  assert.equal(one.view.stackSummary.surplus.amount, null, 'the activity does not bypass the existing whole hold');
  assert.doesNotMatch(one.page.blockHtml('credit'), /Charges out|Payments in|Aug 18/,
    'the card overview retains its bare ratios');

  const ambiguous = await render([payment, receipt, secondReceipt]);
  for (const id of ['travelvisa', 'cashback']) {
    // The 43 left Bills and arrived on one of two cards, and nothing says which. For each card it is 0 or 43, so neither is printed:
    // a zero repayment that is not proved is withheld (amendment 3.1, parts 1 and 2), never 0.
    assert.equal(ambiguous.line(id).paidBack.amount, null, 'two candidate cards count toward neither, and prove no zero');
    assert.ok(ambiguous.line(id).paidBack.reasons.includes('repayment-zero-unproved'), 'and it says why');
    assert.doesNotMatch(part(ambiguous.sheet(id), 'payments'), /Payment sent|\$43/);
  }
  assert.equal(ambiguous.view.stackSummary.credit.unconfirmedPayments.length, 1);

  const pending = await render([{ ...named, pending: true }, pendingPurchase]);
  assert.match(part(pending.sheet('travelvisa'), 'charges'), /is-pending/);
  assert.match(part(pending.sheet('travelvisa'), 'payments'), /is-pending[\s\S]*Payment sent/);

  const held = await render([named, purchase], (_data, packet) => {
    packet.syncEvidence.find(row => row.id === 'travelvisa').syncEvidence = 'failed';
  });
  assert.match(part(held.sheet('travelvisa'), 'charges'), /aria-label="not available"/);
  assert.doesNotMatch(part(held.sheet('travelvisa'), 'charges'), /Invented market/);
  assert.match(part(held.sheet('travelvisa'), 'payments'), /Payment sent/,
    'a card-side hold does not erase a qualified independently attributed payer movement');
  const retained = await render([named], (data, packet) => {
    data.meta.asOf = '2026-08-21';
    packet.observationAsOf = packet.coverageThrough = packet.transactionWindow.endDate = data.meta.asOf;
    packet.syncEvidence.find(row => row.id === 'travelvisa').syncEvidence = 'failed';
    const { deduction, ...prior } = one.line('travelvisa');
    data.liveOverlay.lastKnownCardActivity = { start: one.view.start, end: one.view.end,
      cards: [{ ...prior, asOf: THROUGH, observedAt: THROUGH + 'T18:00:00Z' }] };
  });
  // The purchases were read on Aug 20, the payments on Aug 21: the date belongs to the charges only.
  assert.match(retained.sheet('travelvisa'), /Charges as of Aug 20/, 'the retained card list keeps its own date');
  assert.match(part(retained.sheet('travelvisa'), 'charges'), /Invented market/);
  assert.doesNotMatch(retained.page.blockHtml('credit'), /As of/);
  const oldKey = one.page.periodKeys().find(s => s < one.view.start);
  assert.ok(oldKey && one.page.selectPeriod(oldKey) === oldKey);
  const oldCtx = one.page.context();
  const oldSheet = one.page.sandbox.StackSheet.html(oldCtx, 'card:travelvisa');
  assert.doesNotMatch(oldSheet, /Invented market|Payment sent/, 'another period does not reuse the active list');
}

module.exports = { proveCreditCardActivity, render, rows: { payment, receipt, purchase, pendingPurchase, interest, named } };
if (require.main === module) proveCreditCardActivity().catch(error => { console.error(error); process.exitCode = 1; });
