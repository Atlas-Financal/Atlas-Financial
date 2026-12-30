'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const Forecast = require('../public/forecast');
const { fixture } = require('./fixtures/card-posted-period-movement-data');
const { loadStackPage } = require('./lib/budget-page-harness');

const FIRST = '2026-08-18';
const THIRD = '2026-08-20';
const EXACT = 'card payment: Travel Visa';
const payment = (notes, extra = {}) => ({
  id: 'outgoing', date: FIRST, atlasAccountId: 'chequing-a', accountRole: 'household-cash',
  categoryLabel: 'Credit Card Payment', kindHint: 'payment', amount: 43, currency: 'cad', pending: false,
  notes, ...extra,
});
const issuer = {
  id: 'incoming', date: THIRD, atlasAccountId: 'travelvisa', accountRole: 'revolving-credit',
  displayedPayee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', kindHint: 'payment',
  amount: -43, currency: 'cad', pending: false,
};

function world(asOf, rows) {
  const { plan, debts, overlay, packet } = fixture();
  plan.obligations.find(o => o.debtId === 'travelvisa').amount = 20;
  plan.cardPurchaseCoverage.opening.asOf = '2026-08-13';
  packet.syncEvidence.push({ id: 'chequing-a', role: 'household-cash', syncEvidence: 'proven', fields: { last_fetch: true } });
  packet.observationAsOf = asOf;
  packet.coverageThrough = asOf;
  packet.transactionWindow.endDate = asOf;
  packet.transactions = rows.map(raw => {
    // Pass only the decision fields the provider packet retains. The browser never sees the raw ledger note.
    const { notes, original_name, ...row } = raw;
    return { ...row, ...Forecast.classifyCurrentPeriodTransaction.derivedFlags(raw, plan),
      coverageRef: 'invented-' + row.id, savingsPostingEvidence: row.pending ? 'pending' : 'posted' };
  });
  overlay.overlays = overlay.overlays.map(item => ({ ...item, evidenceDate: asOf }));
  return { meta: { asOf }, accounts: [], revolvingExtra: [], plan, debts,
    liveOverlay: { ...overlay, operatingPlan: 'live', currentPeriodActuals: packet } };
}

async function render(asOf, rows, editPacket) {
  const data = world(asOf, rows);
  if (editPacket) editPacket(data.liveOverlay.currentPeriodActuals, data.plan);
  return renderWorld(data);
}

async function renderWorld(data) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const ctx = page.context();
  const view = ctx.recommendation.payPeriodViews.find(v => v.start === page.selectedKey());
  assert.equal(view.timelineRole, 'current');
  return { period: { start: view.start, end: view.end }, credit: view.stackSummary.credit,
    breakdown: view.stackSummary.creditBreakdown, card: page.blockHtml('credit'),
    waterfall: page.blockHtml('waterfall'),
    openWaterfall: () => page.sandbox.StackWaterfall.html(ctx, { creditOpen: true }),
    sheet: id => page.sandbox.StackSheet.html(ctx, 'card:' + id),
    // The sheet of a line saved before the payer list (no activity): it lists the card's own rows, card-side receipts included.
    legacySheet: id => {
      const line = view.stackSummary.credit.lines.find(row => row.id === id), saved = line.activity;
      delete line.activity;
      try { return page.sandbox.StackSheet.html({ ...ctx }, 'card:' + id); } finally { line.activity = saved; }
    } };
}

const plain = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

// The notice is one list on the Credit card, beside the cards it belongs to none of.
function unconfirmedText(page) {
  const section = page.card.match(/<details[^>]*data-stack-unconfirmed-payments[^>]*>([\s\S]*?)<\/details>/);
  assert.ok(section, 'the Credit card shows the unassigned payment');
  return plain(section[1]);
}

// WHAT THE PAGE PRINTS, worked by hand in every test below (Amendments 3.1-3, 3.6 and 3.8).
//   A card's row reads "paid / total".
//     total = the larger of what was bought on the card this period and its minimum due (3.8: one card holds one amount).
//     paid  = the payments known to be for this card, all of them, even above the total. Nothing known prints $0, never a dash (3.6).
//   The Credit dropdown prints the same pair for the same card.
//   The head, on the Credit card and on the dropdown's own line, adds the rows. On its paid side it also counts, once, each posted
//   payment whose card is not known (3.1-3). Such a payment is on no row and marks no minimum paid (3.3, decision 4).
// The invented world: Travel owes a 20 minimum and has no purchases, Cash Back owes no minimum. So Travel's total is max(0, 20) = 20,
// Cash Back's is max(0, 0) = 0, and every other card's row is $0 / $0.
const dollars = amount => '$' + amount.toLocaleString('en-US');
const pairText = ([paid, total]) => dollars(paid) + ' / ' + dollars(total);
const PAIR = '(?:\\$[\\d,.]+|—) \\/ (?:\\$[\\d,.]+|—)';
const pairIn = (html, where) => {
  const found = plain(html).match(new RegExp(PAIR, 'g')) || [];
  assert.equal(found.length, 1, where + ' prints one pair: ' + plain(html));
  return found[0];
};

function creditLineHtml(page, id) {
  return page.card.split('<li>').find(item => item.includes('data-stack-sheet="card:' + id + '"'))?.split('</li>')[0] || '';
}

const printedHead = card => plain((/data-stack-credit-total[^>]*>([\s\S]*?)<\/span><\/span><span class="stack-credit-go"/.exec(card) || [, ''])[1]);

// `rows` is every card named by hand; a card not named must read $0 / $0.
function checkPrinted(page, { rows, head }) {
  const { lines, totals } = page.credit;
  for (const id of Object.keys(rows)) assert.ok(lines.some(line => line.id === id), id + ' is on the page');
  const dropdown = page.openWaterfall();
  for (const line of lines) {
    const expected = rows[line.id] || [0, 0];
    assert.deepEqual([line.creditRow.paid, line.creditRow.total], expected, line.id + ': the published row');
    const row = creditLineHtml(page, line.id);
    assert.ok(row, line.id + ' appears on the rendered Credit card');
    assert.equal(pairIn(row, line.id + ' row'), pairText(expected), line.id + ': the printed row');
    // The row prints no check (owner, 2026-12-02).
    assert.equal(/Minimum covered|stack-credit-tick/.test(row), false);
    assert.equal(cardFigure(dropdown, line.id), pairText(expected), line.id + ': the dropdown row');
  }
  assert.deepEqual([totals.rowTotals.paid, totals.rowTotals.total], head, 'the published head');
  assert.equal(printedHead(page.card), pairText(head), 'the printed head');
  // The bar is the ratio of that head (OD-052), full at most, empty with nothing to pay back.
  const bar = Number(page.card.match(/class="stack-credit-bar"[^>]*><i style="width:([\d.]+)%"/)[1]);
  assert.equal(bar, head[1] ? Number((Math.min(1, head[0] / head[1]) * 100).toFixed(1)) : 0, 'the bar follows the head');
  assert.match(require('./lib/credit-line').lineText(dropdown), /^\u2212 Credit (?:\$[\d,.]+|\u2014)$/, 'the Credit line is one amount');
}

const sumOf = (credit, key) => credit.lines.reduce((sum, line) =>
  sum + Math.round((line[key].amount ?? 0) * 100), 0) / 100;

// The figures Forecast publishes for one card, and its sheet. An unknown figure (null) must say why, so that two missing
// figures can never pass as equal.
function checkPublished(page, { cardId = 'travelvisa', paidBack, trust, reason, covered, minimumsPaid = paidBack, repaid, sheet }) {
  const { credit } = page;
  const line = credit.lines.find(item => item.id === cardId);
  if (paidBack === null) assert.ok(reason && trust === 'unavailable', 'an unknown figure is checked with its reason');
  for (const figure of [line.paidToward, line.paidBack]) {
    assert.equal(figure.amount, paidBack, 'paid toward and Paid back use the single paying-side amount');
    assert.equal(figure.trust, trust);
    if (reason) assert.ok(figure.reasons.includes(reason));
  }
  assert.equal(credit.totals.minimumsPaid.amount, minimumsPaid);
  if (minimumsPaid === paidBack) {
    assert.equal(credit.totals.minimumsPaid.trust, trust);
    if (reason) assert.ok(credit.totals.minimumsPaid.reasons.includes(reason));
  }
  assert.equal(line.minimum.amount, 20);
  assert.equal(line.minimumCovered.value, covered);
  assert.equal(credit.totals.minimumsCoveredCount, Number(covered === true));
  // What was paid back of this period's purchases: a known 0 where nothing was bought, else unknown with its reason.
  assert.equal(line.currentPurchaseRepayment.amount, repaid[0]);
  assert.equal(line.currentPurchaseRepayment.trust, repaid[1]);
  if (repaid[0] === null) assert.ok(line.currentPurchaseRepayment.reasons.includes('current-purchase-allocation-unavailable'));
  assert.equal(credit.totals.paidBack.amount, paidBack === null ? null : sumOf(credit, 'paidBack'));
  assert.equal(credit.totals.target.amount, sumOf(credit, 'target'));
  const sheetHtml = page.sheet(cardId);
  if (sheet !== 'its own test') checkSheet(page, cardId, sheet);
  // A pending payment is listed, never marked as a repayment.
  assert.ok(!sheetHtml.includes('stack-credit-pend') && !/aria-label="Payment pending"/.test(sheetHtml), 'the sheet shows no pending mark');
}

// The one figure pair of the sheet, on its own.
function checkSheet(page, cardId, sheet) {
  const text = plain(page.sheet(cardId));
  assert.ok(text.includes(sheet + ' Transactions'), 'the sheet reads "' + sheet + '": ' + text);
}

function checkPayment(page, expected) {
  checkPublished(page, expected);
  checkPrinted(page, expected);
}

