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

// Reconcile the displayed amounts in cents. Separate withholding checks cover unknown figures.
// Owner, 2026-12-10: the combined line sums the fed cards whose spending is observed (a no-feed card never withholds it), so in an
// invented world whose fed cards are all observed it publishes; it is a dash only where Forecast withholds it. Either way the head
// prints exactly the published totals, whole dollars.
function headMatchesPublished(card, totals) {
  if (totals.currentSpent.amount === null || totals.currentRepaid.amount === null) {
    assert.equal(totals.currentSpent.amount, null); assert.equal(totals.currentRepaid.amount, null);
    // A partial result prints Forecast's display-only subtotal pair with its visible note; with none published it is the one dash.
    const sub = totals.currentSubtotal;
    if (sub) {
      assert.match(card, /data-stack-credit-total data-stack-credit-partial>/);
      return assert.match(card, /data-stack-credit-subtotal>Subtotal for: /);
    }
    return assert.match(card, /data-stack-credit-total data-unpublished>—</);
  }
  const dollars = amount => '$' + Math.round(amount).toLocaleString('en-US');
  const head = (/data-stack-credit-total>([\s\S]*?)<\/span><\/span><span class="stack-credit-go"/.exec(card) || [])[1] || '';
  assert.equal(head.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(), dollars(totals.currentRepaid.amount) + ' / ' + dollars(totals.currentSpent.amount));
}
const sumOf = (credit, key) => credit.lines.reduce((sum, line) =>
  sum + Math.round((line[key].amount ?? 0) * 100), 0) / 100;

function checkPayment(page, amount, trust, reason, cardId = 'travelvisa', covered = amount >= 20, repaid = null) {
  const { credit } = page;
  const line = credit.lines.find(item => item.id === cardId);
  for (const figure of [line.paidToward, line.paidBack, credit.totals.minimumsPaid]) {
    assert.equal(figure.amount, amount, 'paid toward, Paid back and the head use the single paying-side amount');
    assert.equal(figure.trust, trust);
  }
  if (reason) {
    assert.ok(line.paidToward.reasons.includes(reason));
    assert.ok(line.paidBack.reasons.includes(reason));
    assert.ok(credit.totals.minimumsPaid.reasons.includes(reason));
  }
  assert.equal(line.minimum.amount, 20);
  assert.equal(line.minimumCovered.value, covered);
  assert.equal(credit.totals.minimumsCoveredCount, Number(covered));
  const row = page.card.split('<li>').find(item => item.includes('data-stack-sheet="card:' + cardId + '"'))?.split('</li>')[0];
  assert.ok(row, 'the selected card appears on the rendered Credit page');
  // The row prints no check (owner, Dale, 2026-12-02); the published coverage was asserted on the line above.
  assert.equal(/Minimum covered|stack-credit-tick/.test(row), false);
  // #2281 (b): the stack prints the card's proved repayment of current spending over its spending, not this paying-side Paid back. This invented
  // world has no purchase allocation, so Forecast withholds the repayment and the row prints a dash with no dollar figure (it printed the
  // paying-side amount before). The paying-side figures asserted above are the published ones; they just do not print on the stack.
  // `repaid` is 0 only for a card with no paying-side debit and complete evidence: Forecast then publishes a known zero repaid
  // (estimated, like the paying-side total) instead of withholding it (Credit stack, Dale 2026-12-09; test/ledger-simulator/card-no-payment-known-zero-repaid.js).
  assert.equal(line.currentPurchaseRepayment.amount, repaid);
  if (repaid === 0) assert.equal(line.currentPurchaseRepayment.trust, 'estimated', 'never surer than the paying-side total it rests on');
  // Owner, 2026-12-10: the row also carries the card's published balance under its name and, for a card whose spending is proved
  // zero, its minimum on the right instead of the pair. Neither is a paying-side amount, so they are set aside here.
  const figuresOf = html => plain(html.replace(/<small class="stack-credit-bal[\s\S]*?<\/small>/g, '').replace(/<span class="stack-credit-mn[\s\S]*?<\/span>/g, ''));
  const minimumOnly = /<span class="stack-credit-mn/.test(row);
  if (minimumOnly) assert.doesNotMatch(figuresOf(row), /\$/, 'a proved-zero card shows its minimum, no pair and no paying-side amount');
  else if (repaid === 0) assert.equal(figuresOf(row).replace(/^.*?(\$[\d,.]+).*$/, '$1').match(/\$/g).length, 1, 'the row prints only the known zero repaid');
  else assert.doesNotMatch(figuresOf(row), /\$/, 'the row prints no paying-side amount');
  // The head prints the withheld current-spending totals: one dash. The published paid back / target totals still reconcile, worked from the lines.
  headMatchesPublished(page.card, credit.totals);
  assert.equal(credit.totals.paidBack.amount, sumOf(credit, 'paidBack'));
  assert.equal(credit.totals.target.amount, sumOf(credit, 'target'));
  const sheetHtml = page.sheet(cardId);
  const sheetText = plain(sheetHtml);
  // #2281 (b): the sheet's Paid back row is the proved repayment of current spending (withheld here), so it prints no paying-side amount and never
  // a pending mark, even when the published paying-side figure includes a pending payment (asserted above on the line).
  assert.ok(!sheetHtml.includes('stack-credit-pend') && !/aria-label="Payment pending"/.test(sheetHtml),
    'the sheet shows no pending mark: a pending payment is never a proved repayment of current spending');
  // The one coincidence: a known zero repaid and a paying-side zero print the same "$0", so the check cannot tell them apart.
  if (repaid === 0 && amount === 0) assert.match(sheetText, /Paid back \$0(?![\d.])/, 'the known zero repaid prints on the sheet');
  else assert.doesNotMatch(sheetText, new RegExp('(?<!Excluded from )Paid back [\u2026+]*\\$' + amount + '(?![\\d.])'));
}

