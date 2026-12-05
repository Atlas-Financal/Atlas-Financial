'use strict';
// #1725: the verified Bills shortfall (a Bills balance below the card purchases it must cover): what Forecast
// publishes in that state and what the Stack page (the only Budget page) prints from it.
// Source: the adversarial read of PR 1696 (#1620 7249572577 and the F4 note in 7249564949): checks that read
// sections a page keeps hidden prove nothing about what the household sees. The Stack has no hidden diagnostic
// mounts, so every assertion below reads either Forecast's published advice or the Stack blocks' printed HTML.
//
//   1. Forecast, in the verified shortfall state: card coverage is ready on the card-bills-backing-shortfall basis
//      with the full purchases held back; the Bills period-end balance is published, estimated, and equals the hand
//      figure; the payday funding schedule is unavailable and the payday check (the from-today contribution) is
//      withheld. A sufficient Bills balance clears the basis and publishes the contribution and the shortfall again.
//   2. The Stack page, loaded through test/lib/budget-page-harness.js on the same worlds, prints the posted Bills
//      balance on its Bills account card and the surplus Forecast publishes for the active pay period, and prints no
//      spending permission, no "Money available" and no pooled or available-now cash figure.
//
// What the Stack does not print: the Expected Bills balance at period end or the former funding-schedule notice.
// The expected balance is proved at Forecast's publication. The closed face carries the amount-free #2095 marker.
//
// Invented values only (test/fixtures/card-coverage-aggregate-world.js); data.json and periods.json are never read.
// Every expected figure below is worked by hand from the invented inputs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const periodsPath = path.resolve(root, 'public/periods.json');
const dataPath = path.resolve(root, 'data.json');
const read = fs.readFileSync;
fs.readFileSync = function (file, ...opts) {
  const absolute = typeof file === 'string' ? path.resolve(file) : file;
  if (absolute === periodsPath) return '{"monthly":[]}';
  if (absolute === dataPath) throw new Error('This test uses invented observations only');
  return read.call(this, file, ...opts);
};

let checks = 0;
const ok = (value, label) => { assert.ok(value, label); checks++; };
const eq = (actual, expected, label) => { assert.deepStrictEqual(actual, expected, label); checks++; };

const Forecast = require('../public/forecast');
const Live = require('../scripts/live-plan');
const { loadStackPage } = require('./lib/budget-page-harness');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const periods = { asOf: '2026-09-20', periods: { ytd: { label: 'Invented', months: 6, spending: [{ label: 'Groceries', total: 1800 }] } } };
const money = value => '$' + value.toLocaleString('en-US');

// The invented world: pay period Sep 18 - Oct 1, a 1,000 payday on Sep 18, a 25 card minimum due Sep 20 from Bills,
// a 150 groceries plan, and card purchases (groceries) still to be covered from Bills.
async function scenario({ bills, weekly, purchases }) {
  const input = world(purchases ? [['card', purchases, null, 'purchase']] : [], { edit(candidate) {
    candidate.identity = { rules: [], billPaymentPayees: [] };
    candidate.payload.accounts[0].balance = bills;
    candidate.payload.accounts[1].balance = weekly;
    for (const account of candidate.payload.accounts) account.last_fetch = candidate.asOf + 'T17:00:00Z';
  } });
  const { data } = Live.fromObservation(input);
  const advice = Forecast.recommend(data.plan, input.asOf, Forecast.budgetRecommendInputs(data, { periods }));
  const page = await loadStackPage({ data, periods });
  eq([page.status(), page.errors], ['rendered', []], 'the real Stack page scripts render without error');
  const current = advice.payPeriodViews.find(view => view.timelineRole === 'current');
  ok(current, 'Forecast publishes the current pay period');
  const blocks = ['waterfall', 'cards', 'credit', 'sheet'].map(name => page.blockHtml(name));
  ok(blocks[0].length > 0 && blocks[1].length > 0, 'the Stack drew its waterfall and cards blocks');
  return { advice, coverage: advice.cardPurchaseCoverage, balance: advice.defaultView.billsAccountPeriodBalance, current,
    today: current.fromTodayFunding, schedule: current.paydaySchedule, waterfall: blocks[0], cards: blocks[1], printed: blocks.join('\n'),
    activeView: page.context().recommendation.payPeriodViews.find(view => view.role === 'active') };
}

// Hand figures for each world. Period-end Bills = posted Bills + income still to reach Bills (0: the payday landed
// Sep 18) - remaining bills (the 25 minimum) - household funding (the greater of the 150 plan and what was spent).
const WORLDS = [
  { label: 'no cash outside Bills (PR 1696 configuration)', bills: 5, weekly: 0, purchases: 10, closing: 5 - 25 - 150, pooled: [] },
  { label: 'cash in the second chequing account', bills: 5, weekly: 2100, purchases: 10, closing: 5 - 25 - 150,
    // 5 + 2,100 pooled; 2,105 - 25 - 150 = 1,930 the engine's withheld available-now figure.
    pooled: [5 + 2100, 5 + 2100 - 25 - 150] },
  { label: 'purchases above the groceries plan, cash in the second account', bills: 200, weekly: 2100, purchases: 300,
    closing: 200 - 25 - 300,
    // 200 + 2,100 pooled; 2,300 - 25 - 300 = 1,975 withheld available-now.
    pooled: [200 + 2100, 200 + 2100 - 25 - 300] },
];