// 43 paid to Travel by name, against its 20 minimum. Row 43 / max(0, 20) = 43 / 20. Head 43 + 0 over 20 + 0. The sheet lists the minimum
// alone, because nothing was bought, and the whole 43 that left Bills for this card as paid back: max(0, 20 - 43) = 0 is still owing.
// Of purchases, 0 was there to repay.
const NAMED_43 = { paidBack: 43, trust: 'calculated', covered: true, repaid: [0, 'calculated'],
  sheet: 'Minimum $20 Paid back $43 Still owing $0', rows: { travelvisa: [43, 20] }, head: [43, 20] };
// Nothing paid: 0 / 20, and 20 - 0 = 20 is still owing.
const UNPAID = { covered: false, minimumsPaid: 0, sheet: 'Minimum $20 Paid back $0 Still owing $20', rows: { travelvisa: [0, 20] }, head: [0, 20] };
// The card shows a receipt of 43 with no payment from the household: whether anything was paid back is not known, so no figure claims a zero.
// The minimum has no payment to its name and stays unpaid. The row prints what is known, $0 (3.6).
const RECEIPT_ONLY = { ...UNPAID, paidBack: null, trust: 'unavailable', reason: 'repayment-zero-unproved', repaid: [null, 'unavailable'] };

test('a ledger-named paying transfer pays its own card before the issuer posts and exactly once afterwards', async () => {
  for (const [asOf, rows] of [[FIRST, [payment(EXACT)]], [THIRD, [payment(EXACT), issuer]]]) {
    const page = await render(asOf, rows);
    // The row after the receipt is its own test, right below.
    checkPublished(page, NAMED_43);
    if (rows.length === 1) checkPrinted(page, NAMED_43);
    assert.equal(page.credit.lines.find(l => l.id === 'cashback').paidBack.amount, 0);
    assert.doesNotMatch(page.sheet('travelvisa'), /data-stack-unconfirmed-payments/);
  }
  checkPayment(await render(THIRD, [issuer]), RECEIPT_ONLY);
});

// The receipt on the card is the other side of the same 43. It adds nothing and takes nothing away: the row stays $43 / $20.
test('the row keeps the amount paid when the card shows its receipt', async () => {
  checkPrinted(await render(THIRD, [payment(EXACT), issuer]), NAMED_43);
});

test('card-side entries do not claim an included payment is excluded', async () => {
  async function verify() {
    const paired = await render(THIRD, [payment(EXACT), issuer]);
    checkPublished(paired, NAMED_43);
    const sheet = paired.sheet(issuer.atlasAccountId);
    // Card-side evidence is internal and no longer listed on the sheet (owner, 2026-12-10; #2005).
    assert.doesNotMatch(sheet, /Card-side receipt/);
    assert.doesNotMatch(sheet, /Excluded from Paid back/,
      'the receipt for a counted payment must not claim that payment is excluded');
    // Where a card's own rows are still listed (a line saved before the payer list) the receipt keeps its evidence label.
    assert.match(paired.legacySheet(issuer.atlasAccountId), /Card-side receipt/);
    assert.doesNotMatch(paired.legacySheet(issuer.atlasAccountId), /Excluded from Paid back/,
      'the receipt for a counted payment must not claim that payment is excluded');

    const issuerOnly = await render(THIRD, [issuer]);
    checkPayment(issuerOnly, RECEIPT_ONLY);
    assert.doesNotMatch(issuerOnly.sheet(issuer.atlasAccountId), /Card-side receipt/);
    assert.doesNotMatch(issuerOnly.sheet(issuer.atlasAccountId), /Excluded from Paid back/,
      'a card-side receipt alone cannot establish the paying-side result');
    assert.match(issuerOnly.legacySheet(issuer.atlasAccountId), /Card-side receipt/);
    assert.doesNotMatch(issuerOnly.legacySheet(issuer.atlasAccountId), /Excluded from Paid back/,
      'a card-side receipt alone cannot establish the paying-side result');
  }

  await verify();
  const fs = require('node:fs');
  const path = require('node:path');
  const file = path.join(__dirname, '..', 'public', 'stack-credit.js');
  const original = fs.readFileSync(file, 'utf8');
  const from = '${paymentLabel}</small>';
  assert.equal(original.split(from).length, 2, 'the display mutation has one target');
  const mutant = original.replace(from, '${paymentLabel} · Excluded from Paid back</small>');
  const read = fs.readFileSync;
  fs.readFileSync = function (target, ...rest) {
    return path.resolve(String(target)) === file ? mutant : read.call(this, target, ...rest);
  };
  try {
    await assert.rejects(verify(), /must not claim that payment is excluded/,
      'restoring the old subtitle must fail the Stack-page assertion');
  } finally {
    fs.readFileSync = read;
  }
});

// A note that names the card by its amount only is a suggestion. The 43 is shown as paid back to Travel, estimated, but it marks no minimum
// paid until it is confirmed (3.3, decision 4). The row prints it only up to the card's total: min(43, 20) = 20, so 20 / 20.
test('the by-amount note shows on its card, estimated, and does not cover the minimum', async () => {
  const page = await render(FIRST, [payment(EXACT + ' (by amount)')]);
  checkPayment(page, { ...UNPAID, paidBack: 43, minimumsPaid: 43, trust: 'estimated', reason: 'card-payment-by-amount', repaid: [null, 'unavailable'],
    rows: { travelvisa: [20, 20] }, head: [20, 20] });
  assert.doesNotMatch(page.sheet('travelvisa'), /data-stack-unconfirmed-payments/);
});

test('ordinary outgoing Bills payments without one recognized card remain silent and unassigned', async () => {
  for (const notes of [undefined, 'card payment:', 'card payment: Invented Card', EXACT + '; card payment: TD Cash Back Visa']) {
    const page = await render(FIRST, [payment(notes)]);
    // 43 left Bills for a card nobody named. On no row: Travel 0 / 20. In the head once: 0 + 43 = 43 over 20.
    checkPayment(page, { ...UNPAID, paidBack: 0, trust: 'estimated', reason: 'card-payment-destination-unconfirmed', repaid: [0, 'estimated'], head: [43, 20] });
    assert.equal(page.credit.unconfirmedPayments.length, 1);
    assert.equal(page.credit.unconfirmedPayments[0].amount, 43);
    assert.equal(page.credit.unconfirmedPayments[0].date, FIRST);
    assert.deepEqual(Object.keys(page.credit.unconfirmedPayments[0]).sort(), ['amount', 'date', 'silentDestination']);
    assert.equal(page.credit.unconfirmedPayments[0].silentDestination, true);
    for (const id of ['travelvisa', 'cashback']) {
      const line = page.credit.lines.find(item => item.id === id);
      assert.equal(line.paidBack.amount, 0);
      assert.doesNotMatch(page.sheet(id), /data-stack-unconfirmed-payments/);
    }
  }
});

test('the quiet destination rule never hides unsettled payment evidence', async () => {
  const disputedReceipt = {
    id: 'outgoing', account: 'chequing-a', cardId: 'travelvisa', amountCents: 4200, trust: 'calculated',
  };
  const cases = [
    ['an incompatible prior payer receipt', { provedPayerReceipt: disputedReceipt }],
    ['an owned minimum', { cardMinimumOwned: true }],
    ['an unknown minimum', { cardMinimumUnknown: true }],
    ['a disputed minimum', { cardMinimumDisagreement: true }],
    ['a represented bill', { representedBill: true }],
    ['a potential duplicate', { pendingPostedDuplicate: true }],
    ['a return credit', { amount: -43 }],
  ];
  for (const [label, evidence] of cases) {
    const { amount, ...flags } = evidence;
    const page = await render(FIRST, [payment(undefined, amount == null ? {} : { amount })], packet => {
      Object.assign(packet.transactions[0], flags);
    });
    const rows = page.credit.unconfirmedPayments;
    assert.equal(rows.length, 1, label + ': the row remains unassigned');
    assert.notEqual(rows[0].silentDestination, true, label + ': the row must not be quiet');
    const shown = unconfirmedText(page);
    assert.match(shown, /Unassigned payments/, label + ': the card still shows the notice');
    assert.notEqual(page.credit.lines.find(line => line.id === 'travelvisa').minimumCovered.value, true,
      label + ': no minimum is cleared');
  }
});

test('the notice, inference and pending payment use the Bills identity supplied by Forecast', async () => {
  const control = await render(FIRST, [payment()]);
  assert.doesNotMatch(control.sheet('travelvisa'), /data-stack-unconfirmed-payments/);
  const pending = payment(EXACT, { amount: 20, pending: true });
  const fromLanding = [payment(undefined), issuer];
  const travel = page => page.credit.lines.find(line => line.id === 'travelvisa');
  const paidBack = page => travel(page).paidBack.amount;
  assert.equal(paidBack(await render(FIRST, [pending])), 20, 'a named pending Bills debit is counted');
  assert.equal(paidBack(await render(THIRD, fromLanding)), 43, 'a unique landing can name the card for a Bills debit');

  const fs = require('node:fs');
  const path = require('node:path');
  const file = path.join(__dirname, '..', 'public', 'forecast.js');
  const original = fs.readFileSync(file, 'utf8');
  const wiring = 'billsAccountId: BILLS_ACCOUNT_ID';
  assert.equal(original.split(wiring).length, 2, 'one canonical Bills identity is supplied to the notice decision');
  const differentIdentity = original.replace(wiring, "billsAccountId: 'invented-other-cash'");
  const read = fs.readFileSync;
  fs.readFileSync = function (target, ...rest) {
    return path.resolve(String(target)) === file ? differentIdentity : read.call(this, target, ...rest);
  };
  try {
    const other = await render(FIRST, [payment()]);
    assert.match(unconfirmedText(other), /Card payment \$43\b/,
      'the former Bills account is not silently accepted when the supplied identity changes');
    assert.equal(paidBack(other), 0);
    // Neither payment counts. Each could still be this card's, so what was paid back is not known, never the 20 or the 43 and never a
    // claimed zero. The reasons say so, and the row prints the known $0 of 20.
    for (const [asOf, rows, label] of [[FIRST, [pending], 'cannot pay via pending'], [THIRD, fromLanding, 'cannot infer a destination']]) {
      const line = travel(await render(asOf, rows));
      assert.deepEqual([line.paidBack.amount, line.paidBack.trust], [null, 'unavailable'], 'the former Bills account ' + label);
      assert.ok(line.paidBack.reasons.includes('repayment-zero-unproved'), label);
      assert.deepEqual([line.creditRow.paid, line.creditRow.total, line.minimumCovered.value], [0, 20, false], label);
    }
  } finally {
    fs.readFileSync = read;
  }
});