test('a ledger-named paying transfer pays its own card before the issuer posts and exactly once afterwards', async () => {
  for (const [asOf, rows] of [[FIRST, [payment(EXACT)]], [THIRD, [payment(EXACT), issuer]]]) {
    const page = await render(asOf, rows);
    checkPayment(page, 43, 'calculated');
    assert.equal(page.credit.lines.find(l => l.id === 'cashback').paidBack.amount, 0);
    assert.doesNotMatch(page.sheet('travelvisa'), /data-stack-unconfirmed-payments/);
  }
  checkPayment(await render(THIRD, [issuer]), 0, 'estimated', 'no-confirmed-paying-side-payments');
});

test('card-side entries do not claim an included payment is excluded', async () => {
  async function verify() {
    const paired = await render(THIRD, [payment(EXACT), issuer]);
    checkPayment(paired, 43, 'calculated');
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
    checkPayment(issuerOnly, 0, 'estimated', 'no-confirmed-paying-side-payments');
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

test('the by-amount note can cover a minimum but retains estimated trust', async () => {
  const page = await render(FIRST, [payment(EXACT + ' (by amount)')]);
  checkPayment(page, 43, 'estimated', 'card-payment-by-amount');
  assert.doesNotMatch(page.sheet('travelvisa'), /data-stack-unconfirmed-payments/);
});

test('ordinary outgoing Bills payments without one recognized card remain silent and unassigned', async () => {
  for (const notes of [undefined, 'card payment:', 'card payment: Invented Card', EXACT + '; card payment: TD Cash Back Visa']) {
    const page = await render(FIRST, [payment(notes)]);
    checkPayment(page, 0, 'estimated', 'card-payment-destination-unconfirmed');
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
  const paidBack = page => page.credit.lines.find(line => line.id === 'travelvisa').paidBack.amount;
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
    assert.equal(paidBack(await render(FIRST, [pending])), 0, 'the former Bills account cannot pay via pending');
    assert.equal(paidBack(await render(THIRD, fromLanding)), 0, 'the former Bills account cannot infer a destination');
  } finally {
    fs.readFileSync = read;
  }
});

test('a separate unconfirmed transfer cannot inflate or erase the known paying-side amount', async () => {
  const page = await render(FIRST, [payment(EXACT), payment(undefined, { id: 'second-transfer', amount: 71 })]);
  checkPayment(page, 43, 'estimated', 'card-payment-destination-unconfirmed');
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

function assertTransferRepayment(page) {
  checkPayment(page, 43, 'calculated');
  assert.equal(page.credit.unconfirmedPayments.length, 0);
  const due = page.credit.lines.find(line => line.minimum.amount === 20);
  assert.equal(due.stillToPayBack.amount, 0);
  const html = page.openWaterfall();
  assert.doesNotMatch(html, /Paid back \/ Target|Left|Minimum/);
  // Since D3c the dropdown row caps the paid figure at the planned repayment: $20 / $20 (the head still shows the full 43).
  assert.equal(cardFigure(html, due.id), '$20 / $20');
}

test('the Credit dropdown keeps the amount paid and the minimum when charges are unavailable (#1873)', async () => {
  const page = await render(FIRST, [payment(EXACT, { amount: 20 })], packet => {
    packet.syncEvidence.find(row => row.id === 'travelvisa').syncEvidence = 'failed';
  });
  const line = page.credit.lines.find(row => row.id === 'travelvisa');
  assert.deepEqual([line.paidBack.amount, line.minimum.amount, line.stillToPayBack.amount], [20, 20, 0]);
  assert.ok(line.target.reasons.includes('new-charges-unavailable'));
  const row = waterfallCardRow(page.openWaterfall(), line.id);
  assert.match(plain(row), /\$20\s*\/\s*\$20/);
  assert.doesNotMatch(plain(row), /Minimum|Left|≥/);
  assert.doesNotMatch(row, /aria-label="Minimum paid"|wf-check/);
  assert.doesNotMatch(row, /Not yet known/);
  const partial = await render(FIRST, [payment(EXACT, { amount: 5 })], packet => {
    packet.syncEvidence.find(row => row.id === 'travelvisa').syncEvidence = 'failed';
  });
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
  assertTransferRepayment(page);
  // The purchase gives Cash Back a 71 target but no minimum due: since D3c its dropdown row is two dashes.
  assert.equal(cardFigure(page.openWaterfall(), purchase.atlasAccountId), '— / —');
});

test('an unpaired transfer and an unnoted card transfer stay unassigned', async () => {
  const cardDebit = { ...internalDebit, payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C' };
  for (const rows of [[internalDebit], [cardDebit]]) {
    const page = await render(FIRST, [payment(EXACT), ...rows]);
    assert.deepEqual(Array.from(page.credit.unconfirmedPayments, row => row.amount), rows.map(row => row.amount));
    const due = page.credit.lines.find(line => line.minimum.amount === 20);
    assert.ok(due.paidBack.reasons.includes('card-payment-destination-unconfirmed'));
    assert.equal(page.credit.totals.minimumsPaid.amount, 43);
  }
  // The incoming household credit names no card, so it is not a reversal beside the unassigned card debit.
  const page = await render(FIRST, [payment(EXACT), cardDebit, internalCredit]);
  assert.deepEqual(Array.from(page.credit.unconfirmedPayments, row => row.amount), [cardDebit.amount]);
  const due = page.credit.lines.find(line => line.minimum.amount === 20);
  assert.equal(due.stillToPayBack.amount, 0);
  assert.equal(page.credit.totals.minimumsPaid.amount, 43);
  assert.ok(!page.credit.totals.minimumsPaid.reasons.includes('payment-direction-unresolved'));
});

test('removing the household exclusion lets the outgoing transfer count as unassigned', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const file = path.join(__dirname, '..', 'public', 'forecast-card-period.js');
  const source = fs.readFileSync(file, 'utf8');
  const exclusion = 'if (primitives.unnotedHouseholdMovement?.(tx)) continue;';
  assert.ok(source.includes(exclusion));
  const read = fs.readFileSync;
  fs.readFileSync = function (target, ...rest) {
    return path.resolve(String(target)) === file ? source.replace(exclusion, '') : read.call(this, target, ...rest);
  };
  try {
    const page = await render(FIRST, [payment(EXACT), internalDebit, internalCredit]);
    assert.throws(() => assertTransferRepayment(page), assert.AssertionError);
    // The outgoing leg becomes an unassigned payment. The incoming leg names no card, so it still does not blank Credit.
    assert.deepEqual(Array.from(page.credit.unconfirmedPayments, row => row.amount), [250]);
    const due = page.credit.lines.find(line => line.minimum.amount === 20);
    assert.equal(due.paidBack.amount, 43);
    assert.equal(due.stillToPayBack.amount, 0);
    assert.equal(page.credit.totals.minimumsPaid.amount, 43);
    assert.ok(due.paidBack.reasons.includes('card-payment-destination-unconfirmed'));
    assert.ok(!page.credit.totals.minimumsPaid.reasons.includes('payment-direction-unresolved'));
  } finally {
    fs.readFileSync = read;
  }
});

test('a payment against a zero-target card is excluded from both sides of the Credit head (#2004)', async () => {
  const rows = [
    payment('card payment: TD Cash Back Visa', { amount: 19 }),
    { ...issuer, atlasAccountId: 'cashback', amount: -19 },
  ];
  for (const target of [25, 0]) {
    const page = await render(THIRD, rows, (_packet, plan) => {
      const travel = plan.obligations.find(item => item.debtId === 'travelvisa');
      if (target) travel.amount = target;
      else plan.obligations = plan.obligations.filter(item => item !== travel);
    });
    const { lines, totals } = page.credit;
    const quiet = lines.find(line => line.id === 'travelvisa');
    const older = lines.find(line => line.id === 'cashback');
    assert.deepEqual([quiet.paidBack.amount, quiet.target.amount, older.paidBack.amount, older.target.amount],
      [0, target, 19, 0]);
    assert.deepEqual([totals.paidBack.amount, totals.target.amount, totals.targetCovered.value],
      [0, target, false], 'the zero-target payment stays on its own row and out of the header');
    // The published header totals above stay as the controls: the zero-target card's $19 is outside the header set and an unknown target is a dash
    // (#1979, #2004/#2006). #2281 (b): the head prints the current-spending totals, withheld here, so it reads one dash (it read $0 / $target).
    headMatchesPublished(page.card, page.credit.totals); // a card whose spending is proved zero no longer withholds the combined line (#2307)
    assert.doesNotMatch(plain(page.card.split('stack-credit-exp')[0]), /\$19|\$25/);
    const barWidth = page.card.match(/class="stack-credit-bar"[^>]*><i style="width:([\d.]+)%"/)[1];
    assert.equal(Number(barWidth), 0);
  }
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
  // #2281 (b): the published totals above are the controls; the stack head prints the withheld current-spending totals as one dash (it read $0 / $20).
  headMatchesPublished(page.card, page.credit.totals); // a card whose spending is proved zero no longer withholds the combined line (#2307)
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
  // #2281 (b): the sheet's Paid back row is the proved repayment of current spending (withheld here), so the paying-side 43 does not print there.
  assert.doesNotMatch(plain(page.sheet('cashback')), /Paid back [+$−]*43\b/);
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

test('OD-056 counts a named pending Bills payment once until posted or withdrawn (#1872)', async () => {
  const pending = payment(EXACT, { amount: 20, pending: true });
  const posted = payment(EXACT, { amount: 20, id: 'posted' });
  const first = await render(FIRST, [pending]);
  // OD-088: Paid back includes the pending 20, and the minimum stays not yet paid.
  checkPayment(first, 20, 'estimated', undefined, 'travelvisa', false);
  assert.equal(first.credit.lines.find(line => line.id === 'travelvisa').minimumCovered.trust, 'estimated');
  checkPayment(await render(THIRD, [posted]), 20, 'calculated');
  checkPayment(await render(THIRD, [
    { ...pending, pendingPostedDuplicate: true }, { ...posted, pendingPostedDuplicate: true },
  ]), 20, 'calculated');
  checkPayment(await render(THIRD, []), 0, 'estimated', undefined, 'travelvisa', false, 0);
});

test('the named pending debit itself proves the payer was observed without a cash sync', async () => {
  const pending = payment(EXACT, { amount: 20, pending: true });
  const page = await render(FIRST, [pending], packet => {
    packet.syncEvidence = packet.syncEvidence.filter(account => !['household-cash', 'household-reserve'].includes(account.role));
  });
  // OD-088: the pending debit proves the payer was observed, and it does not cover the minimum.
  checkPayment(page, 20, 'estimated', undefined, 'travelvisa', false);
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
  checkPayment(page, 0, 'estimated', 'no-confirmed-paying-side-payments');
  assert.doesNotMatch(page.sheet('travelvisa'), /data-stack-unconfirmed-payments/);
});

test('a saved destination without the note-strength field counts with estimated provenance', async () => {
  const page = await render(FIRST, [payment(EXACT)], packet => {
    const row = packet.transactions[0];
    assert.equal(row.cardPaymentNoteDestination, 'travelvisa');
    assert.ok(!Object.hasOwn(row, 'notes'));
    delete row.cardPaymentNoteByAmount;
  });
  checkPayment(page, 43, 'estimated', 'card-payment-note-provenance-unconfirmed');
  assert.doesNotMatch(page.sheet('travelvisa'), /data-stack-unconfirmed-payments/);
});

test('a named reserve debit pays the minimum even with no issuer sync evidence', async () => {
  const reserve = payment(EXACT, { atlasAccountId: 'savings', accountRole: 'household-reserve' });
  const page = await render(FIRST, [reserve], packet => {
    // The reserve payment itself supplies the payer evidence. Neither the Bills sync nor the issuer sync can help.
    packet.syncEvidence = packet.syncEvidence.filter(account => account.id !== 'travelvisa' && account.id !== 'chequing-a');
  });
  checkPayment(page, 43, 'calculated');
  assert.doesNotMatch(page.sheet('travelvisa'), /data-stack-unconfirmed-payments/);
});

test('a manual-statement card receives its named payment from the payer alone', async () => {
  const data = world(FIRST, [payment('card payment: Triangle Mastercard')]);
  const packet = data.liveOverlay.currentPeriodActuals;
  packet.syncEvidence = packet.syncEvidence.filter(account => account.id !== 'triangle');
  data.plan.obligations.find(item => item.debtId === 'travelvisa').debtId = 'triangle';

  const page = await renderWorld(data);
  const movements = Forecast.cardPeriodMovements(data.plan, data.debts, FIRST, page.period, data.liveOverlay);
  const manual = movements.cards.find(card => card.id === 'triangle');
  assert.equal(manual.manualStatement, true);
  assert.deepEqual(manual.posted, []);
  assert.deepEqual(manual.pending, []);
  checkPayment(page, 43, 'calculated', null, 'triangle');
  assert.equal(page.credit.lines.find(card => card.id === 'travelvisa').paidBack.amount, 0);
});

function checkWithheld(page, reason) {
  const line = page.credit.lines.find(item => item.id === 'travelvisa');
  for (const figure of [line.paidToward, line.paidBack, page.credit.totals.minimumsPaid]) {
    assert.equal(figure.amount, null);
    assert.equal(figure.trust, 'unavailable');
  }
  assert.ok(line.paidBack.reasons.includes(reason));
  assert.equal(line.minimumCovered.value, 'unknown');
  // #2281 (b): the head prints the current-spending totals (withheld here: one dash). The published paid back stays withheld and the published
  // target still reconciles with the lines, as the head used to print them ("— / $target").
  headMatchesPublished(page.card, page.credit.totals);
  assert.equal(page.credit.totals.paidBack.amount, null);
  assert.equal(page.credit.totals.target.amount, sumOf(page.credit, 'target'));
}

test('a named reversal withholds the affected payment and its minimum coverage', async () => {
  const page = await render(THIRD, [
    payment(EXACT), payment(EXACT, { id: 'reversal', date: THIRD, amount: -43 }),
    payment('card payment: TD Cash Back Visa', { id: 'unrelated', amount: 11 }),
  ]);
  checkWithheld(page, 'payment-direction-unresolved');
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

test('an unidentified reversal withholds the due card checks, coverage bar and remaining amount', async () => {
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
  // #2281 (b): the row prints the proved repayment of current spending (withheld here: a dash named "not available"), not the paying-side 43,
  // which stays published on the line (asserted above for the reversal case).
  // Owner, 2026-12-10: this card's spending is proved zero, so it has no pair at all: its right side is its published minimum (the
  // plan's, unaffected by the unidentified return, which withholds only the paid state shown nowhere on the row).
  assert.match(row, /<span class="stack-credit-mn">Minimum \$20<\/span>/);
  assert.doesNotMatch(row, /\$43|aria-label="Paid back|stack-credit-x/);
  assert.doesNotMatch(row, /aria-label="Minimum covered|is-good|stack-credit-tick is-on/);
  assert.match(page.card, /class="stack-credit-bar[^"]*"[^>]*><i style="width:0(?:\.0)?%"/);
  const sheet = page.sheet('travelvisa');
  assert.match(plain(sheet), /To the minimum — .*Target \$20\b/, 'the unidentified return withholds the paid part of the minimum (a dash); the plan\'s $20 stays as the target');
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

// Owner's rule: no explanations. A payment Atlas cannot give to one card is a plain "Card payment", whatever the reason, and a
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
      assert.equal(line.paidBack.amount, 0, 'the conflicting debit cannot pay ' + id);
      assert.notEqual(line.minimumCovered.value, true);
    }
    assert.equal(unconfirmedPayments.length, 1);
    assert.equal(unconfirmedPayments[0].date, FIRST);
    assert.equal(unconfirmedPayments[0].amount, 43);
    const shown = unconfirmedText(page);
    assert.match(shown, /· Card payment \$43\b/);
    assert.match(shown, /\$43(?:\.00)?\b/);
    const due = lines.find(item => item.id === 'travelvisa');
    assert.equal(due.paidBack.trust, 'estimated');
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

function creditLineHtml(page, id) {
  return page.card.split('<li>').find(item => item.includes('data-stack-sheet="card:' + id + '"'))?.split('</li>')[0] || '';
}

function assertMatchesWithoutRow(page, baseline) {
  // The page figures are created in the renderer sandbox. Compare their values, not the sandbox objects.
  assert.deepEqual(JSON.parse(JSON.stringify(publishedCredit(page))), JSON.parse(JSON.stringify(publishedCredit(baseline))));
  // The head as printed, whatever it reads (#2281 b: a dash while the current-spending totals are withheld).
  const printedHead = card => plain((/data-stack-credit-total[^>]*>([\s\S]*?)<\/span><\/span><span class="stack-credit-go"/.exec(card) || [, ''])[1]);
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
  // #2281 (b): the published totals still read 43 over 91; the stack head prints the withheld current-spending totals as one dash.
  assert.equal(credit.totals.paidBack.amount, 43);
  assert.equal(credit.totals.target.amount, 91);
  headMatchesPublished(page.card, page.credit.totals); // a card whose spending is proved zero no longer withholds the combined line (#2307)
  assert.equal(travel.minimumCovered.value, true);
  // Since D3c the dropdown rows are paid toward the planned repayment over the planned repayment itself:
  // Travel's 43 paid is capped at its 20 minimum. Cash Back's 71 is a target, not a minimum due, so it has
  // no planned repayment and its dropdown row is two dashes (its $0 / $71 still shows on the Credit stack).
  assert.equal(cardFigure(page.openWaterfall(), 'travelvisa'), '$20 / $20');
  assert.equal(cardFigure(page.openWaterfall(), 'cashback'), '— / —');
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
  // #2281 (b): the head prints the current-spending totals (withheld here: one dash). The published paid back stays withheld and the published
  // target still reconciles with the lines, as the head used to print them ("— / $target").
  headMatchesPublished(page.card, page.credit.totals);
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
  // #2281 (b): the head prints the current-spending totals (withheld here: one dash). The published paid back stays withheld and the published
  // target still reconciles with the lines, as the head used to print them ("— / $target").
  headMatchesPublished(page.card, page.credit.totals);
  assert.equal(page.credit.totals.paidBack.amount, null);
  assert.equal(page.credit.totals.target.amount, sumOf(page.credit, 'target'));
  for (const id of ['travelvisa', 'cashback']) {
    const row = waterfallCardRow(page.openWaterfall(), id);
    assert.match(row, /data-unpublished="true"/);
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
