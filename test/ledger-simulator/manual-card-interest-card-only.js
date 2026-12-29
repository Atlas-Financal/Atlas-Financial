'use strict';
// #2255 (#2126 follow-up, LEAD 15 ruling 2026-12-03 00:35 UTC; Grok Bot Rule 17):
// An interest charge on a manual (pay-down-only, manual_accounts) card counts on
// that card only — never in Budget spending or the Budget hold, and never as
// unexpected purchase activity. It counts once, on that card, and lowers the
// planned close and Surplus by its full amount (#2126). One card has one hold
// (amendment 3.8): the larger of what it was charged and its minimum.
//
// Unlike test/ledger-simulator/pay-down-interest-card-only.js (linked Plaid card
// with syncEvidence 'proven') and test/ledger-simulator/card-interest-card-only.js
// (Budget-only Forecast.recommend check for one uncategorised row), this case puts
// each pay-down-only card (mbna, triangle) in Lunch Money's manual_accounts shape
// (manual_account_id, syncEvidence 'absent', no Plaid last_fetch) and drives the
// real Stack page and sheets end-to-end.
//
// Invented world (test/fixtures/card-coverage-aggregate-world, converted to manual
// account 3004): payday income 1000, Bills opening 500, Groceries allowance 150,
// card opening balance 400, optional 25 minimum due in period.
// Hand-computed expectations:
//   - With 25 minimum due:  hold 150, close 500 + 1000 - 25 - 150 = 1325, surplus 1000 - 25 - 150 = 825
//   - With no minimum due:  hold 150, close 500 + 1000 - 150 = 1350,      surplus 1000 - 150 = 850
//   - Interest 30, minimum 25 or none:  card hold 30,  close 1500 - 150 - 30 = 1320,  surplus 1000 - 150 - 30 = 820
//   - Interest 200, minimum 25 or none: card hold 200, close 1500 - 150 - 200 = 1150, surplus 1000 - 150 - 200 = 650
//   - Interest 30, minimum 25, 60 paid from Bills: on a pay-down card all cash from Bills comes off (amendment 3.11), and the 30 lies
//     inside the 60: close 1500 - 150 - 60 = 1290, surplus 1000 - 150 - 60 = 790
//   - Purchase 200 in Groceries: Budget 200, and the 200 covers the minimum: close 1500 - 200 = 1300, surplus 1000 - 200 = 800
//   - Purchase 30 without a category: the household budget is one pot, the larger of plan and spending (amendment 3.7): max(150, 30) = 150,
//     and the 30 covers the minimum: close 1500 - 150 = 1350, surplus 1000 - 150 = 850
const assert = require('node:assert/strict');
const Live = require('../../scripts/live-plan');
const { loadStackPage, stripMarkup } = require('../lib/budget-page-harness');

const identity = { rules: [], billPaymentPayees: [] };
const registry = require.resolve('../../docs/connectivity/transaction-identity.json');
const worldPath = require.resolve('../fixtures/card-coverage-aggregate-world');
const backfill = require.resolve('../fixtures/card-backfill-data');
const DAY = '2026-10-05';
const ROW_DATE = '2026-10-02';
const MANUAL_CARD_PROVIDER_ID = 3004;

function loadWorld() {
  const modules = [registry, backfill, worldPath];
  const prior = modules.map(id => require.cache[id]);
  require.cache[registry] = { id: registry, loaded: true, exports: identity };
  try {
    return require(worldPath).world;
  } finally {
    modules.forEach((id, i) => {
      if (prior[i]) require.cache[id] = prior[i];
      else delete require.cache[id];
    });
  }
}