test('a separate unconfirmed transfer cannot inflate or erase the known paying-side amount', async () => {
  const page = await render(FIRST, [payment(EXACT), payment(undefined, { id: 'second-transfer', amount: 71 })]);
  // Travel's row keeps its own 43 of 20. The 71 is on no row and in the head once: 43 + 71 = 114 over 20.
  checkPayment(page, { ...NAMED_43, trust: 'estimated', reason: 'card-payment-destination-unconfirmed', head: [114, 20] });
  assert.equal(page.credit.unconfirmedPayments.length, 1);
  assert.equal(page.credit.unconfirmedPayments[0].amount, 71);
});

const internalDebit = payment(undefined, {
  id: 'invented-transfer-out', categoryLabel: 'Payment, Transfer', amount: 250,
  payee: 'AB123 TFR-TO INVENTED-B',
});
const internalCredit = payment(undefined, {
  id: 'invented-transfer-in', categoryLabel: 'Payment, Transfer', amount: -250,
  payee: 'AB123 TFR-FR INVENTED-A', atlasAccountId: 'chequing-b',
});

function waterfallCardRow(html, id) {
  const row = html.split('</li>').find(part => part.includes(`data-debt-id="${id}"`));
  assert.ok(row, 'the opened Credit dropdown includes the card');
  return row;
}

// A dropdown row is the card's name and "paid / total" only (owner, Dale, 2026-12-02): the text after the name.
function cardFigure(html, id) {
  return plain(waterfallCardRow(html, id).split('</b></span>')[1] || '');
}

function assertTransferRepayment(page, printed = {}) {
  checkPayment(page, { ...NAMED_43, ...printed });
  assert.equal(page.credit.unconfirmedPayments.length, 0);
  const due = page.credit.lines.find(line => line.minimum.amount === 20);
  assert.equal(due.stillToPayBack.amount, 0);
  const html = page.openWaterfall();
  assert.doesNotMatch(html, /Paid back \/ Target|Left|Minimum/);
  // 3.8: the dropdown row is the card's own row, the 43 paid over max(0, 20) = 20. It is no longer cut to 20 / 20.
  assert.equal(cardFigure(html, due.id), '$43 / $20');
}

test('the Credit dropdown keeps the amount paid and the minimum when charges are unavailable (#1873)', async () => {
  const page = await render(FIRST, [payment(EXACT, { amount: 20 })], packet => {
    packet.syncEvidence.find(row => row.id === 'travelvisa').syncEvidence = 'failed';
  });
  const line = page.credit.lines.find(row => row.id === 'travelvisa');
  // The card's purchases are not known, so what is left of them is not known either: max(unknown, 20) - 20 is at least 0, not 0.
  assert.deepEqual([line.paidBack.amount, line.minimum.amount, line.stillToPayBack.amount], [20, 20, null]);
  assert.ok(line.stillToPayBack.reasons.includes('new-charges-unavailable'));
  assert.equal(line.minimumCovered.value, true, 'the 20 paid covers the 20 minimum');
  checkPrinted(page, { rows: { travelvisa: [20, 20] }, head: [20, 20] });
  assert.ok(line.target.reasons.includes('new-charges-unavailable'));
  const row = waterfallCardRow(page.openWaterfall(), line.id);
  assert.match(plain(row), /\$20\s*\/\s*\$20/);
  assert.doesNotMatch(plain(row), /Minimum|Left|≥/);
  assert.doesNotMatch(row, /aria-label="Minimum paid"|wf-check/);
  assert.doesNotMatch(row, /Not yet known/);
  const partial = await render(FIRST, [payment(EXACT, { amount: 5 })], packet => {
    packet.syncEvidence.find(row => row.id === 'travelvisa').syncEvidence = 'failed';
  });
  // 5 of the 20 is paid, so at least 20 - 5 = 15 is left.
  assert.equal(partial.credit.lines.find(item => item.id === line.id).stillToPayBack.amount, 15);
  checkPrinted(partial, { rows: { travelvisa: [5, 20] }, head: [5, 20] });
  const partialRow = plain(waterfallCardRow(partial.openWaterfall(), line.id));
  assert.match(partialRow, /\$5 \/ \$20/);
  assert.doesNotMatch(partialRow, /Left|Minimum/);
  assert.doesNotMatch(partialRow, /≥/);
});

test('a household transfer pair leaves the Credit head and waterfall at the noted repayment', async () => {
  assertTransferRepayment(await render(FIRST, [payment(EXACT)]));
  assertTransferRepayment(await render(FIRST, [payment(EXACT), internalDebit, internalCredit]));
  assertTransferRepayment(await render(FIRST, [
    { ...internalDebit, amount: 43, notes: EXACT }, { ...internalCredit, amount: -43 },
  ]));

  const purchase = {
    id: 'invented-purchase', date: FIRST, atlasAccountId: 'cashback', accountRole: 'revolving-credit',
    categoryLabel: 'Groceries', displayedPayee: 'Invented shop', amount: 71, currency: 'cad', pending: false,
  };
  const page = await render(FIRST, [payment(EXACT), internalDebit, internalCredit, purchase]);
  // 3.8: Cash Back's total is max(71, 0) = 71 with nothing paid, 0 / 71 (it was two dashes). Head: 43 + 0 over 20 + 71 = 91.
  assertTransferRepayment(page, { rows: { travelvisa: [43, 20], cashback: [0, 71] }, head: [43, 91] });
  assert.equal(cardFigure(page.openWaterfall(), purchase.atlasAccountId), '$0 / $71');
});

// A transfer to the bank's "C/C" is a card payment whose card is not known: listed, on no row, and in the head once (3.1-3).
// A transfer whose own bank text names another account is no card payment. With no card evidence on it, it is not listed and changes no card.
const cardDebit = { ...internalDebit, payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C' };
test('an unnoted card transfer stays unassigned, and an unpaired account transfer is not a card payment', async () => {
  for (const [rows, listed, head] of [
    [[internalDebit], [], [43, 20]],           // 43 + 0 = 43 over 20
    [[cardDebit], [250], [293, 20]],           // 43 + 250 = 293 over 20
    // The incoming household credit names no card, so it is not a reversal beside the unassigned card debit.
    [[cardDebit, internalCredit], [250], [293, 20]],
  ]) {
    const page = await render(FIRST, [payment(EXACT), ...rows]);
    assert.deepEqual(Array.from(page.credit.unconfirmedPayments, row => row.amount), listed);
    checkPayment(page, { ...NAMED_43, head,
      ...(listed.length ? { trust: 'estimated', reason: 'card-payment-destination-unconfirmed' } : {}) });
    const due = page.credit.lines.find(line => line.minimum.amount === 20);
    assert.equal(due.paidBack.reasons.includes('card-payment-destination-unconfirmed'), listed.length === 1);
    assert.equal(due.stillToPayBack.amount, 0);
    assert.ok(!page.credit.totals.minimumsPaid.reasons.includes('payment-direction-unresolved'));
  }
});

// Two rules keep a transfer between the household's own accounts away from the cards: the walk skips a proved pair, and the published
// list drops a payment with no card evidence of its own. Either one is enough. With both removed the outgoing 250 is listed, and the
// page still leaves a move between own accounts out of the heading. With that mark removed as well the 250 is counted.
test('removing the household exclusion lets the outgoing transfer count as unassigned', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const exclusion = ['forecast-card-period.js', 'if (primitives.unnotedHouseholdMovement?.(tx)) continue;'];
  const evidence = ['forecast.js', 'if (!competingTransferCardEvidence(tx)) return false;'];
  const mark = ['forecast-card-period.js', "...(kind === 'own-move' ? { ownMove: true } : kind ? { name: 'E-transfer' } : {}), "];
  const without = async removed => {
    const files = new Map();
    for (const [name, line] of removed) {
      const file = path.join(__dirname, '..', 'public', name), source = files.get(file) ?? fs.readFileSync(file, 'utf8');
      assert.equal(source.split(line).length, 2, name + ' carries the line to remove exactly once');
      files.set(file, source.replace(line, ''));
    }
    const read = fs.readFileSync;
    fs.readFileSync = function (target, ...rest) {
      return files.get(path.resolve(String(target))) ?? read.call(this, target, ...rest);
    };
    try {
      return await render(FIRST, [payment(EXACT), internalDebit, internalCredit]);
    } finally {
      fs.readFileSync = read;
    }
  };
  assertTransferRepayment(await without([exclusion]));
  assertTransferRepayment(await without([evidence]));
  const listed = await without([exclusion, evidence]);
  assert.deepEqual(Array.from(listed.credit.unconfirmedPayments, row => [row.amount, row.ownMove]), [[250, true]]);
  checkPrinted(listed, { ...NAMED_43, head: [43, 20] });
  const page = await without([exclusion, evidence, mark]);
  assert.throws(() => assertTransferRepayment(page), assert.AssertionError);
  // The outgoing leg becomes an unassigned payment. The incoming leg names no card, so it still does not blank Credit.
  assert.deepEqual(Array.from(page.credit.unconfirmedPayments, row => row.amount), [250]);
  checkPayment(page, { ...NAMED_43, trust: 'estimated', reason: 'card-payment-destination-unconfirmed', head: [293, 20] });
  assert.equal(page.credit.lines.find(line => line.minimum.amount === 20).stillToPayBack.amount, 0);
  assert.ok(!page.credit.totals.minimumsPaid.reasons.includes('payment-direction-unresolved'));
});

