'use strict';
// Invented ledger rows through the served document, Forecast and the Stack renderer.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { runForecastSource } = require('./lib/engine-scripts');
const Live = require('../scripts/live-plan');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const { loadStackPage } = require('./lib/budget-page-harness');

const cardId = 'travelvisa';
const grocery = ['card', 80, null, 'purchase'];
const candidate = (label, extra = {}) => ['card', 37, null, 'purchase', {
  payee: 'Invented merchant', category_name: label, ...extra,
}];

async function render(rows, { Forecast, kindHint, editObservation, paymentAmount = 25, periodStart, mutateView } = {}) {
  const x = world([grocery, ...rows, ['bills', paymentAmount, null, 'cash', { notes: 'card payment: Travel Visa' }]], {
    edit(x) {
      x.data.plan.budget.excluded = [{ from: 'Invented business' }];
      for (const account of x.payload.accounts) account.last_fetch = x.asOf + 'T17:00:00Z';
      editObservation?.(x.payload, x.data);
    },
  });
  const { data } = Live.fromObservation(x);
  const { transactions } = data.liveOverlay.currentPeriodActuals;
  if (kindHint) transactions.find(tx => tx.displayedPayee === 'Invented merchant').kindHint = kindHint;
  const page = await loadStackPage({ data, Forecast });
  assert.equal(page.status(), 'rendered');
  if (periodStart) assert.equal(page.selectPeriod(periodStart), periodStart);
  const ctx = page.context();
  const { stackSummary, role, householdBudget } = ctx.recommendation.payPeriodViews.find(view => view.start === page.selectedKey());
  if (mutateView) mutateView(ctx.recommendation.payPeriodViews.find(view => view.start === page.selectedKey()));
  const credit = page.blockHtml('credit');
  const waterfall = page.sandbox.StackWaterfall.html(ctx, { creditOpen: true });
  return {
    summary: stackSummary,
    householdBudget,
    role,
    transactions,
    line: stackSummary.credit.lines.find(line => line.id === cardId),
    sheet: page.sandbox.StackSheet.html(ctx, `card:${cardId}`),
    credit,
    equation: waterfall,
    tile: credit.match(/<li><button[^>]*data-stack-sheet="card:travelvisa"[\s\S]*?<\/li>/)[0],
    waterfall: waterfall.match(/<li[^>]*data-debt-id="travelvisa"[\s\S]*?<\/li>/)?.[0],
  };
}

function assertChargesWithheld({ line, sheet, tile }) {
  assert.equal(line.spent.amount, null);
  assert.equal(line.targetCovered.value, 'unknown');
  assert.equal(line.targetCovered.trust, 'unavailable');
  assert.ok(line.targetCovered.reasons.includes('new-charges-unavailable'));
  assert.doesNotMatch(tile, /stack-credit-x is-good/);
  assert.match(sheet, /<dt>Spent<\/dt><dd[^>]*><span[^>]*aria-label="not available">—/);
  assert.doesNotMatch(sheet, /<dt>(?:Target|To the minimum|Repayment coverage)<\/dt>/);
}

function assertUnknownRepayment(page) {
  assertChargesWithheld(page);
  assert.equal(page.line.stillToPayBack.amount, null);
  assert.equal(page.line.stillToPayBack.trust, 'unavailable');
  assert.ok(page.line.stillToPayBack.reasons.includes('new-charges-unavailable'));
  assert.match(page.sheet, /<dt>Still owing<\/dt><dd[^>]*><span[^>]*aria-label="not available">—/);
}

function assertPublishedRemainder(page, amount) {
  assertChargesWithheld(page);
  assert.equal(page.line.stillToPayBack.amount, amount);
  assert.equal(page.line.stillToPayBack.trust, 'estimated');
  assert.deepEqual(Array.from(page.line.stillToPayBack.reasons), []);
  assert.equal(page.summary.creditBreakdown.rows.find(row => row.debtId === cardId).amount, amount);
  // The visible pair has its own evidence basis. The engine's bounded
  // remainder may include an amount beyond proved current spending.
  assert.doesNotMatch(page.waterfall || '', /Left|creditBreakdown\.rows/);
  assert.doesNotMatch(page.sheet, /Not yet known|At least|As of/i);
}

