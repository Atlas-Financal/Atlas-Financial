'use strict';
// LANE-A2 (TL ruling Dec 20, amendment 3.3(2) "Surplus can read low, never high"; 3.7 one pot; 3.8 one card, one hold).
// Under "both count" (lane A) an UNLINKED look-alike pending twin of a posted card purchase counts as spending (low side,
// allowed), but it must not lower the 3.8 card-minimum offset: the card's extra hold, max(0, minimum - purchases), may be
// offset only by the purchase amount common to every resolution of the pair (the larger amount once), never by more than
// the posted-only reading gives. A provider-linked pair still counts once at the larger amount. Invented data only.
// Hand values (rule text + the fixtures' own inputs, never read from the code's output):
//   card-coverage world: income 1000, no bills, Budget Groceries 150, one Travel card minimum 25 due in the period.
//   Surplus = 1000 - max(150, spent) - max(0, 25 - purchases common to every resolution).
//   simulator household seed 73 day 5 (HANDA1 3c): posted-only 1632.06; with posted 5.14 added 1637.20.
const assert = require('node:assert/strict');
const Live = require('../scripts/live-plan');
const Forecast = require('../public/forecast');

const pending = { is_pending: true, status: 'pending' };
const aggregate = require.resolve('./fixtures/card-coverage-aggregate-world');
function loadInventedWorld() {
  const registry = require.resolve('../docs/connectivity/transaction-identity.json');
  const modules = [registry, require.resolve('./fixtures/card-backfill-data'), aggregate];
  const previous = modules.map(id => [id, require.cache[id]]);
  require.cache[registry] = { id: registry, loaded: true, exports: { rules: [], billPaymentPayees: [] } };
  try { return require(aggregate).world; } finally {
    for (const [id, entry] of previous) { if (entry) require.cache[id] = entry; else delete require.cache[id]; }
  }
}
const world = loadInventedWorld();

// rows: [account, amount, date, kind, extra]; the card's live and opening posted balance follow its posted rows.
function read(rows, worldOpts) {
  const postedSum = rows.filter(r => r[0] === 'card' && !(r[4] && r[4].is_pending)).reduce((s, r) => s + r[1], 0);
  const input = world(rows, { identity: { rules: [], billPaymentPayees: [] }, ...worldOpts, edit(c) {
    c.payload.accounts[3].balance = 400 + postedSum;
    for (const account of c.payload.accounts) account.last_fetch = c.asOf + 'T17:00:00Z';
    c.data.debts.find(d => d.id === 'travelvisa').balance = 400 + postedSum;
  } });
  const { data } = Live.fromObservation(input);
  assert.equal(data.liveOverlay.applied, true);
  const advice = Forecast.recommend(data.plan, Forecast.budgetAsOf(data), Forecast.budgetRecommendInputs(data));
  const view = advice.payPeriodViews.find(v => v.role === 'active');
  const travel = view.stackSummary.credit.lines.find(row => row.id === 'travelvisa');
  return { coverage: advice.cardPurchaseCoverage, surplus: view.stackSummary.surplus, travel };
}

const results = [];
function check(label, actual, hand, postedOnly) {
  results.push([label, actual, hand, postedOnly]);
}

const purchase = (amount, extra, account = 'card') => [account, amount, null, 'purchase', extra];
const linkedPending = id => ({ ...pending, plaid_metadata: JSON.stringify({ transaction_id: id }) });

