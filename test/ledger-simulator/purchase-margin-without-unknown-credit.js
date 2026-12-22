'use strict';

// A credit into Bills that nobody has identified raised what a planned purchase appeared to have to spare, and could turn a purchase the
// household cannot fund into one that is on track. Rule (amendment 3.3, decision 4): no spending permission from unidentified evidence.
// Each purchase shows the figure it has without the credit; nothing goes blank. When the credit is named, the money counts again.
//
// Hand values, the world of second-earner-pay-by-payer (seed 73), read Fri 2026-10-16, with one purchase planned for December 1.
//   Cash: Bills 6,837.41 + spending account 2,058.36 = 8,895.77. In by December 1: 2,314.42 on October 23, November 6 and 20 =
//   6,943.26, and 1,300.00 on November 15. Out: card and line minimums 126.30 on October 18 and November 18 = 252.60, a dated cost
//   254.82, bills 65.76 + 13.14 = 78.90. Kept for card purchases not yet paid: 4.23.
//   8,895.77 + 6,943.26 + 1,300.00 - 252.60 - 254.82 - 78.90 - 4.23 = 16,548.48 before the purchase and the weekly budget.
//   A 900 purchase: the cap is 1,510 a week, 47 days = 10,138.57. 16,548.48 - 10,138.57 - 900 = 5,509.91 to spare.
//   A 17,500 purchase: the cap is 0. 16,548.48 - 17,500 = 951.52 short.
const assert = require('node:assert/strict');
const F = require('../../public/forecast');
const Assistant = require('../../scripts/assistant-packet');
const Operating = require('../../scripts/operating-answer');
const surface = require('../fixtures/budget-surface-data');
const { read, pay } = require('./second-earner-pay-by-payer');

const DAY = 7;
let nextId = 953000;
const row = (key, amount, when, label = 'Transfer', payee = 'Invented sender') => ({ id: ++nextId, key, cents: Math.round(amount * 100), label, payee, when, sync: when });
const credit = (amount, label, payee) => row('bills', -amount, 5, label, payee);
const cents = value => value == null ? value : Math.round(value * 100) / 100;

// The purchase in every place that states its verdict or its margin.
async function purchase(rows, amount, extra = {}) {
  const reading = await read(DAY, rows, undefined, w => w.commitments.push({ id: 'purchase', label: 'Invented later purchase', amount,
    date: '2026-12-01', confidence: 'estimated', adjustable: false, ...extra }));
  assert.equal(reading.plan, 'live');
  const { data, recommendation } = reading, mine = list => (list || []).find(item => item.id === 'purchase');
  const { forecast } = Assistant.buildPacket({ data, periods: null, questionsMarkdown: '' });
  const plan = mine(recommendation.majorPlans), future = mine(recommendation.paydayAllocation.futureCosts);
  const packet = ['majorPlanFunding', 'upcomingModeledCommitments'].map(block => mine(forecast[block].items));
  assert.deepEqual(packet.map(item => [item.verdict, item.margin, item.remaining]), Array(2).fill([plan.verdict, cents(plan.margin), cents(plan.remaining)]),
    'the assistant repeats the plan');
  assert.deepEqual([plan.date, plan.need, packet[0].date, packet[0].need], ['2026-12-01', amount, '2026-12-01', amount], 'the date and amount stay');
  const answer = mine(Operating.fromRefreshedState(data).futureCostProtection.futureCosts), terms = item => item && [item.verdict, item.shortfall, item.projectedByDeadline];
  assert.deepEqual(terms(answer), terms(future), 'the operating answer repeats the payday plan');
  return { cap: recommendation.weekly, verdict: plan.verdict, margin: cents(plan.margin), funding: cents(plan.fundingMargin), remaining: cents(plan.remaining),
    goal: mine(recommendation.planSpendPaydayFunding.costs)?.verdict, payday: future && [future.verdict, cents(future.shortfall), cents(future.projectedByDeadline)] };
}

const TO = 'QX731 TFR-TO', FROM = 'QX731 TFR-FR';
const UNKNOWN = { 'not filed': () => [credit(1337.40, 'Uncategorised')], 'filed under Payroll by a stranger': () => [credit(1337.40, 'Payroll', 'Invented stranger')],
  'an unmatched transfer': () => [credit(400)] };
const NO_NEW_MONEY = { 'in and out of Bills': () => [row('bills', -400, 6), row('bills', 400, 7)],
  'an own-account top-up with the bank reference': () => [row('weekly', 400, 7, 'Transfer', TO), row('bills', -400, 7, 'Transfer', FROM)] };
const IDENTIFIED = { 'named as a reimbursement': () => [credit(1337.40, 'Reimbursement')], 'the proven pay': () => [pay(6, 1337.40)] };

