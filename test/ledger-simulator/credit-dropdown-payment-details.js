'use strict';

const assert = require('node:assert/strict');
const { loadStackPage } = require('../lib/budget-page-harness');
const H = require('../acceptance/harness');
const opening = require('../fixtures/card-coverage-opening');
const { date } = require('./household');
const { observation } = require('./replay');

// #1873. The invented ledger has one named card payment and its issuer receipt.
async function read(day, payment, openingBalance = 400, minimum = 25, unassigned = false, cashOverride) {
  const w = H.baseWorld(date(day));
  w.accounts.push({ id: 'travelvisa', providerId: 9004, role: 'revolving-credit',
    collection: 'debts', label: 'Invented card', value: openingBalance - (unassigned ? 0 : payment) });
  w.accounts.find(account => account.id === 'chequing-a').value -= payment;
  w.debts = [{ id: 'travelvisa', label: 'Invented card', structure: 'Revolving',
    balance: openingBalance, pending: 0, secured: false, rate: 0, limit: 1000, statementCloseDay: 9 }];
  w.obligations = [{ id: 'travel-minimum', label: 'Invented minimum', debtId: 'travelvisa',
    effect: 'payment', frequency: 'once', date: date(4), amount: minimum,
    payingAccount: 'chequing-a', confidence: 'confirmed' }];
  w.planPatch = plan => { plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', ...opening(date(0)) }; };
  for (let payday = 0; payday <= day; payday += 14) {
    w.transactions.push(H.lm({ date: date(payday), amount: -1400, account: 'chequing-a', payee: 'Invented employer', category: 'Payroll' }));
  }
  w.transactions.push(
    H.lm({ date: date(4), amount: payment, account: 'chequing-a', category: unassigned ? 'Credit Card Payment' : 'Transfer',
      payee: 'AB123 TFR-TO C/C', ...(unassigned ? {} : { notes: 'card payment: Travel Visa' }) })
  );
  if (!unassigned) w.transactions.push(H.lm({ date: date(4), amount: -payment, account: 'travelvisa', providerAccountId: 9004,
      category: 'Transfer', payee: 'PAYMENT - THANK YOU' }));
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.manual_accounts = [];
  if (cashOverride !== undefined) payload.plaid_accounts.find(a => Number(a.id) ===
    w.accounts.find(account => account.id === 'chequing-a').providerId).balance = cashOverride;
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
  const head = html.match(/data-row="credit">([\s\S]*?)<\/button>/)[1];
  const row = html.match(/data-debt-id="travelvisa">([\s\S]*?)<\/li>/)?.[1];
  const card = page.blockHtml('credit').match(/data-stack-sheet="card:travelvisa"[^>]*>[\s\S]*?<\/button>/)[0];
  const selected = page.context().recommendation.payPeriodViews.find(view => view.start === start);
  const line = selected.stackSummary.credit.lines.find(item => item.id === 'travelvisa');
  assert.doesNotMatch(html, /wf-credit-deduction|Deducted/);
  return { card: text(card), sheet: text(page.sandbox.StackSheet.html(page.context(), 'card:travelvisa')),
    billsAccount: text(page.blockHtml('cards')).split('Bills account').pop(), head: text(head), row: row ? text(row) : null,
    minimum: [line.minimumPaid.amount, line.minimum.amount, line.minimumCovered.value],
    paidGreen: card.includes('stack-credit-x is-good'),
    coverage: selected.stackSummary.credit.totals.targetCovered.value };
}

async function proveCreditDropdownPaymentDetails() {
  // No purchases. A short payment must keep its cents even when whole-dollar rounding would imply paid in full.
  const partial = await render(await read(5, 24.63), date(0));
  assert.equal(partial.row, 'Travel Minimum $24.63 / $25');
  assert.equal(partial.head, '− Credit $25');
  assert.deepEqual(partial.minimum, [24.63, 25, false]);
  assert.equal(partial.paidGreen, false);

  const near = await render(await read(5, 39.76, 400, 40, false, -0.36), date(0));
  assert.equal(near.row, 'Travel Minimum $39.76 / $40');
  assert.deepEqual(near.minimum, [39.76, 40, false]);
  assert.match(near.card, /Invented card \$360 Minimum \$40$/, 'the balance stays separate from the minimum');
  assert.match(near.sheet, /Minimum \$40 Paid back \$39\.76 Still owing \$0\.24\b/,
    'the minimum sheet keeps the exact posted amount and the remaining 24 cents');
  assert.doesNotMatch(near.sheet, /Paid back \$40\b/, 'the short payment cannot round up to the minimum');
  assert.match(near.billsAccount, /\u2212\$0\.36 now/, 'small overdraft is not zero');
  // The closed period deducted its scheduled minimum. The journal paid part of that minimum.
  const complete = await render(await read(14, 20), date(0));
  assert.equal(complete.head, '− Credit $25');
  assert.equal(complete.row, 'Travel Minimum $20 / $25');
  assert.deepEqual(complete.minimum, [20, 25, false]);

  // Isolate the issuer-side evidence. The ledger-named Bills debit remains known.
  const incomplete = await read(13, 25);
  incomplete.liveOverlay.currentPeriodActuals.syncEvidence.find(row => row.id === 'travelvisa').syncEvidence = 'failed';
  const uncertain = await render(incomplete, date(0));
  assert.deepEqual(uncertain.minimum, [25, 25, true], 'the named debit covers the minimum despite missing issuer evidence');
  assert.equal(uncertain.row, null, 'no known open minimum or supported spending');
  assert.equal(uncertain.head, '− Credit $25');

  // #1837: one posted 80 debit and its receipt, zero charges, no linked
  // balance endpoint. The 40 minimum is covered in both observations.
  // Forecast caps the minimum proof at 40. Neither observation has an unpaid period charge or an open minimum.
  const over = await render(await read(5, 80, 1105, 40), date(0)); // 1025 on a 1000 limit
  assert.deepEqual(over.minimum, [40, 40, true]);
  assert.equal(over.row, null);
  assert.equal(over.head, '− Credit $40');
  assert.deepEqual([over.paidGreen, over.coverage], [false, 'unknown']);
  const under = await render(await read(5, 80, 980, 40), date(0)); // 900 on the same limit
  assert.deepEqual(under.minimum, [40, 40, true]);
  assert.equal(under.row, null);
  assert.equal(under.head, '− Credit $40');
  // #2281 (b): the published coverage is still true (control); the row is green only when proved repayment reaches a spent above zero, and nothing was spent.
  assert.deepEqual([under.paidGreen, under.coverage], [false, true]);

  // At the limit, a zero floor after the same posted payment is still open.
  const atLimit = await render(await read(5, 80, 1080, 0), date(0));
  assert.equal(atLimit.row, null, 'a credit limit alone establishes no minimum or spending to repay');
  assert.equal(atLimit.head, '− Credit $0');
  assert.equal(atLimit.coverage, 'unknown');
  await proveZeroFloorWithCoveredSibling();
  // #2250: an unresolved outgoing payment does not make any card paid and
  // adds no notice to the served Credit sheet. The refresh remains qualified.
  const unassigned = await read(5, 43, 400, 25, true);
  const page = await loadStackPage({ data: unassigned });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(v => v.role === 'active');
  const line = view.stackSummary.credit.lines.find(row => row.id === 'travelvisa');
  assert.equal(view.stackSummary.credit.unconfirmedPayments.length, 1, 'the ledger still records the unassigned row');
  assert.equal(line.minimumCovered.value, false, 'the unnamed debit clears no minimum');
  assert.equal(line.paidBack.amount, 0, 'the unnamed debit pays no card');
  const dropdown = page.sandbox.StackWaterfall.html(page.context(), { creditOpen: true });
  assert.match(dropdown, /data-debt-id="travelvisa">[\s\S]*?<small>Minimum<\/small>[\s\S]*?>\$0<[\s\S]*?>\$25</);
  assert.ok(Number.isFinite(view.stackSummary.surplus.amount), 'Surplus is not held by the unnamed debit');
  assert.doesNotMatch(page.sandbox.StackSheet.html(page.context(), 'card:travelvisa'),
    /data-stack-unconfirmed-payments/, 'the ordinary unassigned debit has no visible notice');

  // Isolate the display contract with published fields. A loan has only a minimum. An older target
  // alone establishes no current spending, and an unavailable minimum payment is never a printed zero.
  const fig = amount => ({ amount, trust: amount === null ? 'unavailable' : 'calculated' });
  const lines = [
    { id: 'heloc', label: 'Invented line of credit', minimum: fig(80), minimumPaid: fig(19.87),
      minimumCovered: { value: false } },
    { id: 'legacy', label: 'Legacy target', target: fig(900), paidBack: fig(300) },
    { id: 'manual', label: 'Manual card', minimum: fig(30), minimumPaid: fig(null), minimumCovered: { value: 'unknown' } },
  ];
  const isolated = { ...view, stackSummary: { ...view.stackSummary, credit: { lines } } };
  const html = page.sandbox.StackWaterfall.html({ ...page.context(), selectedPeriodKey: view.start,
    recommendation: { payPeriodViews: [isolated] } }, { creditOpen: true });
  const namesAndFigures = [...html.matchAll(/<li class="wf-card"[^>]*>([\s\S]*?)<\/li>/g)]
    .map(match => match[1].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
  assert.deepEqual(namesAndFigures, ['Invented line of credit Minimum $19.87 / $80', 'Manual card Minimum — / $30']);
}

async function proveZeroFloorWithCoveredSibling() {
  const data = await read(5, 80, 980, 40);
  data.debts.push({ id: 'cashback', label: 'Invented second card', structure: 'Revolving',
    balance: 1000, limit: 1000, pending: 0, rate: 0 });
  // No issuer activity is available for the second card. Compare a quiet payer
  // ledger with the same ledger plus a named debit whose posting is unconfirmed.
  for (const quiet of [true, false]) {
    if (!quiet) data.liveOverlay.currentPeriodActuals.transactions.push({
      id: 'second-debit', coverageRef: 'invented-second-debit', date: data.meta.asOf, amount: 7, currency: 'cad',
      accountRole: 'household-cash', atlasAccountId: 'chequing-a', pending: false, savingsPostingEvidence: 'unknown',
      cardPaymentIdentity: true, cardPaymentNoteDestination: 'cashback'
    });
    const page = await loadStackPage({ data });
    assert.equal(page.status(), 'rendered');
    const view = page.context().recommendation.payPeriodViews.find(period => period.role === 'active');
    const { lines, totals } = view.stackSummary.credit;
    const second = lines.find(line => line.id === 'cashback');
    const first = lines.find(line => line.id === 'travelvisa');
    assert.deepEqual([first.paidBack.amount, first.minimum.amount, first.minimumCovered.value, first.targetCovered.value],
      [80, 40, true, true]);
    assert.equal(second.target.amount, 0);
    assert.ok(second.target.reasons.includes('over-limit-payments-unproven'));
    assert.equal(second.paidBack.amount, quiet ? 0 : null);
    assert.equal(totals.paidBack.amount, quiet ? 80 : null);
    assert.equal(totals.targetCovered.value, quiet ? true : 'unknown');
    // Only the quiet first card has a complete pair. Its two zeros cannot stand in for the household.
    const credit = page.blockHtml('credit');
    assert.deepEqual([totals.currentSpent.amount, totals.currentRepaid.amount], [null, null]);
    assert.deepEqual(Array.from(totals.currentSubtotal.ids), ['travelvisa']);
    assert.deepEqual([totals.currentSubtotal.spent.amount, totals.currentSubtotal.repaid.amount], [0, 0]);
    assert.match(credit, /data-stack-credit-total data-unpublished>— \/ —</);
    assert.match(credit, /data-stack-credit-subtotal>Some repayments are unknown</);
    assert.equal(credit.split('stack-credit-exp')[0].includes('stack-credit-x is-good'), false);
    const secondRow = view.stackSummary.creditBreakdown.rows.find(row => row.debtId === 'cashback');
    // The raw breakdown retains the unknown. It cannot make a known amount due in the Income dropdown.
    assert.ok(second.target.reasons.includes('new-charges-unavailable'));
    assert.ok(secondRow, 'the card keeps its Forecast breakdown row');
    assert.equal(secondRow.amount, null);
    const dropdown = page.sandbox.StackWaterfall.html(page.context(), { creditOpen: true });
    assert.doesNotMatch(dropdown, /data-debt-id="(?:cashback|travelvisa)"/, 'unknown spending and a paid sibling create no open item');
  }
}

module.exports = { proveCreditDropdownPaymentDetails };