function proveCardCoverageWorlds() {
  const none = read([]);
  check('control: no card rows', none.surplus.amount, 825);

  const posted = read([purchase(10)]);
  check('posted 10 only', posted.surplus.amount, 835);
  // A lone pending purchase (no posted look-alike) is a purchase to pay back like a posted one: it offsets the minimum.
  const lonePending = read([purchase(10, pending)]);
  check('pending 10 alone (no twin)', lonePending.surplus.amount, 835);

  const linked = read([purchase(10, linkedPending('plaid-a2-1')), purchase(10, { pending_transaction_id: 'plaid-a2-1' })]);
  check('provider-linked pending 10 + posted 10', linked.surplus.amount, 835, posted.surplus.amount);
  // The linked pair counts once (the larger amount once): the card's Spent is the one purchase, and 25 - 10 stays held.
  check('provider-linked pair: card Spent counts once', linked.travel.spent.amount, 10);
  check('provider-linked pair: Credit deduction 25 - 10', linked.travel.deduction.amount, 15);

  const twin = read([purchase(10), purchase(10, pending)]);
  check('UNLINKED look-alike pending 10 + posted 10 (Budget under plan, minimum not covered)', twin.surplus.amount, 835, posted.surplus.amount);
  assert.equal(twin.coverage.status, 'ready', 'both count: the unlinked twin is no coverage problem');
  // Both count: the unlinked twin is still spending on the card (Spent 20), but the minimum offset is the common 10 only.
  check('unlinked twin: card Spent counts both', twin.travel.spent.amount, 20);
  check('unlinked twin: Credit deduction 25 - 10 (not 25 - 20)', twin.travel.deduction.amount, 15);
  const d = twin.travel.deduction;
  check('unlinked twin: target - countedOffset - beyondNetted = deduction',
    Math.round((d.target - d.countedOffset - d.beyondNetted) * 100) / 100, d.amount);

  const postedTwo = read([purchase(10), purchase(5)]);
  check('posted 10 + posted 5 (posted-only reading of two pairs)', postedTwo.surplus.amount, 840);
  const twoPairs = read([purchase(10), purchase(10, pending), purchase(5), purchase(5, pending)]);
  check('two unlinked pairs 10 and 5', twoPairs.surplus.amount, 840, postedTwo.surplus.amount);

  // A card credit the ledger files as a card payment, beside the twin. It proves no payment and releases no minimum, but it is no refund either
  // (ruling of Dec 22): it lowered no household row, so the purchase of 10 still covers its part of the 25: 25 - 10 = 15 (3.8, one card, one hold).
  // Hand: 1000 - 150 - 15 = 835. The look-alike twin must not move it: only the common 10 covers, 25 - 10 = 15, never 25 - 20 = 5.
  const creditPosted = read([purchase(10), ['card', -5, null, 'credit']]);
  check('posted 10 + card credit -5 filed as a payment', creditPosted.surplus.amount, 835);
  const creditTwin = read([purchase(10), purchase(10, pending), ['card', -5, null, 'credit']]);
  check('unlinked twin 10 + card credit -5 filed as a payment', creditTwin.surplus.amount, 835, creditPosted.surplus.amount);
  assert.ok(creditTwin.travel.deduction.reasons.includes('card-credit-purpose-unconfirmed'), 'this world reads the credit-bound path');
  const bd = creditTwin.travel.deduction;
  check('filed credit + twin: target - countedOffset - beyondNetted = deduction',
    Math.round((bd.target - bd.countedOffset - bd.beyondNetted) * 100) / 100, bd.amount);

  // Minimum covered by the posted purchase alone: the twin changes nothing (Budget under plan).
  const covered = read([purchase(30)]);
  check('posted 30 (minimum covered)', covered.surplus.amount, 850);
  const coveredTwin = read([purchase(30), purchase(30, pending)]);
  check('unlinked twin 30 (minimum covered)', coveredTwin.surplus.amount, 850, covered.surplus.amount);

  // Minimum straddled: posted 20 under the minimum; the twin would cover it only if it were a second purchase.
  const straddle = read([purchase(20)]);
  check('posted 20 (minimum not covered)', straddle.surplus.amount, 1000 - 150 - 5);
  const straddleTwin = read([purchase(20), purchase(20, pending)]);
  check('unlinked twin 20 (would cover the minimum only if separate)', straddleTwin.surplus.amount, 845, straddle.surplus.amount);

  // Budget at plan: 140 cash groceries + posted 10 = 150. The twin adds 10 spending (3.7: the pot rises to 160), low side.
  const atPlan = read([purchase(140, null, 'weekly'), purchase(10)]);
  check('Budget at plan: cash 140 + posted 10', atPlan.surplus.amount, 1000 - 150 - 15);
  const atPlanTwin = read([purchase(140, null, 'weekly'), purchase(10), purchase(10, pending)]);
  check('Budget at plan + unlinked twin 10 (spending 160, minimum offset 10)', atPlanTwin.surplus.amount, 1000 - 160 - 15, atPlan.surplus.amount);
  // Budget over plan: 150 cash + posted 10 = 160 spent.
  const over = read([purchase(150, null, 'weekly'), purchase(10)]);
  check('Budget over plan: cash 150 + posted 10', over.surplus.amount, 1000 - 160 - 15);
  const overTwin = read([purchase(150, null, 'weekly'), purchase(10), purchase(10, pending)]);
  check('Budget over plan + unlinked twin 10 (twin counts as spending)', overTwin.surplus.amount, 1000 - 170 - 15, over.surplus.amount);
  assert.equal(overTwin.surplus.terms.household, 170, 'the unlinked twin still counts as spending (3.7 pot 170)');

  // Two cards: the minimum is the Travel card's alone. A purchase on the second card never offsets it.
  const two = { twoCards: true, windowStart: '2026-09-04' };
  const twoCardsPosted = read([purchase(10), purchase(10, null, 'card2')], two);
  check('two cards: Travel posted 10, second card posted 10', twoCardsPosted.surplus.amount, 835);
  const twoCardsTwin = read([purchase(10), purchase(10, pending), purchase(10, null, 'card2')], two);
  check('two cards: Travel twin 10, second card posted 10', twoCardsTwin.surplus.amount, 835, twoCardsPosted.surplus.amount);
  const otherCardTwin = read([purchase(10), purchase(10, null, 'card2'), purchase(10, pending, 'card2')], two);
  check('two cards: second-card twin 10 (no minimum there), Travel posted 10', otherCardTwin.surplus.amount, 835, twoCardsPosted.surplus.amount);
}

