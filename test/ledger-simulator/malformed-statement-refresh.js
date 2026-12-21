'use strict';

// #1890: one malformed card statement occurrence must stay strictly refused
// without aborting refresh for unrelated cash, spending and obligations, and
// without substituting a scheduled or carried minimum. Invented household only.
const { withSimulatorCardEvidence } = require('../lib/invented-card-evidence');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const { readForecastSource } = require('../lib/engine-source');
const F = require('../../public/forecast');
const Live = require('../../scripts/live-plan');
const { world, date } = require('./household');
const { fetchPayload } = require('./transport');
const { replay, publish, observation, cents } = require('./replay');

const UNTOUCHED = [
  'income',
  'cash',
  'groceries',
  'spending',
  'householdHold',
  'goalKiteSpent',
  'goalLoomSpent',
  'cardPaid',
  'cardSpent',
  'linePaid',
  'otherIncome',
];
const WITHHELD = ['cardMinimum', 'cardTarget', 'cardRemainder', 'billLoad', 'billPaid', 'bad', 'surplus', 'billsEnd'];

function compileMutantForecast(anchor, replacement) {
  const file = path.join(__dirname, '..', '..', 'public', 'forecast.js');
  const source = readForecastSource(file);
  assert.equal(source.split(anchor).length, 2, 'mutant anchor found once');
  const mod = new Module(file, module);
  mod.filename = file;
  mod.paths = Module._nodeModulePaths(path.dirname(file));
  mod._compile(source.replace(anchor, replacement), file.replace(/\.js$/, '-mutant-1890.js'));
  return mod.exports;
}