(async () => {
  for (const w of WORLDS) {
    const s = await scenario(w);
    const household = Math.max(150, w.purchases);
    // The state under test, independently: the Bills balance is below the card purchases it must hold back.
    ok(w.bills < w.purchases, w.label + ': precondition, Bills ' + w.bills + ' is below the ' + w.purchases + ' of card purchases');

    // Forecast: a verified Bills shortfall, the full purchases held back, the funding schedule unavailable.
    eq([s.coverage.status, s.coverage.estimateBasis, s.coverage.reservedCash], ['ready', 'card-bills-backing-shortfall', w.purchases],
      w.label + ': a verified Bills shortfall, the full purchases held back');
    eq(s.coverage.estimateReason, 'Budget funding schedule unavailable.', w.label + ': the coverage names the funding schedule as unavailable');
    eq([s.schedule.status, s.schedule.reason, s.schedule.paydays], ['unavailable', 'Budget funding schedule unavailable.', []],
      w.label + ': Forecast publishes the payday funding schedule as unavailable');
    eq(s.today.contribution, null, w.label + ': the payday check (the from-today contribution) is withheld');
    ok(s.cards.includes('data-shortfall-unavailable>Payday check unavailable</span>')
      && !s.cards.includes('data-shortfall-reported'), w.label + ': a held check shows only the neutral marker');

    // Forecast: the period-end Bills balance, at its hand value, estimated and never a spending permission.
    eq([s.balance.status, s.balance.trust, s.balance.scope, s.balance.accountId], ['ready', 'estimated', 'bills-only', 'chequing-a'],
      w.label + ': the period-end Bills balance is published ready and estimated, Bills account only');
    eq(s.balance.amount, w.closing, w.label + ': the period-end Bills balance is ' + w.closing + ' (hand: ' + w.bills + ' - 25 - ' + household + ')');
    eq([s.balance.observedCash, s.balance.futureIncome, s.balance.remainingBills, s.balance.household.remaining],
      [w.bills, 0, 25, household], w.label + ': its terms are the posted Bills balance, no income to come, the 25 minimum and the household funding');
    ok(s.balance.amount < 0 && s.balance.grantsSpendPermission === false, w.label + ': the balance is negative and grants no spending permission');
    eq(s.current.billsAccountPeriodBalance.amount, w.closing, w.label + ': the current pay period carries the same period-end Bills balance');

    // Stack: the posted Bills balance on the Bills account card, and the surplus Forecast publishes for the period.
    ok(s.cards.includes('data-stack-card="billsacct"') && s.cards.includes('<span class="sc-f">' + money(w.bills) + '<i> now</i>'),
      w.label + ': the Stack Bills account card prints the posted Bills balance ' + money(w.bills));
    const surplus = s.activeView.stackSummary.surplus;
    eq([surplus.terms.income, surplus.terms.household, surplus.amount],
      [1000, household, 1000 - household - surplus.terms.credit],
      w.label + ': Forecast publishes the surplus as the 1,000 payday less the household funding ' + household + ' and the credit term');
    ok(s.waterfall.includes('data-source="stackSummary.surplus.amount">+' + money(surplus.amount)),
      w.label + ': the Stack waterfall prints the published surplus +' + money(surplus.amount));

    // Stack: nothing the shortfall withholds.
    for (const phrase of ['Stay under this', 'This is the spending permission', 'safe to spend', 'Safe to spend', 'Money available', '/wk']) {
      ok(!s.printed.includes(phrase), w.label + ': the Stack shows no "' + phrase + '"');
    }
    for (const amount of w.pooled) {
      ok(!s.printed.includes(money(amount)), w.label + ': the Stack shows no pooled or available-now figure ' + money(amount));
    }
  }

  // Control: a sufficient Bills balance clears the shortfall; Forecast publishes the payday check again.
  // Hand: 12 + 0 - 25 - 150 = -163 at period end, so the payday gap is 163. The 25 minimum is funded 12 (13 short);
  // the 150 plan less the 10 spent leaves 140 wanted, none allocated.
  {
    const s = await scenario({ bills: 12, weekly: 0, purchases: 10 });
    eq([s.coverage.status, s.coverage.estimateBasis], ['ready', undefined], 'control: Bills 12 covers the 10 of purchases, no shortfall basis');
    eq([s.today.contribution, s.today.gap && s.today.gap.shortBy], [0, -(12 - 25 - 150)],
      'control: the payday check is published again, reporting the 163 operating shortfall');
    const allocation = s.advice.paydayAllocation;
    eq([allocation.obligations.shortfall, allocation.essentials.wanted, allocation.essentials.shortfall], [25 - 12, 150 - 10, 150 - 10],
      'control: Forecast reports the payday shortfall (obligations 25 - 12, essentials 150 - 10 unfunded)');
    ok(s.cards.includes('data-shortfall-reported>Payday shortfall reported</span>')
      && !s.cards.includes('data-shortfall-unavailable'), 'control: a known shortfall shows only the plain marker');
    eq(s.balance.amount, 12 - 25 - 150, 'control: period-end Bills ' + (12 - 25 - 150));
    ok(s.cards.includes('<span class="sc-f">' + money(12) + '<i> now</i>'), 'control: the Stack Bills account card prints the posted Bills balance ' + money(12));
  }

  // Known and left unasserted (#1720): the old page's "Current balance and funding details" panel printed
  // "Money available" as the pooled cash in this state; that panel was deleted with the old page.

  fs.readFileSync = read;
  console.log('PASS verified Bills shortfall: ' + checks + ' checks; Forecast publications by hand, the Stack prints the Bills balance and surplus and no withheld figure');
})().catch(error => { console.error(error); process.exitCode = 1; });