async function proveHouseholdWorld() {
  const { providerId, world: household } = require('./ledger-simulator/household');
  const { observation } = require('./ledger-simulator/replay');
  async function surplusOf(pairCount, pendingCopies) {
    const seed = 73, day = 5;
    const input = household(seed, day, []);
    const card = providerId('card');
    const posted = input.payload.transactions.find(row => row.plaid_account_id === card && !row.is_pending);
    if (pairCount >= 1 && pendingCopies) input.payload.transactions.push({ ...posted, id: 90100001, ...pending });
    if (pairCount === 2) {
      const second = { ...posted, id: 90100002, amount: '5.14' };
      input.payload.transactions.push(second);
      if (pendingCopies) input.payload.transactions.push({ ...second, id: 90100003, ...pending });
      const account = input.payload.plaid_accounts.find(row => row.id === card);
      account.balance = (Number(account.balance) + Number(second.amount)).toFixed(2);
    }
    const { data } = await observation(seed, day, [], undefined, input);
    const advice = Forecast.recommend(data.plan, Forecast.budgetAsOf(data), Forecast.budgetRecommendInputs(data, { periods: null }));
    const view = advice.payPeriodViews.find(v => v.role === 'active' || v.timelineRole === 'current');
    return view.stackSummary.surplus.amount;
  }
  const clear = await surplusOf(0, false);
  check('household seed 73 day 5: posted only', clear, 1632.06);
  check('household: + unlinked pending copy of the 2.11 purchase', await surplusOf(1, true), 1632.06, clear);
  const counterfactual = await surplusOf(2, false);
  check('household: posted 2.11 + posted 5.14, no pending copies', counterfactual, 1637.20);
  check('household: + pending copies of 2.11 and 5.14', await surplusOf(2, true), 1637.20, counterfactual);
}

(async () => {
  proveCardCoverageWorlds();
  await proveHouseholdWorld();
  let failures = 0;
  for (const [label, actual, hand, postedOnly] of results) {
    if (hand === null) { console.log('INFO', label, JSON.stringify(actual)); continue; }
    const neverHigh = postedOnly === undefined || (typeof actual === 'number' && actual <= postedOnly);
    const ok = actual === hand && neverHigh;
    if (!ok) failures++;
    console.log(ok ? 'ok  ' : 'FAIL', label, '| Surplus', actual, '| hand', hand, postedOnly === undefined ? '' : '| posted-only reading ' + postedOnly);
  }
  assert.equal(failures, 0, failures + ' world(s) off the hand value or above the posted-only reading');
})().catch(error => { console.error(error); process.exitCode = 1; });