async function proveMalformedStatementRefresh() {
  const seed = 73;
  const day = 5; // 2026-10-14 (the retired known-failure witness day; pay period 2026-10-09..2026-10-22, minimum due 2026-10-18)
  const weeklyBalance = (raw) => cents(raw.data.plan.startingCash.breakdown.find((b) => b.id === 'chequing-b')?.value);

  // Clean controls on day - 1 and day.
  const priorRun = await replay(seed, day - 1, []);
  const prior = priorRun.view;
  const cleanRun = await replay(seed, day, []);
  const clean = cleanRun.view;
  assert.ok(prior.qualified && clean.qualified, 'control: clean replays qualify');
  assert.notEqual(weeklyBalance(cleanRun.raw), weeklyBalance(priorRun.raw), 'control: Weekly cash advances between yesterday and today');
  assert.ok(clean.amounts.groceries > prior.amounts.groceries, 'control: groceries advance between yesterday and today');
  for (const key of [...UNTOUCHED, ...WITHHELD]) {
    assert.equal(typeof clean.amounts[key], 'number', 'control: clean ' + key + ' is numeric');
  }
  assert.ok(clean.bills.some((b) => b.id === 'sim-card-minimum' && b.remaining === clean.amounts.cardMinimum),
    'control: clean active period carries sim-card-minimum');

  // 1. Cold replay with malformed-statement: unrelated evidence publishes; affected minimum & dependent totals withhold.
  const cold = (await replay(seed, day, [], 'malformed-statement')).view;
  assert.equal(cold.qualified, true, 'cold: refresh completes and qualifies');
  assert.equal(cold.exception, null, 'cold: no unhandled refresh exception');
  assert.equal(cold.retained, false, 'cold: nothing retained on a cold start');
  assert.equal(cold.publishedAsOf, date(day), 'cold: publishes current day');
  for (const key of UNTOUCHED) {
    assert.equal(cold.amounts[key], clean.amounts[key], 'cold: unrelated ' + key + ' matches clean');
  }
  for (const key of WITHHELD) {
    assert.equal(cold.amounts[key], null, 'cold: dependent ' + key + ' is withheld');
  }
  for (const key of ['bad', 'surplus', 'billLoad', 'billsEnd', 'cardTarget', 'cardRemainder']) {
    assert.ok(['unavailable', 'unknown'].includes(cold.trust[key]), 'cold: ' + key + ' trust is unavailable/unknown');
  }
  assert.ok(!cold.bills.some((b) => b.id === 'sim-card-minimum'),
    'cold: malformed card minimum is withheld (no substituted plan minimum)');
  for (const id of ['bell', 'kiln', 'sim-line-minimum', 'sim-second-minimum']) {
    const cleanBill = clean.bills.find((b) => b.id === id);
    const coldBill = cold.bills.find((b) => b.id === id);
    assert.ok(coldBill && coldBill.remaining === cleanBill.remaining && coldBill.paid === cleanBill.paid,
      'cold: unrelated obligation/bill ' + id + ' remains intact');
  }
  assert.deepEqual(cold.moves, [], 'cold: no money-move instruction with withheld minimum');

  // 2. Warm replay with qualified yesterday in memory: today's unrelated cash & obligations still advance (never stale yesterday).
  const warmRun = await replay(seed, day, [], 'malformed-statement', priorRun.raw);
  const warm = warmRun.view;
  assert.equal(warm.qualified, true, 'warm: refresh completes and qualifies');
  assert.equal(warm.exception, null, 'warm: no unhandled refresh exception');
  assert.equal(warm.retained, false, 'warm: does not fall back to stale yesterday picture');
  assert.equal(warm.sourceDay, day, 'warm: advances to today');
  assert.equal(warm.publishedAsOf, date(day), 'warm: published date advances to today');
  assert.notEqual(weeklyBalance(warmRun.raw), weeklyBalance(priorRun.raw), 'warm: Weekly cash advances past yesterday');
  assert.equal(weeklyBalance(warmRun.raw), weeklyBalance(cleanRun.raw), 'warm: Weekly cash equals today clean balance');
  assert.equal(warm.amounts.cash, clean.amounts.cash, 'warm: Bills cash equals today clean balance');
  assert.equal(warm.amounts.groceries, clean.amounts.groceries, 'warm: groceries equal today clean total');
  for (const key of UNTOUCHED) {
    assert.equal(warm.amounts[key], clean.amounts[key], 'warm: unrelated ' + key + ' matches clean');
  }
  for (const key of WITHHELD) {
    assert.equal(warm.amounts[key], null, 'warm: dependent ' + key + ' stays withheld');
  }
  assert.ok(!warm.bills.some((b) => b.id === 'sim-card-minimum'),
    'warm: malformed card minimum is withheld without substituting yesterday or plan minimum');
  assert.deepEqual(warm.moves, [], 'warm: no money-move instruction with withheld minimum');

  // 3. Good occurrence on the same card (October valid, November malformed): October publishes its
  // valid statement minimum, while November is withheld and December does not carry October over November.
  const sameCardInput = world(seed, day, []);
  sameCardInput.payload = await fetchPayload(sameCardInput.payload, day, null, sameCardInput.previousWeekly, sameCardInput.historyDays);
  sameCardInput.data.plan.obligations[0].statementOccurrences = [
    { scheduledDate: '2026-10-18', dueDate: '2026-10-19', minimum: 45.17, currency: 'cad', confidence: 'confirmed' },
    { scheduledDate: '2026-11-18', dueDate: '2026-11-19', minimum: null, currency: 'cad', confidence: 'confirmed' },
  ];
  const sameCardLive = Live.fromObservation(sameCardInput);
  assert.equal(sameCardLive.data.liveOverlay.applied, true, 'same-card: live overlay applies');
  // Dec 18 card evidence ruling. Supply known zeroes for absent roster cards.
  withSimulatorCardEvidence(sameCardLive.data, F);
  const sameCardOpts = F.budgetRecommendInputs(sameCardLive.data, { periods: [], settlementEvidence: null });
  const sameCardAdvice = F.recommend(sameCardLive.data.plan, sameCardLive.data.meta.asOf, sameCardOpts);
  const active = sameCardAdvice.payPeriodViews.find((v) => v.role === 'active');
  const cardLine = active.stackSummary.credit.lines.find((l) => l.id === 'travelvisa');
  assert.equal(cents(cardLine.minimum.amount), 4517, 'same-card: valid October statement minimum publishes ($45.17)');
  assert.equal(cents(active.liveCurrentBalance), clean.amounts.cash, 'same-card: current cash matches clean');
  assert.equal(typeof active.periodBillLoad, 'number', 'same-card: October bill load publishes with valid Oct statement');
  assert.equal(typeof active.balanceAfterDeductions, 'number', 'same-card: October BAD publishes with valid Oct statement');
  assert.equal(sameCardAdvice.weekly, null, 'same-card: multi-month weekly cap withholds for malformed November statement');
  assert.equal(sameCardAdvice.scheduledAmounts?.status, 'unavailable', 'same-card: horizon scheduledAmounts is unavailable');
  assert.ok(sameCardAdvice.scheduledAmounts.issues.includes('statement-occurrence-invalid'),
    'same-card: horizon scheduledAmounts names statement-occurrence-invalid');
  const novEvents = F.expandEvents(sameCardLive.data.plan, '2026-11-01', '2026-12-31').filter((e) => e.id === 'sim-card-minimum');
  assert.deepEqual(novEvents, [], 'same-card: malformed November and post-November December emit no fallback or carried minimum');

  // 4. Negative / mutation proof: dropping invalid records instead of withholding would substitute the plan minimum.
  const mutant = compileMutantForecast(
    'if (st.rowInvalid || invalidItem) return',
    'if (false) return'
  );
  const mutantInput = world(seed, day, []);
  mutantInput.data.plan.obligations[0].statementOccurrences = [{ scheduledDate: 'unreadable', minimum: null }];
  const leaked = mutant.expandEvents(mutantInput.data.plan, '2026-10-09', '2026-10-22')
    .filter((e) => e.id === 'sim-card-minimum');
  assert.equal(leaked.length, 1, 'mutant: dropping invalid-statement refusal leaks a substituted fallback minimum');
  assert.equal(Math.round(-leaked[0].amount * 100), clean.amounts.cardMinimum,
    'mutant: leaked fallback equals the plan minimum that our real guard withholds');

  return { seed, day, coldCash: cold.amounts.cash, warmCash: warm.amounts.cash };
}

module.exports = { proveMalformedStatementRefresh };
