'use strict';
/* A card whose feed is silent for a day keeps yesterday's reading on the page, estimated and at its own date.
 * `node test/test-card-silent-day.js`
 *
 * Invented world: pay period 2026-09-18 to 10-01, pay 1000, no budget lines, one card with a 25 minimum due 09-20. On 09-19 every feed
 * answers. On 09-20 every account answers except this card. By hand: the card holds the larger of its known purchases and its minimum,
 * never both (amendment 3.8), so Surplus on the silent day is 1000 - 240 = 760, or 1000 - 440 = 560, whatever was paid back of them. With
 * nothing kept the purchases are unknown and only the 25 is held: 975. Nobody has proved a zero payment, so nothing marks the minimum paid.
 * The card prints what it would print had it answered with the same purchases: yesterday's 240, less what today shows as paid.
 * Both households are read: every other card known at zero, and the other cards never read (their gap is not this card's).
 */
const assert = require('node:assert/strict');
const Forecast = require('../public/forecast');
const Live = require('../scripts/live-plan');
const Memory = require('../scripts/server-observation-memory');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const { withInventedCards } = require('./lib/invented-card-evidence');
const { loadStackPage } = require('./lib/budget-page-harness');
const { walk } = require('./lib/served-visibility');

const CARD = 'travelvisa', HOUSEHOLD = 4021, context = { accountMap: 'invented map', categoryMapping: [] };
const FIRST = '2026-09-19', SILENT = '2026-09-20', NEXT = '2026-09-21';
let checks = 0, failed = 0;
const same = (actual, expected, label) => {
  checks++;
  try { assert.deepEqual(actual, expected); } catch { failed++; console.log('  FAIL  ' + label + ': ' + JSON.stringify(actual) + ', expected ' + JSON.stringify(expected)); }
};
function reading(asOf, { charges = [], paid = 0, silent = false, othersKnown = true } = {}) {
  const input = world([...charges.map(([amount, date], i) => ['card', amount, date, 'purchase', { id: 88101 + i }]),
    ...(paid ? [['bills', paid, FIRST, 'cash', { id: 88190, notes: 'card payment: Travel Visa' }]] : [])], { asOf, minimumDate: SILENT });
  const { payload } = input;
  input.data.plan.income[0].amount = 1000;
  input.data.plan.budget.categories = [];
  Object.assign(payload, { categories: [], tags: [] });
  payload.pendingCoverage.truncated = false;
  for (const account of payload.accounts) account.last_fetch = payload.fetchedAt;
  if (silent) delete payload.accounts.find(account => account.id === 3004).last_fetch;
  const { data } = Live.fromObservation(input);
  if (othersKnown) data.debts = withInventedCards(asOf, data.debts);
  return { data, evidence: { schema: Memory.SCHEMA, payload }, checkedAt: payload.fetchedAt };
}
// Each reading is served first (with what the memory kept of the earlier ones), then published, as the server does.
function serve(...readings) {
  const memory = Memory.create();
  let served;
  for (const { data, evidence, checkedAt } of readings) {
    served = memory.withLastKnownCardActivity(context, HOUSEHOLD, checkedAt, data);
    memory.publish('latest-source', evidence, { context, householdAccountId: HOUSEHOLD, lastBudgetAccountId: HOUSEHOLD,
      credentialSource: 'env', data, checkedAt }, undefined, Forecast.cardActivityForDisplay(data));
  }
  return served;
}
function read(data) {
  const advice = Forecast.recommend(data.plan, Forecast.budgetAsOf(data), Forecast.budgetRecommendInputs(data));
  const { stackSummary } = advice.payPeriodViews.find(view => view.role === 'active');
  return { advice, surplus: stackSummary.surplus, line: stackSummary.credit.lines.find(line => line.id === CARD) };
}
const figure = value => [value.amount, value.trust];
const DASH = [null, 'unavailable'];
const bought = (amount, date = '2026-09-18') => [amount, date];

