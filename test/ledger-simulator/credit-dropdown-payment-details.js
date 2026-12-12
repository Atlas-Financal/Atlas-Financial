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
  const head = html.match(/<li class="wf-line wf-credit[\s\S]*?<\/button>/)[0];
  const row = html.match(/data-debt-id="travelvisa"[\s\S]*?<\/li>/)[0];
  const card = page.blockHtml('credit').match(/data-stack-sheet="card:travelvisa"[^>]*>[\s\S]*?<\/button>/)[0];
  const selected = page.context().recommendation.payPeriodViews.find(view => view.start === start);
  return { card: text(card), sheet: text(page.sandbox.StackSheet.html(page.context(), 'card:travelvisa')),
    billsAccount: text(page.blockHtml('cards')).split('Bills account').pop(), head: text(head), row: text(row), paidGreen: card.includes('stack-credit-x is-good'),
    coverage: selected.stackSummary.credit.totals.targetCovered.value };
}

// Owner, Dale, 2026-12-02: a dropdown row is the card's name and "paid / total" only. No Minimum, Left, check mark or date.
const nameAndFigures = row => assert.doesNotMatch(row, /Minimum|Left|Paid back|Target|✓|≥|[A-Z][a-z]{2} \d{1,2}\b/);

async function proveCreditDropdownPaymentDetails() {
  // A confirmed minimum of 25 with a posted 24.63 payment: the row prints the paid figure over the planned
  // repayment. Since the ade9f272 repair (Atlas-reviewed on #2151), a fractional paid figure prints with its
  // cents — $24.63 / $25 — so a part-payment never reads as the full minimum; this pin previously expected
  // the whole-dollar rounding ($25 / $25) and is restated for that repair. No remainder is shown.
  const partial = await render(await read(5, 24.63), date(0));
  assert.match(partial.row, /Invented card \$24\.63 \/ \$25$/);
  nameAndFigures(partial.row);
  assert.equal(partial.paidGreen, false);

  const near = await render(await read(5, 39.76, 400, 40, false, -0.36), date(0));
  assert.match(near.row, /\$39\.76 \/ \$40$/, 'dropdown still uses the exact published repayment');
  // #2281 (b): the Credit row and sheet print the proved repayment of current spending over spent, and this period has no purchase for the 39.76 to
  // be proved against, so they read "$0" and "Paid back $0" (spent 0 prints no slash). The payment is still published (the dropdown above) and is
  // listed on the sheet; it does not print as Paid back, and is never rounded up to the 40 target. The page's fractional-figure rule for a proved
  // repayment (39.76 of 40 prints in cents) is pinned in test/test-stack-credit.js.
  // Owner, 2026-12-10: this card's spending is proved zero, so its row has no pair: the card's balance sits under its name and its right
  // side is the published minimum ("Minimum $40"). The short payment is still not printed as paid back and never rounded to the target.
  assert.match(near.card, /Invented card \$\d[\d,]* Minimum \$40$/, 'Credit prints no short payment as paid back when none is proved against current spending: the row is the balance and the minimum');
  assert.doesNotMatch(near.card, /\$39|Paid back/, 'Credit never prints or rounds a short payment as paid back');
  assert.match(near.sheet, /Paid back \$0(?![\d.])/, 'Credit details use the same proved repayment');
  assert.doesNotMatch(near.sheet, /Paid back \$39/, 'the sheet\'s Paid back is not the paying-side payment');
  assert.match(near.billsAccount, /\u2212\$0\.36 now/, 'small overdraft is not zero');
  // The closed period deducted its scheduled minimum. The journal paid part of that minimum.
  const complete = await render(await read(14, 20), date(0));
  assert.match(complete.head, /Credit \$20 \/ \$25/);
  assert.match(complete.row, /Invented card \$20 \/ \$25$/);
  nameAndFigures(complete.row);

  // Isolate the issuer-side evidence. The ledger-named Bills debit remains known.
  const incomplete = await read(13, 25);
  incomplete.liveOverlay.currentPeriodActuals.syncEvidence.find(row => row.id === 'travelvisa').syncEvidence = 'failed';
  const uncertain = await render(incomplete, date(0));
  assert.match(uncertain.row, /Invented card \$25 \/ \$25$/);
  nameAndFigures(uncertain.row);

  // #1837: one posted 80 debit and its receipt, zero charges, no linked
  // balance endpoint. The 40 minimum is covered in both observations.
  // Since D3c the row caps the paid figure at the planned repayment: $40 / $40, never $80 / $40.
  const over = await render(await read(5, 80, 1105, 40), date(0)); // 1025 on a 1000 limit
  assert.match(over.row, /Invented card \$40 \/ \$40$/);
  nameAndFigures(over.row);
  assert.deepEqual([over.paidGreen, over.coverage], [false, 'unknown']);
  const under = await render(await read(5, 80, 980, 40), date(0)); // 900 on the same limit
  assert.match(under.row, /Invented card \$40 \/ \$40$/);
  nameAndFigures(under.row);
  // #2281 (b): the published coverage is still true (control); the row is green only when proved repayment reaches a spent above zero, and nothing was spent.
  assert.deepEqual([under.paidGreen, under.coverage], [false, true]);

  // At the limit, a zero floor after the same posted payment is still open.
  const atLimit = await render(await read(5, 80, 1080, 0), date(0));
  assert.match(atLimit.row, /Invented card /);
  nameAndFigures(atLimit.row);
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
  assert.ok(Number.isFinite(view.stackSummary.surplus.amount), 'Surplus is not held by the unnamed debit');
  assert.doesNotMatch(page.sandbox.StackSheet.html(page.context(), 'card:travelvisa'),
    /data-stack-unconfirmed-payments/, 'the ordinary unassigned debit has no visible notice');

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
    // #2281 (b): the published coverage above is the control. The stack head prints the current-spending totals, withheld here (the second card has no
    // spent figure), so it reads one dash and is green in neither case (it was green for the quiet case when it read the published coverage).
    const credit = page.blockHtml('credit');
    // Partial result: Forecast's display-only subtotal (Dot's FINISH #2307 7636657465) prints with its note when a card has a complete pair; else the dash.
    assert.equal([totals.currentSpent.amount, totals.currentRepaid.amount].join(), ',');
    if (totals.currentSubtotal) {
      if (totals.currentSubtotal.spent.amount === 0 && totals.currentSubtotal.repaid.amount === 0)
        assert.match(credit, /data-stack-credit-total data-stack-credit-partial>Partial[\s\S]*?data-stack-credit-subtotal>[^<]* spent/);
      else assert.match(credit, /data-stack-credit-total data-stack-credit-partial>[\s\S]*?data-stack-credit-subtotal>Subtotal for: /);
    }
    else assert.match(credit, /data-stack-credit-total data-unpublished>—</);
    assert.equal(credit.split('stack-credit-exp')[0].includes('stack-credit-x is-good'), false);
    const secondRow = view.stackSummary.creditBreakdown.rows.find(row => row.debtId === 'cashback');
    // Its target is a zero only because new charges are unknown (a dash in the stack): the card keeps a dash row either way.
    assert.ok(second.target.reasons.includes('new-charges-unavailable'));
    assert.ok(secondRow, 'the card keeps its dropdown row');
    assert.equal(secondRow.amount, null);
  }
}

module.exports = { proveCreditDropdownPaymentDetails };