function assertPaidMinimum({ summary, line, sheet, tile, credit, waterfall }, paid, target = 25, shownPaid = String(paid)) {
  const paidText = shownPaid.replace('.', '[.]');
  assert.equal(line.minimumCovered.value, true);
  assert.doesNotMatch(tile, /stack-credit-tick|Minimum covered/, 'the row prints no check mark');
  // #2281 (b): the row reads proved repayment of current spending over spent. This card's uncategorised charges leave its spending unconfirmed
  // and no payment is proved against any purchase, so both are withheld: the row reads a dash over a dash (it read +$paid / $target before).
  assert.equal(tile.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(), 'Invented travelvisa $517 — / —', 'the row reads a dash over a dash (the card\'s balance sits under its name, owner 2026-12-10)');
  assert.doesNotMatch(tile, new RegExp(`\\$${paidText}|\\$${target}`), 'the old paid back and target do not print on the row');
  assert.equal(line.minimumPaid.amount, 25, 'the minimum is still covered in Forecast');
  assert.doesNotMatch(sheet, /<dt>To the minimum<\/dt>|✓/);
  assert.equal(summary.credit.totals.minimumsDueCount, 1);
  assert.equal(summary.credit.totals.minimumsCoveredCount, 1);
  // OD-052 (BUILD 7): the head and its bar are total paid back over total target, here this card's (the only one with
  // something to pay back): full only when the target is paid back, not when the minimum is.
  const { paidBack, target: total } = summary.credit.totals;
  assert.equal(Math.round(paidBack.amount), paid);
  assert.equal(Math.round(total.amount), target);
  assert.equal(total.amount, line.target.amount, 'the head target is this card\'s target');
  // The head prints the two current-spending totals, withheld here: one pair of dashes and an empty bar.
  assert.equal(summary.credit.totals.currentRepaid.amount, null);
  assert.equal(summary.credit.totals.currentSpent.amount, null);
  assert.match(credit, /data-stack-credit-total data-unpublished>— \/ —</);
  assert.match(credit, /stack-credit-bar"[^>]*><i style="width:0%">/);
  assert.doesNotMatch(credit.split('stack-credit-exp')[0].replace(/<[^>]+>/g, ' '), new RegExp(`\\$${paidText}|\\$${target}`));
  assert.doesNotMatch(waterfall || '', /wf-check|Minimum paid|✓/, 'the dropdown prints no check mark');
}

function assertUnknownRemainderWithPaidMinimum({ summary, waterfall }) {
  assert.equal(summary.creditBreakdown.rows.find(row => row.debtId === cardId).amount, null);
  assert.equal(waterfall, undefined, 'a covered minimum and no supported spending pair produce no dropdown line');
}

function assertZeroRemainderWithPaidMinimum({ summary, line, waterfall }) {
  assert.equal(line.stillToPayBack.amount, 0);
  assert.equal(summary.creditBreakdown.rows.find(row => row.debtId === cardId).amount, 0);
  assert.equal(waterfall, undefined, 'a paid minimum with no other supported amount leaves no dropdown line');
}

// An unknown remainder stays unavailable in Forecast and cannot manufacture a $0 in the sheet or dropdown.
function assertUnknownStillOwing({ line, sheet, summary, waterfall }) {
  assert.equal(line.stillToPayBack.amount, null);
  assert.match(sheet, /<dt>Still owing<\/dt><dd[^>]*><span[^>]*aria-label="not available">—/, 'the sheet withholds the unknown amount');
  const row = summary.creditBreakdown.rows.find(r => r.debtId === cardId);
  assert.ok(row, 'the card keeps its row in the dropdown');
  assert.equal(row.amount, null, 'the dropdown row reads the same unknown amount');
  assert.equal(waterfall, undefined, 'with no supported owed pair, the dropdown prints no false zero');
}

function assertCharge({ summary, line, sheet, tile }, inOther = true, held = false) {
  assert.match(sheet, /<dt>Spent<\/dt><dd[^>]*>\$117<\/dd>/, 'the card sheet shows both charges');
  assert.match(sheet, /<dt>Paid back<\/dt><dd[^>]*>\$25<\/dd>/, 'the posted repayment counts once toward spending');
  assert.match(sheet, /<dt>Still owing<\/dt><dd[^>]*>\$92<\/dd>/, '117 spent minus 25 repaid');
  assert.match(tile, /class="stack-credit-of"[^>]*> \/ \$117<\/i>/, 'the card row shows the full target');
  assert.equal(line.spent.amount, 117);
  assert.equal(line.spent.trust, 'estimated');
  assert.ok(line.spent.reasons.includes('charge-category-unconfirmed'));
  assert.equal(line.target.amount, 117);
  assert.equal(line.target.trust, 'estimated');
  assert.ok(line.target.reasons.includes('charge-category-unconfirmed'));
  assert.equal(line.paidBack.amount, 25);
  assert.equal(line.targetCovered.value, false);
  assert.doesNotMatch(tile, /stack-credit-x is-good/);
  // By hand: the $80 groceries are in the $150 grocery hold. The $37 is
  // held once in Other for unassigned purchases or once in Credit for business.
  assert.equal(line.deduction.alreadyCounted, inOther ? 117 : 80);
  assert.equal(line.deduction.countedOffset, inOther ? 117 : 80);
  assert.equal(line.deduction.beyondNetted, 0);
  assert.equal(line.deduction.amount, inOther ? 0 : 37);
  assert.equal(summary.surplus.terms.credit, inOther ? 0 : 37);
  assert.equal(summary.surplus.terms.household, inOther ? 187 : 150);
  // #1980: a pending twin of a posted purchase holds the card coverage. If the two were separate purchases the surplus
  // would be lower than 813, so no surplus amount is published; every term above still reads as before.
  if (held) {
    assert.equal(summary.surplus.amount, null, 'a pending twin holds the card coverage: no surplus amount');
    assert.equal(summary.surplus.trust, 'unavailable');
  } else assert.equal(summary.surplus.amount, 813, 'invented income $1,000 less the $150 grocery hold and one $37 charge');
}

function withOldChargeWithhold(swap = ['if (row.chargeCategoryUnconfirmed) {', 'if (false) {']) {
  const read = file => fs.readFileSync(path.join(__dirname, '..', 'public', file), 'utf8');
  const context = vm.createContext({ console });
  context.window = context;
  vm.runInContext(read('display-name.js'), context);
  const source = read('forecast-card-period.js');
  const mutant = source.replace(swap[0], swap[1]);
  assert.notEqual(mutant, source, 'the mutant changes the card publication');
  vm.runInContext(mutant, context);
  runForecastSource(read('forecast.js'), context);
  return context.Forecast;
}

(async () => {
  assertCharge(await render([candidate(null)]));
  assertCharge(await render([candidate('Invented business')]), false);
  assertCharge(await render([candidate('Invented unmapped category')]));

  // The served packet still has both IDs. Forecast's existing pairing removes
  // the pending copy from Spent and the Other spending hold.
  const pending = candidate(null, { is_pending: true });
  const pendingOnly = await render([pending]);
  // #2005: an unsorted pending purchase holds its own Credit line only.
  // The confirmed groceries and existing cautious Other deduction survive.
  assert.equal(pendingOnly.line.cardActivityHold, true);
  assert.equal(pendingOnly.line.cardActivityAsOf, undefined, 'there is no prior card picture');
  for (const field of ['spent', 'target', 'minimum', 'stillToPayBack']) {
    assert.equal(pendingOnly.line[field].amount, null, field + ' stays unavailable, never a false zero');
  }
  assert.equal(pendingOnly.line.targetCovered.value, 'unknown');
  assert.match(pendingOnly.tile, /class="stack-credit-of"> \/ <span[^>]*aria-label="not available"/i);
  assert.match(pendingOnly.sheet, /Purchases to confirm/);
  assert.equal(pendingOnly.waterfall, undefined, 'an unproved target is not a payable dropdown line');
  assert.match(pendingOnly.equation, /data-source="stackSummary\.surplus\.terms\.credit">\$0</);
  assert.equal(pendingOnly.householdBudget.find(row => row.id === 'groceries').spent, 80,
    'the card hold does not blank the independently known Budget category');
  assert.equal(pendingOnly.summary.surplus.terms.household, 187,
    'the unclassified amount still stays in the cautious cash deduction once');
  assert.equal(pendingOnly.summary.surplus.terms.credit, 0);
  assert.equal(pendingOnly.summary.surplus.amount, 813);
  const pair = await render([pending, candidate(null)]);
  const copies = pair.transactions.filter(tx => tx.displayedPayee === 'Invented merchant');
  assert.equal(new Set(copies.map(tx => tx.id)).size, 2, 'both distinct provider IDs reach Forecast');
  assert.equal(copies.filter(tx => tx.pending).length, 1);
  assertCharge(pair, true, true);
  assert.ok(!pair.line.spent.reasons.includes('includes-pending'), 'the pending copy adds nothing');

  // A native payment receipt is a credit and stays out of new charges.
  const payment = await render([candidate(null), ['card', -25, null, 'credit', { kind: 'payment' }]]);
  assertCharge(payment);
  assert.equal(payment.line.paid.amount, 25);
  // An unidentified credit retains the existing fail-closed refund treatment.
  const refund = await render([candidate(null), ['card', -12, null, 'refund', { kind: 'refund' }]]);
  assert.equal(refund.line.spent.amount, null);
  assert.ok(refund.line.spent.reasons.includes('card-credit-purpose-unconfirmed'));
  assertChargesWithheld(refund);
  assert.equal(refund.line.stillToPayBack.amount, 0);

  for (const [scenario, reason, editObservation] of [
    ['stale coverage', 'posted-coverage-incomplete', payload => {
      payload.transactionWindow.endDate = '2026-09-19';
      payload.transactions.forEach(tx => { tx.date = '2026-09-19'; });
      payload.accounts[3].last_fetch = '2026-09-19T17:00:00Z';
    }],
    ['manual balance update', 'account-transaction-evidence-unavailable', payload => {
      // A fresh balance date alone provides no evidence that the ledger synced.
      delete payload.accounts[3].last_fetch;
    }],
  ]) {
    const page = await render([candidate(null)], { editObservation });
    const { line, tile } = page;
    assert.equal(line.spent.amount, null, scenario);
    assert.equal(line.spent.trust, 'unavailable', scenario);
    assert.ok(line.spent.reasons.includes(reason), `${scenario}: ${line.spent.reasons.join(', ')}`);
    if (scenario === 'manual balance update') {
      assertChargesWithheld(page);
      assert.equal(line.paidBack.amount, 25, 'the Bills payment remains visible');
      assertPaidMinimum(page, 25);
      assertZeroRemainderWithPaidMinimum(page);
    } else {
      assertUnknownRepayment(page);
      assert.doesNotMatch(tile, /stack-credit-tick is-on/, 'the stale coverage leaves the payment unconfirmed too');
    }
  }

  for (const [row, options] of [
    [candidate('Transfer')],
    [candidate(null), { kindHint: 'refund' }],
    [candidate(null, { is_income: true })],
  ]) {
    const page = await render([row], options);
    const { line } = page;
    assert.equal(line.spent.amount, null);
    assert.ok(line.spent.reasons.includes('card-movement-unconfirmed'));
    assert.equal(line.paidBack.amount, 25);
    assert.equal(line.target.amount, 25, 'the known lower bound is still available');
    assert.equal(line.target.newCharges, null);
    assertChargesWithheld(page);
    assertPaidMinimum(page, 25);
    assertZeroRemainderWithPaidMinimum(page);
  }

  function useOverLimitCard(payload, data) {
    payload.accounts[3].credit_limit = 400;
    data.debts.find(debt => debt.id === cardId).limit = 400;
  }
  const aboveMinimum = await render([candidate('Transfer')], { paymentAmount: 41, editObservation: useOverLimitCard });
  assert.equal(aboveMinimum.line.target.amount, 117, 'the over-limit lower bound stays available to Forecast');
  assertPublishedRemainder(aboveMinimum, 76);
  assertPaidMinimum(aboveMinimum, 41, 117);
  assert.doesNotMatch(aboveMinimum.sheet, /<dt>Target<\/dt>/, 'the target is not a spending figure');
  // The published target (117) is the published remainder (76) plus what was paid back (41), by hand. #2281 (b): the row no longer prints it
  // (it prints spent, a dash here), so the identity is asserted on the published figures, and the row is checked to carry no 117.
  const publishedRemainder = aboveMinimum.line.stillToPayBack.amount;
  assert.equal(aboveMinimum.line.target.amount, publishedRemainder + aboveMinimum.line.paidBack.amount,
    'the published target uses the same basis as the published remainder on an over-limit card');
  assert.doesNotMatch(aboveMinimum.tile, /\$117/, 'the Credit row does not print the target');

  const nearlyCovered = await render([candidate('Transfer')], { paymentAmount: 116.60, editObservation: useOverLimitCard });
  assert.equal(nearlyCovered.line.paidBack.amount, 116.60);
  assertUnknownRepayment(nearlyCovered);
  assertPaidMinimum(nearlyCovered, 117, 117, '116.60');
  assertUnknownRemainderWithPaidMinimum(nearlyCovered);
  assertUnknownStillOwing(nearlyCovered);

  const belowMinimum = await render([candidate('Transfer')], { paymentAmount: 12 });
  assertPublishedRemainder(belowMinimum, 13);
  assert.equal(belowMinimum.line.minimumCovered.value, false);
  assert.doesNotMatch(belowMinimum.tile, /stack-credit-tick is-on/);
  // Forecast still publishes paid back 12 over target 25 (48% by hand); #2281 (b): the head no longer prints it, it prints the withheld
  // current-spending totals as a pair of dashes with an empty bar.
  assert.equal(belowMinimum.summary.credit.totals.paidBack.amount, 12);
  assert.equal(belowMinimum.summary.credit.totals.target.amount, 25);
  assert.match(belowMinimum.credit, /data-stack-credit-total data-unpublished>— \/ —</);
  assert.match(belowMinimum.credit, /stack-credit-bar"[^>]*><i style="width:0%">/);
  assert.match(belowMinimum.waterfall, />Minimum<\/small>/);
  assert.match(belowMinimum.waterfall, /minimumPaid\.amount">\$12<.*minimum\.amount">\$25</);

  const roundsToZero = await render([candidate('Transfer')], { paymentAmount: 24.51 });
  assert.equal(roundsToZero.line.paidBack.amount, 24.51);
  assert.equal(roundsToZero.line.target.amount, 25);
  assertUnknownRepayment(roundsToZero);
  assert.doesNotMatch(roundsToZero.waterfall || '', /Left/);
  assert.doesNotMatch(roundsToZero.waterfall || '', /Minimum paid|\$0\b/);
  const halfDollar = await render([candidate('Transfer')], { paymentAmount: 24.50 });
  assertPublishedRemainder(halfDollar, 0.50);

  const periodStart = '2026-10-02';
  const noFutureMinimum = await render([], { periodStart });
  assert.equal(noFutureMinimum.role, 'future');
  assert.equal(noFutureMinimum.line.target.amount, 0);
  assert.ok(noFutureMinimum.line.minimum.reasons.includes('no-minimum-due-in-period'));
  assertChargesWithheld(noFutureMinimum);
  // The target is only a lower bound of $0 (the stack prints a dash), so the amount still owing is unknown: no $0, no trust tag.
  assert.equal(noFutureMinimum.line.stillToPayBack.amount, null);
  assert.equal(noFutureMinimum.line.stillToPayBack.trust, 'unavailable');
  assertUnknownStillOwing(noFutureMinimum);
  // Its unknown remainder remains in Forecast; the dropdown requires an owing pair.
  assert.doesNotMatch(noFutureMinimum.tile, /stack-credit-tick is-on/);

  const futureMinimum = await render([], { periodStart, editObservation(_payload, data) {
    const [minimum] = data.plan.obligations;
    data.plan.obligations.push({ ...minimum, id: 'invented-future-minimum', date: '2026-10-05', amount: 32 });
  } });
  assert.equal(futureMinimum.role, 'future');
  assert.equal(futureMinimum.line.minimum.amount, 32);
  assertPublishedRemainder(futureMinimum, 32);
  assert.doesNotMatch(futureMinimum.waterfall, /Minimum paid/);
  assert.doesNotMatch(futureMinimum.tile, /stack-credit-tick is-on/);

  // Mutant: publish a $0 estimated remainder for the unknown-amount card. The dash assertions must fail.
  const falseZero = await render([], { periodStart, Forecast: withOldChargeWithhold(['const unknownZeroTarget = chargesUnavailable && targetCents === 0;', 'const unknownZeroTarget = false;']) });
  assert.equal(falseZero.line.stillToPayBack.amount, 0, 'the mutant publishes the false $0');
  assert.throws(() => assertUnknownStillOwing(falseZero));
  const falseZeroDropdown = await render([candidate('Transfer')], { paymentAmount: 116.60, editObservation: useOverLimitCard,
    Forecast: withOldChargeWithhold([
      `? { amount: null, trust: 'unavailable', reasons: coverageReasons }
        : { amount: remainderCents`,
      `? { amount: 0, trust: 'estimated', reasons: [] }
        : { amount: remainderCents`]) });
  assert.equal(falseZeroDropdown.line.stillToPayBack.amount, 0);
  assert.throws(() => assertUnknownStillOwing(falseZeroDropdown));

  // Mutant: the engine drops the unknown-amount card's breakdown entry. Its row assertions must fail.
  const dropped = await render([], { periodStart, mutateView: view => {
    view.stackSummary.creditBreakdown.rows = view.stackSummary.creditBreakdown.rows.filter(row => row.debtId !== cardId);
  } });
  assert.equal(dropped.waterfall, undefined, 'the unsupported amount has no visible dropdown line');
  assert.throws(() => assertUnknownStillOwing(dropped));

  const mutant = await render([candidate(null)], { Forecast: withOldChargeWithhold() });
  assert.throws(() => assertCharge(mutant), /the card sheet shows both charges/);
  assert.equal(mutant.line.spent.amount, null);
  assert.equal(mutant.line.target.amount, 25);
  console.log('Stack card charges, deduction, pending replacement, credit rows, coverage and old-withhold mutant passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