async function readManualCard(cardId, rows, { minimumDate }) {
  const input = loadWorld()(rows, {
    card: cardId,
    payDownOnly: ['mbna', 'triangle'],
    asOf: DAY,
    minimumDate,
    identity,
    edit(candidate) {
      const cardAcc = candidate.payload.accounts.find(a => a.id === MANUAL_CARD_PROVIDER_ID);
      assert.ok(cardAcc, 'fixture provides the card account');
      const plaidAccs = candidate.payload.accounts.filter(a => a.id !== MANUAL_CARD_PROVIDER_ID);
      for (const account of plaidAccs) {
        account.last_fetch = account.plaid_last_successful_update = account.updated_at = account.balance_last_update = DAY + 'T17:00:00Z';
      }
      // Genuine Lunch Money manual account shape: lives in manual_accounts (no Plaid
      // sync fields) and its transactions reference manual_account_id.
      candidate.payload.plaid_accounts = plaidAccs;
      candidate.payload.manual_accounts = [{
        id: cardAcc.id,
        name: cardAcc.name,
        type: 'credit',
        currency: 'cad',
        balance: String(cardAcc.balance),
        balance_last_update: DAY + 'T17:00:00Z',
      }];
      delete candidate.payload.accounts;
      for (const tx of candidate.payload.transactions) {
        if (tx.account_id === MANUAL_CARD_PROVIDER_ID) {
          tx.manual_account_id = MANUAL_CARD_PROVIDER_ID;
          delete tx.account_id;
        } else {
          tx.plaid_account_id = tx.account_id;
          delete tx.account_id;
        }
      }
    },
  });

  const { data } = Live.fromObservation(input);
  assert.equal(data.liveOverlay.applied, true, cardId + ': live overlay applied');
  const sync = data.liveOverlay.currentPeriodActuals.syncEvidence.find(s => s.id === cardId);
  assert.ok(sync, cardId + ': sync evidence entry present');
  assert.equal(sync.syncEvidence, 'absent', cardId + ': manual account has no Plaid sync feed');
  assert.equal(sync.fields.last_fetch, false, cardId + ': manual account has no last_fetch');
  assert.equal(sync.fields.plaid_last_successful_update, false, cardId + ': manual account has no plaid_last_successful_update');

  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered', cardId + ': Stack page rendered');
  const ctx = page.context();
  const view = ctx.recommendation.payPeriodViews.find(row => row.role === 'active');
  assert.ok(view, cardId + ': active pay period view published');
  const groceries = (view.householdBudget || []).find(row => row.id === 'groceries');
  assert.ok(groceries, cardId + ': Groceries budget row present');
  const other = (view.householdBudget || []).find(row => row.id === 'other-spending') || null;
  const line = view.stackSummary.credit.lines.find(row => row.id === cardId);
  assert.ok(line, cardId + ': manual card Credit line present');

  const cardSheetHtml = page.sandbox.StackSheet.html(ctx, 'card:' + cardId);
  assert.ok(cardSheetHtml, cardId + ': manual card sheet rendered');
  const groceriesSheetHtml = page.sandbox.StackSheet.html(ctx, 'budget:groceries');
  assert.ok(groceriesSheetHtml, cardId + ': Groceries sheet rendered');

  return {
    view,
    groceries,
    other,
    line,
    coverage: ctx.recommendation.cardPurchaseCoverage,
    cardSheetHtml,
    cardSheetText: stripMarkup(cardSheetHtml),
    groceriesSheetText: stripMarkup(groceriesSheetHtml),
  };
}

const cardRow = (amount, extra) => ['card', amount, ROW_DATE, 'purchase', { category_name: 'Uncategorized', ...extra }];
const billsPayment = (amount, payee) => ['bills', amount, ROW_DATE, 'cash', { payee, category_name: 'DEBT&PAYMENTS' }];

function assertManualCardSyncBoundary(state, label) {
  assert.equal(state.line.spent.amount, null, label + ': manual card Spent is withheld without bank sync');
  assert.ok(
    state.line.spent.reasons.includes('account-transaction-evidence-unavailable'),
    label + ': manual card Spent names account-transaction-evidence-unavailable'
  );
  assert.equal(state.line.activity.charges, null, label + ': manual card sheet charges list stays withheld without bank sync');
  assert.match(
    state.cardSheetHtml,
    /<section[^>]*data-credit-activity="transactions"[^>]*>[\s\S]*aria-label="not available"/,
    label + ': rendered card sheet shows the unavailable dash for the withheld charges side instead of a false zero'
  );
}