// The published totals below cover the cards with something to pay back. The printed head adds every row, so a payment to a card with
// nothing to pay back is in it: 0 + 19 = 19 over the other card's minimum.
const zeroTarget = async (rows, target) => render(THIRD, rows, (_packet, plan) => {
  const travel = plan.obligations.find(item => item.debtId === 'travelvisa');
  if (target) travel.amount = target;
  else plan.obligations = plan.obligations.filter(item => item !== travel);
});
const CASH_BACK_19 = payment('card payment: TD Cash Back Visa', { amount: 19 });
const CASH_BACK_RECEIPT = { ...issuer, atlasAccountId: 'cashback', amount: -19 };
const zeroTargetPrinted = target => ({ rows: { travelvisa: [0, target], cashback: [19, 0] }, head: [19, target] });

test('a payment against a zero-target card stays out of the published totals and on its own row (#2004)', async () => {
  for (const rows of [[CASH_BACK_19], [CASH_BACK_19, CASH_BACK_RECEIPT]]) {
    for (const target of [25, 0]) {
      const page = await zeroTarget(rows, target);
      const { lines, totals } = page.credit;
      const quiet = lines.find(line => line.id === 'travelvisa');
      const older = lines.find(line => line.id === 'cashback');
      assert.deepEqual([quiet.paidBack.amount, quiet.target.amount, older.paidBack.amount, older.target.amount],
        [0, target, 19, 0]);
      assert.deepEqual([totals.paidBack.amount, totals.target.amount, totals.targetCovered.value],
        [0, target, false], 'the zero-target payment stays on its own row and out of the published totals');
      // The rows after the receipt are their own test, right below.
      if (rows.length === 1) checkPrinted(page, zeroTargetPrinted(target));
    }
  }
});

test('a zero-target card keeps its payment on the row when the card shows its receipt', async () => {
  for (const target of [25, 0]) checkPrinted(await zeroTarget([CASH_BACK_19, CASH_BACK_RECEIPT], target), zeroTargetPrinted(target));
});

test('a named reversal on a zero-target card stays on that card without withholding open-target totals (#2004)', async () => {
  const note = 'card payment: TD Cash Back Visa';
  const page = await render(THIRD, [
    payment(note, { amount: 19 }),
    payment(note, { id: 'returned-payment', date: THIRD, amount: -19 }),
  ]);
  const line = page.credit.lines.find(row => row.id === 'cashback');
  assert.equal(line.target.amount, 0);
  assert.equal(line.paidBack.amount, null);
  assert.equal(line.paidBack.trust, 'unavailable');
  assert.ok(line.paidBack.reasons.includes('payment-direction-unresolved'));
  const { paidBack, target } = page.credit.totals;
  assert.equal(paidBack.amount, 0, 'the zero-target card is outside the header set');
  assert.equal(target.amount, 20);
  // The returned 19 leaves what was paid to Cash Back unknown. Its row prints $0 of 0, never the 19. Head: 0 + 0 over 20 + 0.
  checkPrinted(page, { rows: { travelvisa: [0, 20] }, head: [0, 20] });
});

test('a non-due card keeps its named payment when a separate debit has no destination', async () => {
  const page = await render(FIRST, [
    payment('card payment: TD Cash Back Visa'), payment(undefined, { id: 'unassigned', amount: 71 }),
  ]);
  assert.equal(page.credit.totals.paidBack.amount, 0);
  assert.equal(page.credit.totals.paidBack.trust, 'estimated');
  assert.ok(page.credit.totals.paidBack.reasons.includes('card-payment-destination-unconfirmed'));
  assert.equal(page.credit.totals.target.amount, 20);
  assert.equal(page.credit.totals.minimumsDueCount, 1);
  const line = page.credit.lines.find(item => item.id === 'cashback');
  assert.ok(line.minimum.reasons.includes('no-minimum-due-in-period'));
  assert.equal(line.target.amount, 0);
  for (const figure of [line.paidToward, line.paidBack]) {
    assert.equal(figure.amount, 43);
    assert.equal(figure.trust, 'calculated');
    assert.ok(!figure.reasons.includes('card-payment-destination-unconfirmed'));
  }
  // Nothing was bought and no minimum is due, so the whole 43 is paid back over a total of 0 and nothing is owing.
  assert.match(plain(page.sheet('cashback')), / Spent \$0 Paid back \$43 Still owing \$0 Transactions /);
  // Head: Travel 0 + Cash Back 43 + the unassigned 71 = 114 over 20 + 0.
  checkPrinted(page, { rows: { travelvisa: [0, 20], cashback: [43, 0] }, head: [114, 20] });
  assert.equal(page.credit.unconfirmedPayments.length, 1);
  assert.equal(page.credit.unconfirmedPayments[0].amount, 71);
});

test('a card with new spending and no minimum keeps its named amount at estimated trust when another payment is unassigned', async () => {
  const purchase = { id: 'new-spending', date: FIRST, atlasAccountId: 'cashback', accountRole: 'revolving-credit',
    categoryLabel: 'Groceries', displayedPayee: 'Invented market', amount: 60, currency: 'cad', pending: false };
  const page = await render(FIRST, [purchase, payment('card payment: TD Cash Back Visa'),
    payment(undefined, { id: 'unassigned', amount: 71 })]);
  const line = page.credit.lines.find(item => item.id === 'cashback');
  assert.ok(line.minimum.reasons.includes('no-minimum-due-in-period'));
  assert.equal(line.target.amount, 60);
  assert.equal(page.credit.unconfirmedPayments.length, 1);
  assert.equal(page.credit.unconfirmedPayments[0].amount, 71);
  assert.equal(line.stillToPayBack.amount, 17);
  assert.equal(line.targetCovered.value, false);
  for (const figure of [line.paidToward, line.paidBack]) {
    assert.equal(figure.amount, 43);
    assert.equal(figure.trust, 'estimated');
    assert.ok(figure.reasons.includes('card-payment-destination-unconfirmed'));
  }
});

test('the head retains the unidentified debit reason even when no card has a minimum due', async () => {
  const page = await render(FIRST, [payment(undefined)], (_packet, plan) => {
    plan.obligations = plan.obligations.filter(item => item.debtId !== 'travelvisa');
  });
  const totals = page.credit.totals;
  assert.equal(totals.minimumsDueCount, 0);
  assert.equal(totals.minimumsDue.amount, 0);
  assert.equal(totals.minimumsPaid.amount, 0);
  assert.equal(totals.minimumsPaid.trust, 'estimated');
  assert.ok(totals.minimumsPaid.reasons.includes('card-payment-destination-unconfirmed'));
  assert.equal(page.credit.unconfirmedPayments.length, 1);
});

// Pending, the 20 has left Bills and counts on the row and the sheet from the first day (OD-056, OD-089): 20 / max(0, 20), and 20 - 20 = 0 is owing.
// The minimum itself stays not yet paid until it posts (OD-088).
const PENDING_20 = { ...UNPAID, paidBack: 20, minimumsPaid: 20, trust: 'estimated', reason: 'includes-pending', repaid: [null, 'unavailable'],
  sheet: 'Minimum $20 Paid back $20 Still owing $0', rows: { travelvisa: [20, 20] }, head: [20, 20] };
// 20 paid of max(0, 20) = 20, and 20 - 20 = 0 is owing.
const POSTED_20 = { ...NAMED_43, paidBack: 20, sheet: 'Minimum $20 Paid back $20 Still owing $0', rows: { travelvisa: [20, 20] }, head: [20, 20] };
test('OD-056 counts a named pending Bills payment once until posted or withdrawn (#1872)', async () => {
  const pending = payment(EXACT, { amount: 20, pending: true });
  const posted = payment(EXACT, { amount: 20, id: 'posted' });
  const first = await render(FIRST, [pending]);
  // OD-088: Paid back includes the pending 20, and the minimum stays not yet paid.
  checkPayment(first, PENDING_20);
  assert.equal(first.credit.lines.find(line => line.id === 'travelvisa').minimumCovered.trust, 'estimated');
  checkPayment(await render(THIRD, [posted]), POSTED_20);
  checkPayment(await render(THIRD, [
    { ...pending, pendingPostedDuplicate: true }, { ...posted, pendingPostedDuplicate: true },
  ]), POSTED_20);
  checkPayment(await render(THIRD, []), { ...UNPAID, paidBack: 0, trust: 'estimated', reason: 'no-confirmed-paying-side-payments', repaid: [0, 'estimated'] });
});

test('the named pending debit itself proves the payer was observed without a cash sync', async () => {
  const pending = payment(EXACT, { amount: 20, pending: true });
  const page = await render(FIRST, [pending], packet => {
    packet.syncEvidence = packet.syncEvidence.filter(account => !['household-cash', 'household-reserve'].includes(account.role));
  });
  // OD-088: the pending debit proves the payer was observed, and it does not cover the minimum.
  checkPayment(page, PENDING_20);
});

test('a named pending reversal withholds progress on the same card', async () => {
  const page = await render(FIRST, [
    payment(EXACT, { amount: 20, pending: true }),
    payment(EXACT, { id: 'pending-return', amount: -20, pending: true }),
  ]);
  checkWithheld(page, 'payment-direction-unresolved');
  const line = page.credit.lines.find(item => item.id === 'travelvisa');
  assert.equal(line.stillToPayBack.amount, null);
  assert.equal(page.credit.totals.minimumsCoveredCount, 0);
});

test('an ambiguous pending payment cannot cover its card minimum', async () => {
  const page = await render(FIRST, [payment(EXACT, { pending: true, amount: 20, pendingPostedAmbiguous: true })]);
  const line = page.credit.lines.find(row => row.id === 'travelvisa');
  assert.notEqual(line.minimumCovered.value, true);
  assert.ok(line.paidBack.amount === null || line.paidBack.amount === 0);
});