async function provePurchaseMarginWithoutUnknownCredit() {
  // 900: the margin, and the margin over the whole plan.
  const small = await purchase([], 900);
  assert.deepEqual({ ...small, funding: null }, { cap: 1510, verdict: 'ON TRACK', margin: 5509.91, funding: null, remaining: 0, goal: 'ON TRACK',
    payday: ['ON TRACK', 0, 900] }, 'hand values without a credit');
  for (const [why, rows] of Object.entries({ ...UNKNOWN, ...NO_NEW_MONEY })) assert.deepEqual(await purchase(rows(), 900), small, '900, ' + why);
  // Identified money counts: the cap is 1,540, 47 days = 10,340.00, and 16,548.48 + 1,337.40 - 10,340.00 - 900 = 6,645.88.
  for (const [why, rows] of Object.entries(IDENTIFIED)) {
    const { cap, verdict, margin } = await purchase(rows(), 900);
    assert.deepEqual([cap, verdict, margin], [1540, 'ON TRACK', 6645.88], '900, ' + why);
  }
  // 17,500: not funded, and the unknown credit does not fund it.
  const large = await purchase([], 17500);
  assert.deepEqual({ ...large, funding: null }, { cap: 0, verdict: 'FUNDING GAP', margin: -951.52, funding: null, remaining: 951.52, goal: 'FUNDING GAP',
    payday: ['FUNDING GAP', 951.52, 16548.48] }, 'hand values without a credit, not funded');
  for (const [why, rows] of Object.entries({ ...UNKNOWN, ...NO_NEW_MONEY })) assert.deepEqual(await purchase(rows(), 17500), large, '17,500, ' + why);
  // Named: 16,548.48 + 1,337.40 - 17,500 = 385.88 for 47 days, 57.47 a week, so the cap is 55 (it moves in fives): 369.29, and 16.59 to spare.
  for (const [why, rows] of Object.entries(IDENTIFIED)) {
    const { cap, verdict, margin, goal, payday } = await purchase(rows(), 17500);
    assert.deepEqual([cap, verdict, margin, goal, payday], [55, 'ON TRACK', 16.59, 'ON TRACK', ['ON TRACK', 0, 17500]], '17,500, ' + why);
  }
  // A covered optional purchase has nothing to spare and nothing short, with or without the credit.
  for (const rows of [[], UNKNOWN['not filed']()]) {
    const { verdict, margin, remaining } = await purchase(rows, 900, { flexibility: 'optional' });
    assert.deepEqual([verdict, margin, remaining], ['ON TRACK', 0, 0], 'a covered optional purchase');
  }
  proveWhenSpendingIsIncomplete();
}

// While this period's spending is incomplete the plan is worked out a second time, as an estimate, and leaves the credit out as well.
// Hand values, the invented household of budget-surface-data on August 20, a 275 cost dated August 26: cash 1,215 + 160 = 1,375, less
// bills 120 + 85 and a card minimum of 60, plus pay of 1,450 on August 25, less 1,015 for seven days and the 300 buffer = 1,245, and
// less the 275 = 970.
function proveWhenSpendingIsIncomplete() {
  const estimate = (coverage, { amount = 0, label = 'Transfer', withheldPay = false } = {}) => {
    const data = surface.served({ withUndatedCost: true }), { plan } = data, packet = data.liveOverlay.currentPeriodActuals;
    Object.assign(plan.commitments.find(item => item.id === 'fixture-undated'), { date: '2026-08-26' });
    packet.cardCoverageRequired = false;
    delete plan.cardPurchaseCoverage;
    packet.transactionCoverage = coverage;
    if (withheldPay) plan.opening.notReliedUponEvents.push({ id: 'partner', date: '2026-08-25', reason: 'early-inbound-ambiguous' });
    if (amount) {
      packet.transactions.push({ id: 'invented-credit', atlasAccountId: 'chequing-a', accountRole: 'household-cash', currency: 'cad', pending: false,
        amount: -amount, date: '2026-08-20', categoryLabel: label, payee: 'Invented sender', excludeFromTotals: label === 'Transfer' });
      plan.startingCash.breakdown.find(item => item.id === 'chequing-a').value += amount;
    }
    const item = F.recommend(plan, data.meta.asOf, { debts: [], weeklyVariable: 0, ...data.liveOverlay }).majorPlans.find(one => one.id === 'fixture-undated');
    return [item.verdict, cents(item.margin), item.verdictTrust || 'exact'];
  };
  for (const [coverage, trust] of [['complete', 'exact'], ['incomplete', 'estimated']]) {
    const without = ['ON TRACK', 970, trust];
    assert.deepEqual(estimate(coverage), without, coverage + ': hand values without a credit');
    for (const label of ['Transfer', null]) assert.deepEqual(estimate(coverage, { amount: 400, label }), without, coverage + ': the unknown credit, ' + label);
    // Named: the budget rises to 1,075, so 970 + 400 - 60 = 1,310.
    assert.deepEqual(estimate(coverage, { amount: 400, label: 'Reimbursement' }), ['ON TRACK', 1310, trust], coverage + ': the credit is named');
    // The opening already leaves out the planned 1,450 because the credit may be that pay. Leaving out the credit too would take it twice.
    assert.deepEqual(estimate(coverage, { amount: 1450, withheldPay: true }), without, coverage + ': the planned pay is already withheld');
  }
}

module.exports = { provePurchaseMarginWithoutUnknownCredit };