(async () => {
  for (const othersKnown of [true, false]) {
    const name = othersKnown ? 'other cards at zero' : 'other cards never read';
    const at = (asOf, options) => reading(asOf, { ...options, othersKnown });
    const silent = at(SILENT, { silent: true });

    for (const amount of [240, 440]) {
      const first = at(FIRST, { charges: [bought(amount)] }), data = serve(first, silent);
      const { advice, line, surplus } = read(data), alone = read(silent.data);
      const label = name + ', ' + amount + ' yesterday';
      same(figure(line.spent), [amount, 'estimated'], label + ': Spent');
      same([line.activityObservedAt, line.activity.asOf], ['2026-09-19T18:00:00Z', FIRST], label + ': at its own date');
      same(figure(line.stillToPayBack), [amount, 'estimated'], label + ': still owing');
      same([line.paidBack.trust, line.minimumPaid.amount, line.minimumPaid.trust, line.minimumCovered.value],
        ['estimated', 0, 'estimated', false], label + ': no zero is proved, no minimum is paid');
      const held = 1000 - amount;
      same([surplus.amount, surplus.terms.household + surplus.terms.credit], [held, amount], label + ': Surplus, the purchases counted once');
      same(alone.surplus.amount, 975, label + ': with nothing kept, only the minimum');
      same(figure(line.deduction), [0, 'estimated'], label + ': the 25 is inside the purchases, not on top');
      const answers = read(at(SILENT, { charges: [bought(amount)] }).data);
      same(answers.surplus.amount, held, label + ': control, Surplus when the card answers');
      // One figure is left out: how much more the card could absorb follows its balance, and the two invented worlds differ in that balance.
      const plan = ({ advice: { paydayAllocation, plannedDebt, weekly, currentPeriodAction } }) => ({ plannedDebt, weekly, currentPeriodAction,
        paydayAllocation: { ...paydayAllocation, extraDebt: { ...paydayAllocation.extraDebt, absorbable: null } } });
      for (const [key, value] of Object.entries(plan(answers))) same(plan({ advice })[key], value, label + ': ' + key + ' as when the card answers');

      const page = await loadStackPage({ data: structuredClone(data) });
      const row = walk(page.blockHtml('credit')).text, sheet = walk(page.sandbox.StackSheet.html(page.context(), 'card:' + CARD)).text;
      same([row.includes('Invented travelvisa | $400 | $0 | / $' + amount + ' |'), sheet.includes('Spent | $' + amount + ' |'), sheet.includes('As of Sep 19')],
        [true, true, true], label + ': the row and the opened card print it with its date');
    }

    const day1 = at(FIRST, { charges: [bought(240)] });
    same(figure(read(serve(day1, silent, at(NEXT, { silent: true }))).line.spent), [240, 'estimated'], name + ': a second silent day');
    same(figure(read(serve(silent)).line.spent), DASH, name + ': nothing kept, a dash');
    same(figure(read(serve(day1, at('2026-10-04', { silent: true }))).line.spent), DASH, name + ': another pay period, a dash');

    const fresh = read(serve(day1, at(SILENT)));
    same([...figure(fresh.line.spent), fresh.line.activityObservedAt, fresh.surplus.amount], [0, 'calculated', undefined, 975],
      name + ': the card answers with nothing, a fresh zero stays a zero');

    // 25 from Bills, seen on both days: paid, and 240 - 25 is still owing.
    const paid = read(serve(at(FIRST, { charges: [bought(240)], paid: 25 }), at(SILENT, { silent: true, paid: 25 }))).line;
    same([...figure(paid.spent), paid.paidBack.amount, paid.stillToPayBack.amount, paid.minimumCovered.value], [240, 'estimated', 25, 215, true],
      name + ': a posted minimum stays paid');
    // The Bills account answers today and no longer shows yesterday's 25. The 240 spent may stand; nothing today proves a payment, so the
    // minimum is not covered and nothing is counted as paid: 0, an estimate, and 240 still owing, on the row and on the opened card.
    const first = at(FIRST, { charges: [bought(240)], paid: 25 }), goneData = serve(first, silent), gone = read(goneData);
    same([read(first.data).line.minimumCovered.value, read(first.data).line.paidBack.amount], [true, 25], name + ': control, paid and covered yesterday');
    same([...figure(gone.line.spent), gone.line.activityObservedAt], [240, 'estimated', '2026-09-19T18:00:00Z'], name + ': payment gone, Spent');
    same([gone.line.minimumCovered.value, gone.line.minimumPaid.amount, gone.line.minimumRemainder?.amount], [false, 0, 25],
      name + ': payment gone, yesterday\'s covered minimum is not kept');
    same([figure(gone.line.paidBack), figure(gone.line.stillToPayBack), gone.line.activity.payments, gone.surplus.amount], [[0, 'estimated'], [240, 'estimated'], [], 760],
      name + ': payment gone, no paid figure is kept');
    const gonePage = await loadStackPage({ data: structuredClone(goneData) });
    same(walk(gonePage.sandbox.StackSheet.html(gonePage.context(), 'card:' + CARD)).text.includes('Spent | $240 | Paid back | $0 | Still owing | $240'), true,
      name + ': payment gone, the opened card');
    // Another payment today than the kept reading knew: today's payment stands, on the row and on the opened card alike, and it reads as the
    // card itself would had it answered. By hand: still owing is 240 less today's payment, the minimum of 25 is met by today's payment only.
    for (const [before, now, owing, minimumPaid, covered] of [[25, 10, 230, 10, false], [0, 25, 215, 25, true], [60, 10, 230, 10, false],
      [240, 10, 230, 10, false], [10, 300, 0, 25, true], [25, 0, 240, 0, false]]) {
      const label = name + ', paid ' + before + ' then ' + now, charges = [bought(240)];
      const data = serve(at(FIRST, { charges, paid: before }), at(SILENT, { silent: true, paid: now })), got = read(data);
      same([got.line.spent.amount, figure(got.line.paidBack), figure(got.line.stillToPayBack)], [240, [now, 'estimated'], [owing, 'estimated']], label + ': the pair');
      same([got.line.minimumPaid.amount, got.line.minimumCovered.value, got.line.targetCovered.value], [minimumPaid, covered, owing === 0], label + ': the minimum');
      same(got.line.activity.payments.map(row => row.amount), now ? [now] : [], label + ': the payments listed');
      const answers = read(at(SILENT, { charges, paid: now }).data);
      same([got.surplus.amount, got.advice.weekly], [answers.surplus.amount, answers.advice.weekly], label + ': Surplus and weekly as when the card answers');
      if (now <= 240) same(got.surplus.amount, 760, label + ': a repayment of counted purchases takes nothing more off');
      const print = async served => {
        const page = await loadStackPage({ data: structuredClone(served) });
        const row = walk(page.blockHtml('credit')).text.match(/Invented travelvisa \| \$\d+ \| (\S+) \| \/ (\S+)/);
        const sheet = walk(page.sandbox.StackSheet.html(page.context(), 'card:' + CARD)).text.match(/Spent \| (\S+) \| Paid back \| (\S+) \| Still owing \| (\S+)/);
        return [row?.slice(1), sheet?.slice(1)];
      };
      const wanted = [['$' + now, '$240'], ['$240', '$' + now, '$' + owing]];
      same(await print(data), wanted, label + ': the row and the opened card print one pair');
      same(await print(at(SILENT, { charges, paid: now }).data), wanted, label + ': as the card itself prints when it answers');
    }
    // One posted row arrives without the feed's proof, its category not confirmed yet: yesterday's total is out of date.
    const newer = read(serve(day1, at(SILENT, { silent: true, charges: [bought(240), bought(12, SILENT)] }))).line;
    same(figure(newer.spent), DASH, name + ': a new purchase contradicts the kept total');
    same(figure(read(serve(day1, at(SILENT, { silent: true, charges: [bought(240)] }))).line.spent), [240, 'estimated'],
      name + ': the same purchase again contradicts nothing');
  }
  console.log(checks + ' checks, ' + failed + ' failed');
  if (!failed) console.log('PASS a silent card keeps yesterday\'s reading, estimated and dated');
  process.exit(failed ? 1 : 0);
})().catch(error => { console.error(error); process.exit(1); });