test('unnoted pending payments, a pending payment from another account and unrelated purchases do not pay the minimum', async () => {
  const rows = [
    payment(undefined, { pending: true, amount: 20 }),
    payment(EXACT, { id: 'weekly-pending', pending: true, atlasAccountId: 'chequing-b', amount: 20 }),
    payment(EXACT, { id: 'external', atlasAccountId: 'outside', accountRole: 'household-external' }),
    payment(EXACT, { id: 'groceries', kindHint: 'purchase', categoryLabel: 'Groceries' }),
    payment(undefined, { id: 'ordinary-transfer', kindHint: 'transfer', categoryLabel: 'Transfer' }),
  ];
  const page = await render(FIRST, rows);
  // The pending 20 from the other account names this card, so a zero is not proved. Nothing pays the minimum and the row prints $0 of 20.
  checkPayment(page, { ...UNPAID, paidBack: null, trust: 'unavailable', reason: 'repayment-zero-unproved', repaid: [null, 'unavailable'] });
  assert.doesNotMatch(page.sheet('travelvisa'), /data-stack-unconfirmed-payments/);
});

test('a saved destination without the note-strength field counts with estimated provenance', async () => {
  const page = await render(FIRST, [payment(EXACT)], packet => {
    const row = packet.transactions[0];
    assert.equal(row.cardPaymentNoteDestination, 'travelvisa');
    assert.ok(!Object.hasOwn(row, 'notes'));
    delete row.cardPaymentNoteByAmount;
  });
  // Atlas cannot tell whether the note names the card or only its amount, so the 43 marks no minimum paid (3.3, decision 4) and the row
  // prints no payment it cannot vouch for: 0 / 20.
  checkPayment(page, { ...UNPAID, paidBack: 43, minimumsPaid: 43, trust: 'estimated', reason: 'card-payment-note-provenance-unconfirmed', repaid: [null, 'unavailable'] });
  assert.doesNotMatch(page.sheet('travelvisa'), /data-stack-unconfirmed-payments/);
});

test('a named reserve debit pays the minimum even with no issuer sync evidence', async () => {
  const reserve = payment(EXACT, { atlasAccountId: 'savings', accountRole: 'household-reserve' });
  const page = await render(FIRST, [reserve], packet => {
    // The reserve payment itself supplies the payer evidence. Neither the Bills sync nor the issuer sync can help.
    packet.syncEvidence = packet.syncEvidence.filter(account => account.id !== 'travelvisa' && account.id !== 'chequing-a');
  });
  // Without the card's own feed its purchases are unknown: the sheet says so with dashes. The row counts what is known, 43 / 20.
  checkPayment(page, { ...NAMED_43, repaid: [null, 'unavailable'], sheet: 'Spent — Paid back $43 Still owing —' });
  assert.doesNotMatch(page.sheet('travelvisa'), /data-stack-unconfirmed-payments/);
});

function manualCardWorld() {
  const data = world(FIRST, [payment('card payment: Triangle Mastercard')]);
  const packet = data.liveOverlay.currentPeriodActuals;
  packet.syncEvidence = packet.syncEvidence.filter(account => account.id !== 'triangle');
  data.plan.obligations.find(item => item.debtId === 'travelvisa').debtId = 'triangle';
  return data;
}

test('a manual-statement card receives its named payment from the payer alone', async () => {
  const data = manualCardWorld();
  const page = await renderWorld(data);
  const movements = Forecast.cardPeriodMovements(data.plan, data.debts, FIRST, page.period, data.liveOverlay);
  const manual = movements.cards.find(card => card.id === 'triangle');
  assert.equal(manual.manualStatement, true);
  assert.deepEqual(manual.posted, []);
  assert.deepEqual(manual.pending, []);
  // The minimum moved here from Travel, whose row is 0 / 0.
  checkPayment(page, { ...NAMED_43, cardId: 'triangle', repaid: [null, 'unavailable'], rows: { triangle: [43, 20] }, sheet: 'its own test' });
  assert.equal(page.credit.lines.find(card => card.id === 'travelvisa').paidBack.amount, 0);
});

// The same 43 that left Bills for this card, as on its row and as on the sheet of a card with a feed: 20 - 43 leaves 0 owing.
test('the sheet of a manual-statement card shows the whole payment, as its row does', async () => {
  checkSheet(await renderWorld(manualCardWorld()), 'triangle', NAMED_43.sheet);
});

// Nothing paid is known, so every row prints $0 of its total: Travel 0 / 20 (or what `printed` says).
function checkWithheld(page, reason, printed = { rows: { travelvisa: [0, 20] }, head: [0, 20] }) {
  const line = page.credit.lines.find(item => item.id === 'travelvisa');
  for (const figure of [line.paidToward, line.paidBack, page.credit.totals.minimumsPaid]) {
    assert.equal(figure.amount, null);
    assert.equal(figure.trust, 'unavailable');
  }
  assert.ok(line.paidBack.reasons.includes(reason));
  assert.equal(line.minimumCovered.value, 'unknown');
  checkPrinted(page, printed);
  assert.equal(page.credit.totals.paidBack.amount, null);
  assert.equal(page.credit.totals.target.amount, sumOf(page.credit, 'target'));
}

test('a named reversal withholds the affected payment and its minimum coverage', async () => {
  const page = await render(THIRD, [
    payment(EXACT), payment(EXACT, { id: 'reversal', date: THIRD, amount: -43 }),
    payment('card payment: TD Cash Back Visa', { id: 'unrelated', amount: 11 }),
  ]);
  // Travel's 43 came back, so its row prints $0 of 20. Cash Back keeps its own 11 of 0. Head: 0 + 11 over 20 + 0.
  checkWithheld(page, 'payment-direction-unresolved', { rows: { travelvisa: [0, 20], cashback: [11, 0] }, head: [11, 20] });
  const line = page.credit.lines.find(item => item.id === 'travelvisa');
  assert.equal(line.stillToPayBack.amount, null);
  assert.equal(line.targetCovered.value, 'unknown');
  assert.equal(page.credit.totals.minimumsCoveredCount, 0);
  assert.ok(page.credit.totals.minimumsPaid.reasons.includes('payment-direction-unresolved'));
  const other = page.credit.lines.find(item => item.id === 'cashback');
  assert.equal(other.paidBack.amount, 11);
  assert.equal(other.paidBack.trust, 'calculated');
});

test('a reversal alone cannot establish payer coverage for another tracked card', async () => {
  const page = await render(FIRST, [payment(EXACT, { amount: -43 })], packet => {
    packet.syncEvidence = packet.syncEvidence.filter(account => !['household-cash', 'household-reserve'].includes(account.role));
  });
  const other = page.credit.lines.find(item => item.id === 'cashback');
  for (const figure of [other.paidToward, other.paidBack]) {
    assert.equal(figure.amount, null);
    assert.equal(figure.trust, 'unavailable');
    assert.ok(figure.reasons.includes('paying-account-not-observed'));
  }
});

test('an unidentified payment reversal withholds the paid head', async () => {
  const page = await render(THIRD, [
    payment(EXACT), payment(undefined, { id: 'unassigned-reversal', date: THIRD, amount: -43 }),
  ]);
  const { totals } = page.credit;
  assert.equal(totals.minimumsPaid.amount, null);
  assert.equal(totals.minimumsPaid.trust, 'unavailable');
  assert.ok(totals.minimumsPaid.reasons.includes('payment-direction-unresolved'));
  const named = page.credit.lines.find(item => item.id === 'travelvisa');
  assert.equal(named.paidBack.amount, 43);
  assert.equal(page.credit.unconfirmedPayments.length, 1);
  assert.equal(page.credit.unconfirmedPayments[0].amount, -43);
  const shown = unconfirmedText(page);
  assert.match(shown, /· Reversal [−-]\$43\b/);
  assert.match(shown, /[−-]\$43(?:\.00)?\b/);
});

test('an unidentified reversal withholds the head even if no minimum is due', async () => {
  const page = await render(FIRST, [payment(undefined, { amount: -43 })], (_packet, plan) => {
    plan.obligations = plan.obligations.filter(item => item.debtId !== 'travelvisa');
  });
  const { totals } = page.credit;
  assert.equal(totals.minimumsDueCount, 0);
  assert.equal(totals.minimumsCoveredCount, 0);
  assert.equal(totals.minimumsPaid.amount, null);
  assert.equal(totals.minimumsPaid.trust, 'unavailable');
  assert.ok(totals.minimumsPaid.reasons.includes('payment-direction-unresolved'));
});