async function verifyManualCard({ cardId, minimumDate, expectedMin, expectedClose, expectedSurplus, paymentPayee }) {
  const control = await readManualCard(cardId, [], { minimumDate });
  assert.equal(control.groceries.spent, 0, cardId + ' control: Groceries spent is 0');
  assert.equal(control.view.budgetHold, 150, cardId + ' control: Budget hold is 150');
  assert.equal(control.view.plannedPeriodClose, expectedClose, cardId + ' control: planned close');
  assert.equal(control.view.stackSummary.surplus.amount, expectedSurplus, cardId + ' control: Surplus');
  assert.equal(control.line.balance.amount, 400, cardId + ' control: card balance is 400');
  assert.equal(control.line.target.amount, expectedMin, cardId + ' control: card target equals scheduled minimum');
  assert.equal(control.line.deduction.amount, expectedMin, cardId + ' control: card deduction equals scheduled minimum');
  assert.equal(control.line.transactions.length, 0, cardId + ' control: no card transactions');
  assertManualCardSyncBoundary(control, cardId + ' control');

  // 1. All four qualifying interest forms stay on the manual card only: out of Budget
  //    spending and hold; never unexpected activity; recorded once on the card's own
  //    ledger, carried once in its balance and taken once off the close and Surplus.
  for (const [label, extra, amount, close, surplus] of [
    ['description "Interest charged" filed under Groceries', { category_name: 'Groceries', original_name: 'Interest charged' }, 30, 1320, 820],
    ['description "FINANCE CHARGE", uncategorised', { original_name: 'FINANCE CHARGE' }, 30, 1320, 820],
    ['interest category with neutral description', { category_name: 'Interest Charge', original_name: 'Invented bank' }, 30, 1320, 820],
    ['large interest charge exceeding Groceries allowance', { category_name: 'Groceries', original_name: 'Interest charged' }, 200, 1150, 650],
  ]) {
    const tag = `${cardId} (${label})`;
    const got = await readManualCard(cardId, [cardRow(amount, extra)], { minimumDate });

    assert.equal(got.groceries.spent, 0, tag + ': not counted in Groceries');
    assert.ok(
      !got.other || (got.other.spent === 0 && got.other.hold === 0 && got.other.planned === null),
      tag + ': no Other Spending amount or hold added'
    );
    assert.equal(got.view.budgetHold, 150, tag + ': Budget hold stays 150');
    assert.equal(got.view.plannedPeriodClose, close, tag + ': planned close after the interest, once');
    assert.equal(got.view.stackSummary.surplus.amount, surplus, tag + ': Surplus after the interest, once');
    assert.equal(got.coverage.issues.length, 0, tag + ': card coverage stays ready');
    assert.equal(got.coverage.unconfirmedCards, undefined, tag + ': interest is not unexpected activity');
    assert.doesNotMatch(
      got.groceriesSheetText,
      /Interest|FINANCE CHARGE|Invented bank|Invented grocer|\$30|\$200/,
      tag + ': Groceries sheet does not list the interest row'
    );

    assert.equal(got.line.transactions.length, 1, tag + ': recorded once on the card');
    assert.deepEqual(
      {
        date: got.line.transactions[0].date,
        amount: got.line.transactions[0].amount,
        kind: got.line.transactions[0].kind,
        payment: got.line.transactions[0].payment,
        pending: got.line.transactions[0].pending,
      },
      { date: ROW_DATE, amount, kind: 'interest', payment: false, pending: false },
      tag + ': card transaction carries exact interest amount and kind'
    );
    assert.equal(got.line.balance.amount, 400 + amount, tag + ': manual card balance carries the interest once');
    assert.equal(got.line.target.amount, expectedMin, tag + ': card target stays on minimum (no double deduction)');
    assert.equal(got.line.deduction.amount, amount, tag + ': card deduction is the interest, which is more than the minimum (no double deduction)');
    assertManualCardSyncBoundary(got, tag);
  }

  // 2. When a Bills payment above the minimum posts in the same period, interest on the
  //    manual card neither adds to Budget nor hides the beyond-minimum payment.
  if (expectedMin > 0 && paymentPayee) {
    const tag = `${cardId} (60 Bills payment + 30 interest)`;
    const paid = await readManualCard(
      cardId,
      [billsPayment(60, paymentPayee), cardRow(30, { category_name: 'Groceries', original_name: 'Interest charged' })],
      { minimumDate }
    );
    assert.equal(paid.groceries.spent, 0, tag + ': interest still out of Groceries');
    assert.equal(paid.view.budgetHold, 150, tag + ': Budget hold still 150');
    assert.equal(paid.view.predictedEndingBalanceTerms.manualCardPaymentBeyondMinimum, 35, tag + ': 60 - 25 = 35 beyond minimum kept');
    assert.equal(paid.view.plannedPeriodClose, expectedClose - 35, tag + ': planned close drops by 35 only (1325 - 35 = 1290)');
    assert.equal(paid.view.stackSummary.surplus.amount, 790, tag + ': Surplus 1000 - 150 - 60 = 790, the 30 is inside the 60');
    assert.equal(paid.coverage.issues.length, 0, tag + ': coverage stays ready');
    assert.equal(paid.coverage.unconfirmedCards, undefined, tag + ': no unexpected card activity');
    assert.equal(paid.line.transactions.length, 1, tag + ': interest row recorded once on the card');
    assert.equal(paid.line.transactions[0].kind, 'interest', tag + ': card row stays interest');
  }

  // 3. Controls on the same manual card: ordinary purchases and lookalike descriptions
  //    are NOT treated as interest — they count in Budget, move Budget hold / Surplus
  //    when above allowance or uncategorised, and raise unexpected pay-down activity.
  const overAllowance = await readManualCard(
    cardId,
    [cardRow(200, { category_name: 'Groceries', original_name: 'Invented merchant' })],
    { minimumDate }
  );
  assert.equal(overAllowance.groceries.spent, 200, cardId + ' control (200 Groceries purchase): counts in Groceries');
  assert.equal(overAllowance.view.budgetHold, 200, cardId + ' control (200 Groceries purchase): raises Budget hold to 200');
  assert.equal(overAllowance.view.plannedPeriodClose, 1300, cardId + ' control (200 Groceries purchase): close 1500 - 200');
  assert.equal(overAllowance.view.stackSummary.surplus.amount, 800, cardId + ' control (200 Groceries purchase): Surplus 1000 - 200');
  assert.match(overAllowance.groceriesSheetText, /\$200/, cardId + ' control (200 Groceries purchase): listed on Groceries sheet');
  assert.equal(overAllowance.line.transactions[0].kind, 'charge', cardId + ' control (200 Groceries purchase): card row is charge, not interest');
  assert.ok(
    overAllowance.coverage.unconfirmedCards?.some(c => c.cardId === cardId && c.codes.includes('coverage-pay-down-card-activity-unexpected')),
    cardId + ' control (200 Groceries purchase): flags unexpected pay-down activity on that card'
  );

  const uncategorised = await readManualCard(
    cardId,
    [cardRow(30, { category_name: 'Uncategorized', original_name: 'Invented merchant' })],
    { minimumDate }
  );
  assert.equal(uncategorised.other?.spent, 30, cardId + ' control (uncategorised purchase): lands in Other Spending');
  assert.equal(uncategorised.view.budgetHold, 150, cardId + ' control (uncategorised purchase): the Budget hold stays 150, the larger of plan 150 and spending 30');
  assert.equal(uncategorised.view.plannedPeriodClose, 1350, cardId + ' control (uncategorised purchase): close 1500 - 150');
  assert.equal(uncategorised.view.stackSummary.surplus.amount, 850, cardId + ' control (uncategorised purchase): Surplus 1000 - 150');
  assert.equal(uncategorised.line.transactions[0].kind, 'movement-unconfirmed', cardId + ' control (uncategorised purchase): card row is unconfirmed movement, not interest');
  assert.ok(
    uncategorised.coverage.unconfirmedCards?.some(c => c.cardId === cardId && c.codes.includes('coverage-pay-down-card-activity-unexpected')),
    cardId + ' control (uncategorised purchase): flags unexpected pay-down activity'
  );

  const lookalike = await readManualCard(
    cardId,
    [cardRow(30, { category_name: 'Groceries', original_name: 'Disinterested Invented Co' })],
    { minimumDate }
  );
  assert.equal(lookalike.groceries.spent, 30, cardId + ' control (lookalike "Disinterested"): still counts in Groceries');
  assert.equal(lookalike.line.transactions[0].kind, 'charge', cardId + ' control (lookalike "Disinterested"): card row is charge, not interest');
  assert.ok(
    lookalike.coverage.unconfirmedCards?.some(c => c.cardId === cardId && c.codes.includes('coverage-pay-down-card-activity-unexpected')),
    cardId + ' control (lookalike "Disinterested"): still flags unexpected pay-down activity'
  );
}

async function proveManualCardInterestCardOnly() {
  // Manual card 1 (mbna) with a 25 minimum due in the active period.
  await verifyManualCard({
    cardId: 'mbna',
    minimumDate: DAY,
    expectedMin: 25,
    expectedClose: 1325,
    expectedSurplus: 825,
    paymentPayee: 'MBNA M/C',
  });
  // Manual card 2 (triangle) with no minimum due in the active period.
  await verifyManualCard({
    cardId: 'triangle',
    minimumDate: '2026-10-20',
    expectedMin: 0,
    expectedClose: 1350,
    expectedSurplus: 850,
    paymentPayee: null,
  });
  // The same card, its 25 due Sep 25 and never paid: it rolled into this period (OD-055, #2719), 1350 - 25 and 850 - 25.
  await verifyManualCard({
    cardId: 'triangle',
    minimumDate: '2026-09-25',
    expectedMin: 25,
    expectedClose: 1325,
    expectedSurplus: 825,
    paymentPayee: null,
  });
}

module.exports = { proveManualCardInterestCardOnly };
if (require.main === module) {
  proveManualCardInterestCardOnly().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
