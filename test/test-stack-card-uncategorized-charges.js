'use strict';
// Invented ledger rows through the served document, Forecast and the Stack renderer.
const assert = require('node:assert/strict');
const { pairInDollars } = require('./lib/whole-dollars');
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
    tile: credit.match(/<li><button[^>]*data-stack-sheet="card:travelvisa"[\s\S]*?<\/li>/)?.[0],
    waterfall: waterfall.match(/<li[^>]*data-debt-id="travelvisa"[\s\S]*?<\/li>/)?.[0],
  };
}

// What is printed, "paid / total" (amendments 3.6 and 3.8): paid = the known payments, total = the larger of the known purchases and the
// minimum due, nothing known = $0. No other card here has activity, so the head, this card's row and its dropdown row all print one pair.
const plain = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const pairAt = (html, where) => {
  assert.ok(html, where + ' is printed');
  const found = /(?:\$[\d,.]+|—) \/ (?:\$[\d,.]+|—)$/.exec(plain(html));
  assert.ok(found, where + ' ends in one pair: ' + plain(html));
  return found[0];
};
const headOf = page => pairAt((/data-stack-credit-total[^>]*>([\s\S]*?)<span class="stack-credit-go"/.exec(page.credit) || [])[1], 'the head');
function assertPair(page, pair) {
  assertHeadAndDropdown(page, pair);
  assert.equal(pairAt(page.tile, 'the card row'), pair, 'the card row');
}
function assertHeadAndDropdown(page, pair) {
  assert.equal(headOf(page), pairInDollars(pair), 'the head');
  // The bar is the ratio of that head (OD-052), full at most.
  const [paid, total] = pair.split(' / ').map(side => Number(side.replace(/[$,]/g, '')));
  assert.equal(Number(/stack-credit-bar"[^>]*><i style="width:([\d.]+)%">/.exec(page.credit)[1]), total ? Number((Math.min(1, paid / total) * 100).toFixed(1)) : 0, 'the bar follows the head');
  assert.equal(pairAt(page.waterfall, 'the dropdown row'), pairInDollars(pair), 'the dropdown row');
  assert.doesNotMatch(page.waterfall, /Left|Minimum|wf-check|✓|creditBreakdown[.]rows/, 'the dropdown prints a name and a pair, no other word');
  assert.doesNotMatch(page.tile, /stack-credit-tick|Minimum covered|stack-credit-x is-good/, 'the row prints no check mark');
}
const sheetOf = ({ sheet }) => Object.fromEntries([...sheet.matchAll(/<dt>([^<]*)<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/g)].map(m => [m[1], plain(m[2])]));
function assertSheet(page, figures) {
  const shown = sheetOf(page);
  for (const [name, value] of Object.entries(figures)) assert.equal(shown[name], value, 'the sheet: ' + name);
  assert.doesNotMatch(page.sheet, /Target|To the minimum|Repayment coverage|Not yet known|✓/, 'the sheet keeps none of its old lines');
}

// `spent` is what the sheet prints for Spent: the purchases that are known, without an unclear row beside them, and a dash when none can be told.
function assertChargesWithheld(page, spent = '—') {
  const { line } = page;
  assert.equal(line.spent.amount, null);
  assert.equal(line.targetCovered.value, 'unknown');
  assert.equal(line.targetCovered.trust, 'unavailable');
  assert.ok(line.targetCovered.reasons.includes('new-charges-unavailable'));
  assertSheet(page, { Spent: spent });
}

function assertUnknownRepayment(page, spent = '$80') {
  assertChargesWithheld(page, spent);
  assertUnknownStillOwing(page);
  assert.equal(page.line.stillToPayBack.trust, 'unavailable');
  assert.ok(page.line.stillToPayBack.reasons.includes('new-charges-unavailable'));
}

function assertPublishedRemainder(page, amount, displayed, spent = '$80') {
  assertChargesWithheld(page, spent);
  assert.equal(page.line.stillToPayBack.amount, amount);
  assert.equal(page.line.stillToPayBack.trust, 'estimated');
  assert.deepEqual(Array.from(page.line.stillToPayBack.reasons), []);
  assert.equal(page.summary.creditBreakdown.rows.find(row => row.debtId === cardId).amount, amount);
  assert.doesNotMatch(page.waterfall + page.sheet, /Not yet known|At least|As of/i);
}

function assertPaidMinimum({ summary, line, tile }, paid, target = 25) {
  assert.match(plain(tile), /^Invented travelvisa \$517 /, 'the card\'s balance sits under its name (owner, 2026-12-10): 400 + 80 + 37');
  assert.equal(line.minimumCovered.value, true);
  assert.equal(summary.credit.totals.minimumsDueCount, 1);
  assert.equal(summary.credit.totals.minimumsCoveredCount, 1);
  // OD-052 (BUILD 7): the published totals are this card's, the only one with something to pay back.
  const { paidBack, target: total } = summary.credit.totals;
  assert.equal(paidBack.amount, paid);
  assert.equal(total.amount, target);
  assert.equal(total.amount, line.target.amount, 'the published target total is this card\'s target');
  // The proved repayment of current spending is withheld; the head and its bar read the sum of the rows (assertPair).
  assert.equal(summary.credit.totals.currentRepaid.amount, null);
  assert.equal(summary.credit.totals.currentSpent.amount, null);
}

// One published stillToPayBack feeds the stack's sheet and the dropdown: an unknown amount is a dash or absent, never $0.
function assertUnknownStillOwing(page) {
  const { line, summary, waterfall } = page;
  assert.equal(line.stillToPayBack.amount, null, 'the amount still owing is unknown');
  assertSheet(page, { 'Still owing': '—' });
  const row = summary.creditBreakdown.rows.find(r => r.debtId === cardId);
  assert.ok(row, 'the card keeps its row in the breakdown');
  assert.equal(row.amount, null, 'the breakdown row reads the same unknown amount');
  assert.ok(waterfall, 'the dropdown lists the card');
  assert.doesNotMatch(waterfall, /Left/, 'the dropdown prints no remainder at all, so never a $0 one');
}

// 80 groceries + the 37 charge = 117 bought, 25 paid, 117 - 25 = 92 owing. A second, unlinked 37 makes it 154 and 129.
function assertCharge(page, { business = false, spent = 117 } = {}) {
  const { summary, line } = page;
  assertPair(page, '$25 / $' + spent);
  assertSheet(page, { Spent: '$' + spent, 'Paid back': '$25', 'Still owing': '$' + (spent - 25) });
  assert.equal(line.spent.amount, spent);
  assert.equal(line.spent.trust, 'estimated');
  assert.ok(line.spent.reasons.includes('charge-category-unconfirmed'));
  assert.equal(line.target.amount, spent);
  assert.equal(line.target.trust, 'estimated');
  assert.ok(line.target.reasons.includes('charge-category-unconfirmed'));
  assert.equal(line.paidBack.amount, 25);
  assert.equal(line.stillToPayBack.amount, spent - 25);
  assert.equal(line.targetCovered.value, false);
  // By hand: Budget is one pot, the larger of the 150 allowance and what was spent (amendment 3.7). The business 37 is not in it, so it
  // comes off once in Credit; an unassigned one is in it.
  const counted = business ? 80 : spent, household = Math.max(150, counted), credit = spent - counted;
  assert.equal(line.deduction.alreadyCounted, counted);
  assert.equal(line.deduction.countedOffset, counted);
  assert.equal(line.deduction.beyondNetted, 0);
  assert.equal(line.deduction.amount, credit);
  assert.equal(summary.surplus.terms.credit, credit);
  assert.equal(summary.surplus.terms.household, household);
  assert.equal(summary.surplus.amount, 1000 - household - credit, 'income 1000 less Budget and Credit');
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
  assertCharge(await render([candidate(null)])); // 1000 - 150 = 850
  assertCharge(await render([candidate('Invented business')]), { business: true }); // 1000 - 150 - 37 = 813
  assertCharge(await render([candidate('Invented unmapped category')]));

  // A pending purchase counts once, right away: the same figures as a posted one.
  const pending = candidate(null, { is_pending: true });
  const pendingOnly = await render([pending]);
  assertCharge(pendingOnly);
  assert.ok(pendingOnly.line.spent.reasons.includes('includes-pending'));
  assert.equal(pendingOnly.householdBudget.find(row => row.id === 'groceries').spent, 80, 'the independently known Budget category stays');
  // A pending copy beside a posted look-alike, with no link between them, may be a second purchase: both count (amendment 3.3, decision 2:
  // low, never high). 80 + 37 + 37 = 154, above the 150 allowance, so Budget takes 154 and Surplus is 1000 - 154 = 846.
  const pair = await render([pending, candidate(null)]);
  const copies = pair.transactions.filter(tx => tx.displayedPayee === 'Invented merchant');
  assert.equal(new Set(copies.map(tx => tx.id)).size, 2, 'both distinct provider IDs reach Forecast');
  assert.equal(copies.filter(tx => tx.pending).length, 1);
  assertCharge(pair, { spent: 154 });
  assert.ok(pair.line.spent.reasons.includes('includes-pending'), 'the pending copy is counted, and said to be');

  // A native payment receipt is a credit and stays out of new charges.
  const payment = await render([candidate(null), ['card', -25, null, 'credit', { kind: 'payment' }]]);
  assertCharge(payment);
  assert.equal(payment.line.paid.amount, 25);
  // An unidentified credit retains the existing fail-closed refund treatment.
  const refund = await render([candidate(null), ['card', -12, null, 'refund', { kind: 'refund' }]]);
  assert.equal(refund.line.spent.amount, null);
  assert.ok(refund.line.spent.reasons.includes('card-credit-purpose-unconfirmed'));
  // Canonical same-card return: 12 is proved for the 80 grocery purchase, not the separate uncategorized 37.
  // Budget groceries 68, known display 68 + 37 = 105, paid 25, still owing 80. The incumbent financial target remains unknown.
  const returned = refund.transactions.find(row => row.amount === -12);
  const original = refund.transactions.find(row => row.amount === 80);
  assert.deepEqual(returned.moneyBackFrom, [String(original.id)], 'the canonical observer names this purchase alone');
  assert.equal(refund.householdBudget.find(row => row.id === 'groceries').spent, 68);
  assert.equal(refund.line.activity.displayRefunds.length, 1);
  assert.equal(refund.line.activity.displayRefunds[0].amount, -12);
  assert.ok(refund.line.activity.charges.some(row => row.amount === 37), 'unrelated uncategorized charge remains counted');
  assertChargesWithheld(refund, '$105');
  assert.equal(refund.line.target.newCharges, null);
  assertPair(refund, '$25 / $105');
  assertSheet(refund, { 'Paid back': '$25', 'Still owing': '$80' });
  assert.equal(refund.summary.surplus.amount, 850);
  // Different shop: same category and amount are not a proved purchase match. Keep the whole known 117 and 92 owing.
  const unproved = await render([candidate(null), ['card', -12, null, 'refund', { kind: 'refund', payee: 'Invented different shop' }]]);
  assert.ok(!unproved.line.activity.displayRefunds?.length);
  assertChargesWithheld(unproved, '$117');
  assertPair(unproved, '$25 / $117');
  assertSheet(unproved, { 'Paid back': '$25', 'Still owing': '$92' });
  assert.equal(unproved.summary.surplus.amount, 850);
  // The 25 paid equals the lower bound of 25, which does not prove nothing is left.
  assert.equal(refund.line.stillToPayBack.amount, null);
  assert.ok(refund.line.stillToPayBack.reasons.includes('new-charges-unavailable'));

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
    const { line } = page;
    assert.equal(line.spent.amount, null, scenario);
    assert.equal(line.spent.trust, 'unavailable', scenario);
    assert.ok(line.spent.reasons.includes(reason), `${scenario}: ${line.spent.reasons.join(', ')}`);
    if (scenario === 'manual balance update') {
      assertChargesWithheld(page);
      assert.equal(line.paidBack.amount, 25, 'the Bills payment remains visible');
      assertPaidMinimum(page, 25);
      // No evidence that the card's ledger synced: only the 25 minimum and the 25 paid are known.
      assertPair(page, '$25 / $25');
      assertSheet(page, { 'Paid back': '$25' });
      assertUnknownStillOwing(page);
      assert.equal(page.summary.surplus.amount, 850, '1000 - 150: the known 117 is inside Budget');
    } else {
      assertUnknownRepayment(page, '—');
      // The stale coverage leaves the payment unconfirmed too: nothing known paid, of the known 25 minimum.
      assertPair(page, '$0 / $25');
      assertSheet(page, { 'Paid back': '—' });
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
    assertChargesWithheld(page, '$80');
    assertPaidMinimum(page, 25);
    assertSheet(page, { 'Paid back': '$25' });
    assertUnknownStillOwing(page);
    // The 80 is inside the 150. The unclear 37 comes off beside it: 1000 - 150 - 37 = 813, low, never high.
    assert.equal(page.summary.surplus.amount, 813);
    // The known 80 stays on the row, and the unclear 37 stays out of it: the larger of the known purchases and the minimum (3.8).
    assertPair(page, '$25 / $80');
  }

  function useOverLimitCard(payload, data) {
    payload.accounts[3].credit_limit = 400;
    data.debts.find(debt => debt.id === cardId).limit = 400;
  }
  const aboveMinimum = await render([candidate('Transfer')], { paymentAmount: 41, editObservation: useOverLimitCard });
  assert.equal(aboveMinimum.line.target.amount, 117, 'the over-limit lower bound stays available to Forecast');
  assertPublishedRemainder(aboveMinimum, 76, 76);
  assertPaidMinimum(aboveMinimum, 41, 117);
  // The balance is 400 + 117, 117 over the 400 limit. 41 paid: 117 - 41 = 76 owing. The row is 41 paid of the 80 known to be bought (3.8).
  assertHeadAndDropdown(aboveMinimum, '$41 / $80');
  assertPair(aboveMinimum, '$41 / $80');
  assertSheet(aboveMinimum, { 'Paid back': '$41', 'Over the limit by': '$117', 'Still owing': '$76' });
  const publishedRemainder = aboveMinimum.line.stillToPayBack.amount;
  assert.equal(aboveMinimum.line.target.amount, publishedRemainder + aboveMinimum.line.paidBack.amount,
    'the published target uses the same basis as the published remainder on an over-limit card');
  assert.doesNotMatch(aboveMinimum.tile, /\$117/, 'the Credit row does not print the target');

  const nearlyCovered = await render([candidate('Transfer')], { paymentAmount: 116.60, editObservation: useOverLimitCard });
  assert.equal(nearlyCovered.line.paidBack.amount, 116.60);
  assertUnknownRepayment(nearlyCovered);
  assertPaidMinimum(nearlyCovered, 116.60, 117);
  assertPair(nearlyCovered, '$116.60 / $80');
  assertSheet(nearlyCovered, { 'Paid back': '$116.60' });

  const belowMinimum = await render([candidate('Transfer')], { paymentAmount: 12 });
  assertPublishedRemainder(belowMinimum, 13, 13);
  assert.equal(belowMinimum.line.minimumCovered.value, false);
  assertPair(belowMinimum, '$12 / $80');
  assertSheet(belowMinimum, { 'Paid back': '$12' });
  assert.equal(belowMinimum.summary.credit.totals.paidBack.amount, 12);
  assert.equal(belowMinimum.summary.credit.totals.target.amount, 25);

  const roundsToZero = await render([candidate('Transfer')], { paymentAmount: 24.51 });
  assert.equal(roundsToZero.line.paidBack.amount, 24.51);
  assert.equal(roundsToZero.line.target.amount, 25);
  assertUnknownRepayment(roundsToZero);
  assertPair(roundsToZero, '$24.51 / $80');
  const halfDollar = await render([candidate('Transfer')], { paymentAmount: 24.50 });
  assertPublishedRemainder(halfDollar, 0.50, 1);
  assertPair(halfDollar, '$24.50 / $80');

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
  // The card keeps its row: nothing is known for that period, so $0 of $0 (amendment 3.6).
  assertPair(noFutureMinimum, '$0 / $0');

  const futureMinimum = await render([], { periodStart, editObservation(_payload, data) {
    const [minimum] = data.plan.obligations;
    data.plan.obligations.push({ ...minimum, id: 'invented-future-minimum', date: '2026-10-05', amount: 32 });
  } });
  assert.equal(futureMinimum.role, 'future');
  assert.equal(futureMinimum.line.minimum.amount, 32);
  assertPublishedRemainder(futureMinimum, 32, 32, '—');
  assertPair(futureMinimum, '$0 / $32');
  assert.equal(futureMinimum.summary.surplus.amount, 818, '1000 - 150 - 32');

  // Mutant: publish a $0 estimated remainder for the unknown-amount card. The dash assertions must fail.
  const falseZero = await render([], { periodStart, Forecast: withOldChargeWithhold(['const remainderUnavailable = !zeroMinimumProved && (', 'const remainderUnavailable = false && (']) });
  assert.equal(falseZero.line.stillToPayBack.amount, 0, 'the mutant publishes the false $0');
  assert.throws(() => assertUnknownStillOwing(falseZero), /the amount still owing is unknown/);
  const falseZeroDropdown = await render([candidate('Transfer')], { paymentAmount: 116.60, editObservation: useOverLimitCard,
    Forecast: withOldChargeWithhold([
      `? { amount: null, trust: 'unavailable', reasons: coverageReasons }
        : { amount: remainderCents`,
      `? { amount: 0, trust: 'estimated', reasons: [] }
        : { amount: remainderCents`]) });
  assert.equal(falseZeroDropdown.line.stillToPayBack.amount, 0);
  assert.throws(() => assertUnknownStillOwing(falseZeroDropdown), /the amount still owing is unknown/);

  // Mutants: the unknown-amount card loses its row in the breakdown, then in the dropdown. The row assertions must fail.
  const dropped = await render([], { periodStart, mutateView: view => {
    view.stackSummary.creditBreakdown.rows = view.stackSummary.creditBreakdown.rows.filter(row => row.debtId !== cardId);
  } });
  assert.throws(() => assertUnknownStillOwing(dropped), /the card keeps its row in the breakdown/);
  const unlisted = await render([], { periodStart, mutateView: view => {
    view.stackSummary.credit.lines = view.stackSummary.credit.lines.filter(line => line.id !== cardId);
  } });
  assert.equal(unlisted.waterfall, undefined, 'the mutant drops the row');
  assert.throws(() => assertUnknownStillOwing({ ...noFutureMinimum, waterfall: unlisted.waterfall }), /the dropdown lists the card/);

  const mutant = await render([candidate(null)], { Forecast: withOldChargeWithhold() });
  assert.throws(() => assertCharge(mutant), /the head/);
  assert.equal(mutant.line.spent.amount, null);
  assert.equal(mutant.line.target.amount, 25);
  console.log('Stack card charges, deduction, pending copies, credit rows, coverage and old-withhold mutant passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