test('an unidentified reversal withholds the due card checks and remaining amount', async () => {
  const page = await render(THIRD, [
    payment(EXACT), payment(undefined, { id: 'undirected-return', date: THIRD, amount: -43 }),
  ]);
  const { totals, lines, unconfirmedPayments } = page.credit;
  const line = lines.find(item => item.id === 'travelvisa');
  assert.equal(line.paidBack.amount, 43);
  assert.equal(unconfirmedPayments[0].amount, -43);
  assert.equal(line.minimum.amount, 20);
  assert.equal(line.target.amount, 20);
  assert.equal(line.minimumCovered.value, 'unknown');
  assert.equal(line.targetCovered.value, 'unknown');
  assert.equal(line.stillToPayBack.amount, null);
  assert.equal(totals.minimumsPaid.amount, null);
  for (const figure of [line.minimumCovered, line.targetCovered, line.stillToPayBack, totals.minimumsPaid]) {
    assert.equal(figure.trust, 'unavailable');
    assert.ok(figure.reasons.includes('payment-direction-unresolved'));
  }
  assert.equal(totals.minimumsDueCount, 1);
  assert.equal(totals.minimumsCoveredCount, null);
  assert.equal(totals.minimumsCoveredTrust, 'unavailable');
  const row = page.card.match(/<li><button[^>]*data-stack-sheet="card:travelvisa"[\s\S]*?<\/li>/)[0];
  // The return names no card, so it takes nothing off Travel's own confirmed 43 of 20. What it does withhold is the minimum: no check, and
  // the sheet's Paid back and Still owing are dashes beside the plan's 20.
  checkPrinted(page, { rows: { travelvisa: [43, 20] }, head: [43, 20] });
  assert.doesNotMatch(row, /aria-label="Minimum covered|is-good|stack-credit-tick is-on/);
  const sheet = page.sheet('travelvisa');
  assert.match(plain(sheet), / Minimum \$20 Paid back — Still owing — Transactions /, 'the unidentified return withholds the paid part of the minimum');
  assert.doesNotMatch(sheet, /✓|stack-credit-x is-good/);
  const remaining = page.waterfall.match(/<li[^>]*data-debt-id="travelvisa"[^>]*>[\s\S]*?<\/li>/)[0];
  // The withheld remainder is no longer printed at all; the row is the name and paid / total only.
  assert.doesNotMatch(remaining, /Left|Minimum|aria-label="Minimum paid|wf-check/);
});

test('a differently sized unidentified return withholds progress only where the spend card has a positive target', async () => {
  const page = await render(THIRD, [
    payment(EXACT), payment('card payment: TD Cash Back Visa', { id: 'other-payment', amount: 11 }),
    payment(undefined, { id: 'unidentified-return', date: THIRD, amount: -7 }),
  ]);
  const due = page.credit.lines.find(item => item.id === 'travelvisa');
  assert.equal(due.paidBack.amount, 43);
  assert.equal(due.minimumCovered.value, 'unknown');
  assert.ok(due.minimumCovered.reasons.includes('payment-direction-unresolved'));
  const other = page.credit.lines.find(item => item.id === 'cashback');
  assert.equal(other.target.amount, 0);
  assert.equal(other.paidBack.amount, 11);
  assert.equal(other.stillToPayBack.amount, 0);
  assert.equal(other.targetCovered.value, false);
});

test('a named reversal on a manual-statement card cannot fall back to an estimated zero', async () => {
  const note = 'card payment: Triangle Mastercard';
  const page = await render(THIRD, [payment(note), payment(note, { id: 'reversal', date: THIRD, amount: -43 })],
    (packet, plan) => {
      packet.syncEvidence = packet.syncEvidence.filter(item => item.id !== 'triangle');
      plan.obligations.find(item => item.debtId === 'travelvisa').debtId = 'triangle';
    });
  const manual = page.credit.lines.find(item => item.id === 'triangle');
  for (const figure of [manual.paidToward, manual.paidBack, page.credit.totals.minimumsPaid]) {
    assert.equal(figure.amount, null);
    assert.equal(figure.trust, 'unavailable');
    assert.ok(figure.reasons.includes('payment-direction-unresolved'));
  }
  assert.equal(manual.minimumCovered.value, 'unknown');
});

// No explanations are printed. A payment Atlas cannot give to one card is a plain "Card payment", whatever the reason, and a
// reversal a plain "Reversal", on the Credit card and in the Credit dropdown alike. The reason stays in the data, never on the page.
test('an unassigned payment is named plainly, with its amount, and never explained', async () => {
  const disputed = { provedPayerReceipt: { debtId: 'cashback', role: 'payer' } };
  for (const [label, rows, flags, reason, name, amount] of [
    ['two destinations', [payment(EXACT, { cardPaymentDestination: 'cashback' })], {}, 'card-payment-destination-conflict', 'Card payment', 43],
    ['no destination', [payment()], disputed, null, 'Card payment', 43],
    ['a reversal', [payment(undefined, { amount: -43 })], {}, null, 'Reversal', -43],
  ]) {
    const page = await render(FIRST, rows, packet => Object.assign(packet.transactions[0], flags));
    const [row, ...others] = page.credit.unconfirmedPayments;
    assert.equal(others.length, 0, label); assert.equal(row.amount, amount, label + ': the amount is untouched');
    if (reason) assert.equal(row.reason, reason, label + ': the reason is still published');
    else assert.notEqual(row.reason, 'card-payment-destination-conflict', label);
    const printed = (amount < 0 ? '[−-]' : '') + '\\$43';
    assert.match(unconfirmedText(page), new RegExp('^Unassigned payments \\w+ \\d+ · ' + name + ' ' + printed + '$'), label + ': the Credit card');
    const drop = (page.openWaterfall().match(/<li[^>]*data-row="payment-evidence"[\s\S]*?<\/li>/g) || []).map(plain);
    assert.equal(drop.length, 1, label + ': one dropdown row');
    assert.match(drop[0], new RegExp('^' + name + ' \\w+ \\d+ ' + printed + '$'), label + ': the Credit dropdown');
    for (const html of [page.card, page.openWaterfall(), page.sheet('travelvisa'), page.sheet('cashback')]) {
      assert.doesNotMatch(plain(html), /unidentified|conflict|unmatched/i, label);
    }
  }
});

for (const [source, field] of [['payee', 'cardPaymentDestination'], ['category', 'minimumCategoryDebt']]) {
  test('a ledger note contradicting the ' + source + ' destination pays neither card', async () => {
    const page = await render(FIRST, [payment(EXACT, { [field]: 'cashback' })]);
    const { totals, lines, unconfirmedPayments } = page.credit;
    for (const id of ['travelvisa', 'cashback']) {
      const line = lines.find(item => item.id === id);
      // The 43 could be either card's, so neither claims it and neither claims a zero.
      assert.deepEqual([line.paidBack.amount, line.paidBack.trust], [null, 'unavailable'], 'the conflicting debit cannot pay ' + id);
      assert.ok(line.paidBack.reasons.includes('repayment-zero-unproved'));
      assert.notEqual(line.minimumCovered.value, true);
    }
    // On no row, in the head once: 0 + 43 = 43 over 20.
    checkPrinted(page, { rows: { travelvisa: [0, 20] }, head: [43, 20] });
    assert.equal(unconfirmedPayments.length, 1);
    assert.equal(unconfirmedPayments[0].date, FIRST);
    assert.equal(unconfirmedPayments[0].amount, 43);
    const shown = unconfirmedText(page);
    assert.match(shown, /· Card payment \$43\b/);
    assert.match(shown, /\$43(?:\.00)?\b/);
    const due = lines.find(item => item.id === 'travelvisa');
    assert.ok(due.paidBack.reasons.includes('card-payment-destination-conflict'));
    assert.equal(totals.minimumsPaid.amount, 0);
    assert.equal(totals.minimumsPaid.trust, 'estimated');
    assert.ok(totals.minimumsPaid.reasons.includes('card-payment-destination-conflict'));
    assert.equal(totals.minimumsCoveredCount, 0);
  });
}

test('a complete response without payer evidence cannot establish a zero, even with an issuer receipt', async () => {
  for (const rows of [[], [issuer]]) {
    const page = await render(THIRD, rows, packet => {
      packet.syncEvidence = packet.syncEvidence.filter(account => account.role !== 'household-cash');
    });
    checkWithheld(page, 'paying-account-not-observed');
    assert.equal(page.credit.totals.minimumsDueCount, 1);
    assert.equal(page.credit.totals.minimumsCoveredCount, 0);
    assert.equal(page.credit.totals.minimumsCoveredTrust, 'unavailable');
  }
});

test('a future due minimum keeps estimated coverage-count trust while payment is unobserved', async () => {
  const page = await loadStackPage({ data: world(THIRD, []) });
  assert.equal(page.status(), 'rendered');
  // The invented plan schedules its next monthly card minimum on September 22.
  const dueDate = '2026-09-22';
  const view = page.context().recommendation.payPeriodViews.find(v => v.start <= dueDate && dueDate <= v.end);
  assert.equal(view.timelineRole, 'future');
  const { lines, totals } = view.stackSummary.credit;
  const line = lines.find(item => item.id === 'travelvisa');
  assert.equal(line.minimum.amount, 20);
  assert.equal(line.minimum.trust, 'estimated');
  assert.equal(line.minimumCovered.value, 'unknown');
  assert.equal(line.minimumCovered.trust, 'unavailable');
  assert.equal(totals.minimumsDue.amount, 20);
  assert.equal(totals.minimumsDueCount, 1);
  assert.equal(totals.minimumsCoveredCount, 0);
  assert.equal(totals.minimumsPaid.amount, 0);
  assert.equal(totals.minimumsPaid.trust, 'estimated');
  assert.ok(totals.minimumsPaid.reasons.includes('future-not-observed'));
  assert.equal(totals.minimumsCoveredTrust, 'estimated');
});

test('a posted payer transfer sharing a native ID with a different ledger row cannot establish Paid back', async () => {
  const unrelated = { ...issuer, id: 'outgoing', kindHint: 'purchase', categoryLabel: 'Groceries',
    original_name: 'Invented grocer', amount: 7 };
  const page = await render(THIRD, [payment(EXACT), unrelated], packet => {
    // Different references rule out a reference collision: only the duplicate native ID conflicts.
    packet.transactions[1].coverageRef = 'invented-issuer-charge';
  });
  checkWithheld(page, 'duplicate-identity');
});

// Muse, #1628 7151767722 (bounded blocker; lead ATLAS LEAD 13): an unassigned payment or reversal qualifies a spend card
// whose target is positive OR unknown. Only a known $0 target (ruled intended) leaves the row unqualified. The invented
// Travel minimum is left unread (amount null), so the card's target is unknown.
const UNKNOWN_TARGET = (_packet, plan) => { plan.obligations.find(o => o.debtId === 'travelvisa').amount = null; };
const UNASSIGNED_CASES = [
  ['an unassigned payment', { id: 'unassigned', amount: 71 }],
  ['an unassigned reversal', { id: 'unassigned-return', date: THIRD, amount: -43 }],
];

function assertUnknownTargetQualified(page, label, reversal) {
  const line = page.credit.lines.find(item => item.id === 'travelvisa');
  assert.equal(line.target.amount, null, `${label}: the target is unknown`);
  for (const figure of [line.paidToward, line.paidBack]) {
    assert.equal(figure.amount, 43, `${label}: the named payment still shows`);
    assert.notEqual(figure.trust, 'calculated', `${label}: paid back is not calculated beside it`);
    assert.equal(figure.trust, 'estimated');
    assert.ok(figure.reasons.includes('card-payment-destination-unconfirmed'), `${label}: the unassigned reason`);
  }
  assert.equal(line.stillToPayBack.amount, null);
  assert.equal(line.targetCovered.value, 'unknown');
  if (reversal) assert.ok(line.stillToPayBack.reasons.includes('payment-direction-unresolved'), `${label}: progress is unresolved`);
}

for (const [label, extra] of UNASSIGNED_CASES) {
  test(`${label} qualifies paid back on a card whose target is unknown`, async () => {
    const page = await render(THIRD, [payment(EXACT), payment(undefined, extra)], UNKNOWN_TARGET);
    assertUnknownTargetQualified(page, label, extra.amount < 0);
  });

  test(`${label} leaves a known $0 target exactly as it was`, async () => {
    const page = await render(THIRD, [payment(EXACT),
      payment('card payment: TD Cash Back Visa', { id: 'other-payment', amount: 11 }), payment(undefined, extra)]);
    const line = page.credit.lines.find(item => item.id === 'cashback');
    assert.equal(line.target.amount, 0);
    for (const figure of [line.paidToward, line.paidBack]) {
      assert.equal(figure.amount, 11);
      assert.equal(figure.trust, 'calculated');
      assert.equal(figure.reasons.length, 0, 'no unassigned reason on a known $0 target');
    }
    assert.equal(line.stillToPayBack.amount, 0);
    assert.equal(line.targetCovered.value, false);
  });
}

test('a mutant qualifying only a positive target fails the unknown-target checks', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const file = path.join(__dirname, '..', 'public', 'forecast-card-period.js');
  const source = fs.readFileSync(file, 'utf8');
  const from = 'const targetOpen = cents(target.amount) === null || cents(target.amount) > 0;';
  assert.ok(source.includes(from), 'forecast-card-period.js carries the rule to mutate');
  const mutant = source.replace(from, 'const targetOpen = cents(target.amount) > 0;');
  // Serve the mutant to the page harness for these renders only; nothing is written to disk.
  const read = fs.readFileSync;
  fs.readFileSync = function (target, ...rest) {
    return path.resolve(String(target)) === file ? mutant : read.call(this, target, ...rest);
  };
  try {
    for (const [label, extra] of UNASSIGNED_CASES) {
      const page = await render(THIRD, [payment(EXACT), payment(undefined, extra)], UNKNOWN_TARGET);
      assert.throws(() => assertUnknownTargetQualified(page, label, extra.amount < 0), assert.AssertionError,
        `MUTANT (${label}): the > 0-only rule leaves paid back calculated beside it`);
    }
  } finally {
    fs.readFileSync = read;
  }
});

// Hand-derived on the invented fixture this file already uses: Travel's minimum is 20, the noted
// payment is 43, and the Cash Back purchase is 71 with no minimum. Still to pay back is
// max(0, target − paid): 0 on Travel (target 20) and 71 on Cash Back (target 71).
const PURCHASE = {
  id: 'invented-purchase', date: FIRST, atlasAccountId: 'cashback', accountRole: 'revolving-credit',
  categoryLabel: 'Groceries', displayedPayee: 'Invented shop', amount: 71, currency: 'cad', pending: false,
};
const GIFT_ROWS = [payment(EXACT), PURCHASE];
const GIFT_PRINTED = { rows: { travelvisa: [43, 20], cashback: [0, 71] }, head: [43, 91] };

function publishedCredit(page) {
  const { credit } = page;
  return {
    head: credit.totals.minimumsPaid,
    coveredCount: credit.totals.minimumsCoveredCount,
    unconfirmed: credit.unconfirmedPayments.map(row => row.amount),
    lines: credit.lines.map(line => ({
      id: line.id,
      paidBack: line.paidBack,
      stillToPayBack: line.stillToPayBack,
      minimumCovered: line.minimumCovered,
      targetCovered: line.targetCovered,
    })),
    breakdown: (page.breakdown.rows).map(row => ({ debtId: row.debtId, amount: row.amount, trust: row.trust })),
  };
}

function assertMatchesWithoutRow(page, baseline) {
  // The page figures are created in the renderer sandbox. Compare their values, not the sandbox objects.
  assert.deepEqual(JSON.parse(JSON.stringify(publishedCredit(page))), JSON.parse(JSON.stringify(publishedCredit(baseline))));
  assert.ok(printedHead(page.card) !== '', 'the head prints something');
  assert.equal(printedHead(page.card), printedHead(baseline.card));
  for (const id of ['travelvisa', 'cashback']) {
    assert.equal(creditLineHtml(page, id), creditLineHtml(baseline, id));
    assert.equal(waterfallCardRow(page.openWaterfall(), id), waterfallCardRow(baseline.openWaterfall(), id));
  }
}

function assertHandDerivedProgress(page) {
  const { credit } = page;
  const travel = credit.lines.find(line => line.id === 'travelvisa');
  const cashback = credit.lines.find(line => line.id === 'cashback');
  assert.equal(credit.totals.minimumsPaid.amount, 43);
  assert.equal(credit.totals.minimumsPaid.trust, 'calculated');
  assert.equal(credit.totals.minimumsPaid.reasons.length, 0);
  assert.equal(credit.totals.minimumsCoveredCount, 1);
  assert.equal(credit.unconfirmedPayments.length, 0);
  assert.equal(travel.paidBack.amount, 43);
  assert.equal(travel.paidBack.trust, 'calculated');
  assert.equal(travel.stillToPayBack.amount, 0);
  assert.equal(travel.minimumCovered.value, true);
  assert.equal(travel.targetCovered.value, true);
  assert.equal(cashback.paidBack.amount, 0);
  assert.equal(cashback.stillToPayBack.amount, 71);
  assert.equal(cashback.targetCovered.value, false);
  // OD-052: the head is Σ Paid back (43 + 0) over Σ target (20 + 71), by hand.
  assert.equal(credit.totals.paidBack.amount, 43);
  assert.equal(credit.totals.target.amount, 91);
  // 3.8: Travel 43 / max(0, 20) = 43 / 20, Cash Back 0 / max(71, 0) = 0 / 71, on the card and in the dropdown. Head: 43 + 0 over 20 + 71 = 91.
  checkPrinted(page, GIFT_PRINTED);
  assert.equal(travel.minimumCovered.value, true);
  const breakdown = JSON.parse(JSON.stringify(publishedCredit(page).breakdown));
  // The two cards with a known remainder, then each other card whose target the stack prints as a dash: a dash row, no $0.
  assert.deepEqual(breakdown.filter(row => row.amount !== null), [
    { debtId: 'travelvisa', amount: 0, trust: 'estimated' },
    { debtId: 'cashback', amount: 71, trust: 'estimated' },
  ]);
  assert.ok(breakdown.every(row => row.amount !== null || row.trust === 'unavailable'));
}

function assertReversalWithheld(page) {
  const { credit } = page;
  const travel = credit.lines.find(line => line.id === 'travelvisa');
  const cashback = credit.lines.find(line => line.id === 'cashback');
  assert.equal(credit.totals.minimumsPaid.amount, null);
  assert.equal(credit.totals.minimumsPaid.trust, 'unavailable');
  assert.ok(credit.totals.minimumsPaid.reasons.includes('payment-direction-unresolved'));
  assert.equal(credit.totals.minimumsCoveredCount, null);
  for (const line of [travel, cashback]) {
    assert.equal(line.stillToPayBack.amount, null);
    assert.equal(line.stillToPayBack.trust, 'unavailable');
    assert.ok(line.stillToPayBack.reasons.includes('payment-direction-unresolved'));
    assert.equal(line.targetCovered.value, 'unknown');
    assert.equal(line.minimumCovered.value, 'unknown');
  }
  // The return names no card, so it takes nothing off a row: the confirmed 43 stays, as above. The published totals stay withheld.
  checkPrinted(page, GIFT_PRINTED);
  assert.equal(page.credit.totals.paidBack.amount, null);
  assert.equal(page.credit.totals.target.amount, sumOf(page.credit, 'target'));
  assert.doesNotMatch(creditLineHtml(page, 'travelvisa'), /stack-credit-tick is-on/);
  assert.doesNotMatch(creditLineHtml(page, 'cashback'), /stack-credit-tick is-on/);
  for (const id of ['travelvisa', 'cashback']) {
    const row = waterfallCardRow(page.openWaterfall(), id);
    assert.doesNotMatch(row, /Left|Minimum|wf-check/);
  }
  const breakdown = publishedCredit(page).breakdown;
  assert.equal(breakdown.find(row => row.debtId === 'travelvisa').amount, null);
  assert.equal(breakdown.find(row => row.debtId === 'cashback').amount, null);
}

test('an incoming e-transfer deposit in Payment, Transfer does not hide card payment progress', async () => {
  const baseline = await render(FIRST, GIFT_ROWS);
  assertHandDerivedProgress(baseline);
  for (const payee of ['E-TRANSFER ***ab1', 'INTERAC e-Transfer from Invented giver']) {
    const deposit = {
      id: 'invented-etransfer-in', date: FIRST, atlasAccountId: 'chequing-a', accountRole: 'household-cash',
      categoryLabel: 'Payment, Transfer', kindHint: 'payment', amount: -80, currency: 'cad', pending: false,
      payee, original_name: payee,
    };
    const page = await render(FIRST, GIFT_ROWS.concat([deposit]));
    assertHandDerivedProgress(page);
    assertMatchesWithoutRow(page, baseline);
  }
});

test('a genuine incoming card reversal still withholds progress, ticks and still to pay back', async () => {
  const categoryReversal = payment(undefined, { id: 'unassigned-reversal', date: FIRST, amount: -43 });
  const descriptorReversal = payment(undefined, {
    id: 'cc-reversal', date: FIRST, amount: -43, categoryLabel: 'Payment, Transfer', kindHint: 'payment',
    payee: 'AB123 TFR-FR C/C', original_name: 'AB123 TFR-FR C/C', displayedPayee: 'AB123 TFR-FR C/C',
  });
  for (const reversal of [categoryReversal, descriptorReversal]) {
    const page = await render(FIRST, GIFT_ROWS.concat([reversal]));
    assertReversalWithheld(page);
    assert.ok(page.credit.unconfirmedPayments.some(row => row.amount === -43));
  }
});

function assertAmbiguousIdentityWithheld(page, reason = 'paying-side-evidence-unconfirmed') {
  const { credit } = page;
  assert.equal(credit.totals.minimumsPaid.amount, null);
  assert.equal(credit.totals.minimumsPaid.trust, 'unavailable');
  assert.ok(credit.totals.minimumsPaid.reasons.includes(reason));
  assert.equal(credit.lines.find(line => line.id === 'travelvisa').stillToPayBack.amount, null);
  assert.equal(credit.lines.find(line => line.id === 'cashback').stillToPayBack.amount, null);
  assert.doesNotMatch(creditLineHtml(page, 'travelvisa'), /stack-credit-tick is-on/);
  assert.doesNotMatch(creditLineHtml(page, 'cashback'), /stack-credit-tick is-on/);
  // No payment can be vouched for, the 43 included: Travel 0 / 20, Cash Back 0 / 71, head 0 / 91. The published totals stay withheld.
  checkPrinted(page, { rows: { travelvisa: [0, 20], cashback: [0, 71] }, head: [0, 91] });
  assert.equal(page.credit.totals.paidBack.amount, null);
  assert.equal(page.credit.totals.target.amount, sumOf(page.credit, 'target'));
  for (const id of ['travelvisa', 'cashback']) {
    assert.equal(publishedCredit(page).breakdown.find(item => item.debtId === id).amount, null);
  }
}

// A posted e-transfer in, flagged because its settlement pairing is ambiguous, with no card identity.
const FLAGGED_DEPOSIT = {
  id: 'invented-etransfer-ambiguous', date: FIRST, atlasAccountId: 'chequing-a', accountRole: 'household-cash',
  categoryLabel: 'Payment, Transfer', kindHint: 'payment', amount: -80, currency: 'cad', pending: false,
  pendingPostedAmbiguous: true, payee: 'E-TRANSFER ***ab1', original_name: 'E-TRANSFER ***ab1',
};
// A posted copy with the deposit's identity but a non-payment classification. It never reaches the
// paying-side candidate loop itself, so only the deposit's duplicate check can see it.
const CONFLICTING_COPY = {
  id: FLAGGED_DEPOSIT.id, date: FIRST, atlasAccountId: 'chequing-a', accountRole: 'household-cash',
  categoryLabel: 'Groceries', displayedPayee: 'Invented shop', amount: -80, currency: 'cad', pending: false,
};

test('a flagged outside deposit with no card identity does not hide card payment progress', async () => {
  const baseline = await render(FIRST, GIFT_ROWS);
  assertHandDerivedProgress(baseline);
  const page = await render(FIRST, GIFT_ROWS.concat([FLAGGED_DEPOSIT]));
  assertHandDerivedProgress(page);
  assertMatchesWithoutRow(page, baseline);
  assert.ok(!page.credit.totals.minimumsPaid.reasons.includes('paying-side-evidence-unconfirmed'));
});

test('a flagged outside deposit beside its pending twin does not hide card payment progress', async () => {
  // The posted row legitimately replaces its pending copy. A pending row is not registered as a posted identity.
  const baseline = await render(FIRST, GIFT_ROWS);
  const pendingTwin = { ...FLAGGED_DEPOSIT, pending: true };
  const page = await render(FIRST, GIFT_ROWS.concat([pendingTwin, FLAGGED_DEPOSIT]));
  assertHandDerivedProgress(page);
  assertMatchesWithoutRow(page, baseline);
  assert.ok(!page.credit.totals.minimumsPaid.reasons.includes('duplicate-identity'));
});

test('an outside deposit whose identity another posted row shares still withholds progress', async () => {
  const unflagged = { ...FLAGGED_DEPOSIT, pendingPostedAmbiguous: undefined };
  const cases = [
    ['flagged deposit and a conflicting copy with the same id', [FLAGGED_DEPOSIT, CONFLICTING_COPY]],
    ['conflicting copy listed first', [CONFLICTING_COPY, FLAGGED_DEPOSIT]],
    ['unflagged deposit and a conflicting copy with the same id', [unflagged, CONFLICTING_COPY]],
    ['same row in a second household account', [FLAGGED_DEPOSIT, { ...FLAGGED_DEPOSIT, atlasAccountId: 'chequing-b' }]],
  ];
  for (const [label, rows] of cases) {
    const page = await render(FIRST, GIFT_ROWS.concat(rows));
    assert.doesNotThrow(() => assertAmbiguousIdentityWithheld(page, 'duplicate-identity'), label);
  }
  // A different id carrying the same coverage reference is the same provider row.
  const otherCopy = { ...CONFLICTING_COPY, id: 'invented-other-copy' };
  const page = await render(FIRST, GIFT_ROWS.concat([FLAGGED_DEPOSIT, otherCopy]), packet => {
    packet.transactions.find(tx => tx.id === otherCopy.id).coverageRef = 'invented-' + FLAGGED_DEPOSIT.id;
  });
  assertAmbiguousIdentityWithheld(page, 'duplicate-identity');
});

test('a flagged incoming row that names a card still withholds progress', async () => {
  const reversal = payment(undefined, {
    id: 'ambiguous-card-reversal', date: FIRST, amount: -43, pendingPostedAmbiguous: true,
  });
  const page = await render(FIRST, GIFT_ROWS.concat([reversal]));
  assertAmbiguousIdentityWithheld(page);
});

function withCardPeriodMutant(from, to, run) {
  const fs = require('node:fs');
  const path = require('node:path');
  const file = path.join(__dirname, '..', 'public', 'forecast-card-period.js');
  const source = fs.readFileSync(file, 'utf8');
  assert.equal(source.split(from).length, 2, 'forecast-card-period.js carries the line to mutate exactly once');
  const mutant = source.replace(from, to);
  const read = fs.readFileSync;
  fs.readFileSync = function (target, ...rest) {
    return path.resolve(String(target)) === file ? mutant : read.call(this, target, ...rest);
  };
  return Promise.resolve().then(run).finally(() => { fs.readFileSync = read; });
}

test('a mutant that drops the duplicate hold lets a shared-identity deposit publish', async () => {
  await withCardPeriodMutant("if (keys.some(key => identities.get(key)[pending ? 'total' : 'posted'] > 1)) {", 'if (false) {', async () => {
    const page = await render(FIRST, GIFT_ROWS.concat([FLAGGED_DEPOSIT, CONFLICTING_COPY]));
    assert.throws(() => assertAmbiguousIdentityWithheld(page, 'duplicate-identity'), assert.AssertionError,
      'MUTANT: without the duplicate hold a shared-identity deposit publishes progress');
    assert.equal(page.credit.totals.minimumsPaid.amount, 43);
  });
});

test('a mutant that exits before the duplicate hold lets a shared-identity deposit publish', async () => {
  // The reviewed head's order: the settlement-ambiguity exception skipped the row before its duplicate check.
  await withCardPeriodMutant('if (evidenceConflict || (settlementAmbiguous && !outsideDeposit)) {',
    'if (evidenceConflict || settlementAmbiguous) { if (outsideDeposit && !evidenceConflict) continue;', async () => {
      const page = await render(FIRST, GIFT_ROWS.concat([FLAGGED_DEPOSIT, CONFLICTING_COPY]));
      assert.throws(() => assertAmbiguousIdentityWithheld(page, 'duplicate-identity'), assert.AssertionError,
        'MUTANT: an early exit for the deposit skips the duplicate hold');
      assert.equal(page.credit.totals.minimumsPaid.amount, 43);
    });
});

test('a mutant that ignores card identity no longer withholds a flagged card reversal', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const file = path.join(__dirname, '..', 'public', 'forecast-card-period.js');
  const source = fs.readFileSync(file, 'utf8');
  const from = 'const outsideDeposit = !bucket && value < 0 && typeof primitives.incomingCardReversal === \'function\' && !primitives.incomingCardReversal(tx);';
  assert.ok(source.includes(from), 'forecast-card-period.js carries the settlement-ambiguity identity check');
  const mutant = source.replace(from, 'const outsideDeposit = !bucket && value < 0;');
  const read = fs.readFileSync;
  fs.readFileSync = function (target, ...rest) {
    return path.resolve(String(target)) === file ? mutant : read.call(this, target, ...rest);
  };
  try {
    const reversal = payment(undefined, {
      id: 'ambiguous-card-reversal', date: FIRST, amount: -43, pendingPostedAmbiguous: true,
    });
    const page = await render(FIRST, GIFT_ROWS.concat([reversal]));
    assert.throws(() => assertAmbiguousIdentityWithheld(page), assert.AssertionError,
      'MUTANT: ignoring card identity lets a flagged card reversal publish progress');
    assert.equal(page.credit.totals.minimumsPaid.amount, 43);
    assert.equal(page.credit.lines.find(line => line.id === 'travelvisa').stillToPayBack.amount, 0);
    assert.equal(page.credit.lines.find(line => line.id === 'travelvisa').minimumCovered.value, true);
  } finally {
    fs.readFileSync = read;
  }
});

test('a mutant that drops the card-identity check no longer withholds a genuine reversal', async () => {
  // One identity check decides both the settlement-ambiguity exception and the skip of an outside deposit.
  await withCardPeriodMutant(
    'const outsideDeposit = !bucket && value < 0 && typeof primitives.incomingCardReversal === \'function\' && !primitives.incomingCardReversal(tx);',
    'const outsideDeposit = !bucket && value < 0;', async () => {
      const reversal = payment(undefined, { id: 'unassigned-reversal', date: FIRST, amount: -43 });
      const page = await render(FIRST, GIFT_ROWS.concat([reversal]));
      assert.throws(() => assertReversalWithheld(page), assert.AssertionError,
        'MUTANT: dropping the identity check lets the genuine reversal publish progress');
      assert.equal(page.credit.totals.minimumsPaid.amount, 43);
      assert.equal(page.credit.lines.find(line => line.id === 'travelvisa').stillToPayBack.amount, 0);
    });
});
