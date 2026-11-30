'use strict';

// #1801 (OD-061/062): a savings item's tagged tally carries across pay periods.
// The simulator household normally reads 120 days back, so this case drives
// the live read span instead: the simulator transport reads with the span the
// server would use (Live.livePostedHistoryDays), as the live read does.
// One of the household's own posted purchases carries loom's tag in the first
// pay period, and its tag started before the household's opening read; the
// case reads two paydays later. With the account map's savings
// links the read reaches loom's tag start, and loom's spent is that purchase
// on a cold and a warm process alike. Without them (the old read) the tally is
// withheld: the fault this fixes. Invented household only.
const assert = require('node:assert/strict');
const F = require('../../public/forecast');
const Live = require('../../scripts/live-plan');
const O = require('../../scripts/provider-observe');
const { observation, publish } = require('./replay');
const { world, date } = require('./household');

const seed = 37;
const LOOM_TAG = 72102;
const DAY = 30; // two paydays after the household's first pay period
const TAGGED_ON = date(2);
// Loom's tag started ten days before the household's opening read, so the
// ordinary read never reaches it: only the savings-link read-back does.
const LOOM_FROM = date(-10);

function read(day, withLinks) {
  const input = world(seed, day, []);
  for (const goal of input.data.plan.commitments) goal.sinkingFund = true;
  const tagged = input.payload.transactions.find((tx) => !tx.is_pending && tx.date === TAGGED_ON && Number(tx.amount) > 0);
  assert.ok(tagged, 'the household has a posted purchase on ' + TAGGED_ON);
  tagged.tags = [{ id: LOOM_TAG, name: 'Invented item 2' }];
  input.accountMap.savingsLinks.links.find((l) => l.goalRef.id === 'loom').effectiveFrom = LOOM_FROM;
  const now = input.payload.fetchedAt;
  const span = Live.livePostedHistoryDays(input.data, now, input.identity, withLinks ? input.accountMap : undefined);
  const start = O.lunchMoneyTransactionsUrl(now, span).startDate;
  input.payload.transactions = input.payload.transactions.filter((tx) => tx.is_pending || tx.date >= start);
  input.payload.transactionWindow = { ...input.payload.transactionWindow, startDate: start };
  input.historyDays = span;
  return { input, start, cents: Math.round(Number(tagged.amount) * 100) };
}

async function view(day, withLinks, prior) {
  const { input, start, cents } = read(day, withLinks);
  const { raw, view } = publish(await observation(seed, day, [], undefined, input), prior || null);
  assert.ok(view.qualified, 'the invented reading qualifies on day ' + day);
  const data = raw.data, asOf = F.budgetAsOf(data);
  const advice = F.recommend(data.plan, asOf, F.budgetRecommendInputs(data));
  const funding = F.savingsFundingPublication(advice.savingsFunding, { asOf, advice });
  const tally = funding?.rows.find((row) => row.key === 'commitment:loom')?.commitmentCost?.taggedSpend || null;
  return { raw, view, start, cents, tally };
}

async function proveSavingsTallyCarriesPaydays() {
  const loomFrom = LOOM_FROM;
  assert.ok(TAGGED_ON >= loomFrom, 'the tagged purchase is inside loom\'s tag window');

  const before = await view(DAY, false);
  assert.ok(before.start > loomFrom, 'the old read starts after loom\'s tag start');
  assert.equal(before.tally?.status, 'withheld', 'the old read withholds loom\'s tally (the fault)');

  const cold = await view(DAY, true);
  assert.ok(cold.start <= loomFrom, 'the read reaches back to loom\'s tag start');
  assert.deepEqual([cold.tally?.status, Math.round(cold.tally?.amount * 100)], ['known', cold.cents],
    'cold process: loom\'s tally is the tagged purchase');
  assert.notEqual(cold.tally?.trust, 'verified', 'and is never called verified');
  assert.equal(cold.view.retained, false, 'a current reading, not a retained one');

  const { raw: yesterday } = await view(DAY - 1, true);
  const warm = await view(DAY, true, yesterday);
  assert.deepEqual(warm.tally, cold.tally, 'warm process: the same tally');
  assert.equal(warm.view.retained, false, 'warm process: today\'s reading, not yesterday\'s');
  assert.deepEqual(warm.view.amounts, cold.view.amounts, 'warm and cold processes publish the same figures');
}

module.exports = { proveSavingsTallyCarriesPaydays };
