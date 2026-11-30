'use strict';

// #1767 part 1: every savings item on the current Savings card opens, whether
// or not it has a live tag pair. On the simulator household (seed 37) both
// goals are sinking funds; loom keeps its tag and one of the household's own
// posted purchases carries it; an added goal, lute, is untagged by the
// household's choice. Kite, due later this period, stays listed (#1802).
// Every visible item gets its open sheet. Loom lists its
// tagged row; untagged lute has no tagged tally; lute tagged with a tag no row
// carries shows the existing empty state (Spent $0). Whether lute is tagged
// changes nothing else: every simulator figure, the card's items and totals and
// loom's sheet are the same either way. Invented household only.
const assert = require('node:assert/strict');
const F = require('../../public/forecast');
const { observation, publish } = require('./replay');
const { world, date } = require('./household');

const seed = 37;
const day = 5;
const LOOM_TAG = 72102;
const LUTE_TAG = 72104;
const LUTE = { id: 'lute', date: '2027-01-15', label: 'Invented lute', amount: 120, confidence: 'confirmed', sinkingFund: true };

async function card(luteTagged) {
  const input = world(seed, day, []);
  for (const goal of input.data.plan.commitments) goal.sinkingFund = true;
  input.data.plan.commitments.push({ ...LUTE });
  const tagged = input.payload.transactions.find((tx) => !tx.is_pending && Number(tx.amount) > 0);
  tagged.tags = [{ id: LOOM_TAG, name: 'Invented item 2' }];
  if (luteTagged) {
    input.payload.tags.push({ id: LUTE_TAG, name: 'Invented item 4' });
    input.accountMap.savingsLinks.links.push({ tagId: LUTE_TAG, goalRef: { kind: 'commitment', id: LUTE.id },
      occurrenceDate: LUTE.date, effectiveFrom: date(0), effectiveThrough: date(180) });
  }
  const { raw, view } = publish(await observation(seed, day, [], undefined, input), null);
  assert.ok(view.qualified, 'the invented reading qualifies');
  const data = raw.data;
  const advice = F.recommend(data.plan, F.budgetAsOf(data), F.budgetRecommendInputs(data));
  const savings = advice.payPeriodViews.find((p) => p.timelineRole === 'current').stackSummary.savings;
  return { view, savings, taggedDate: tagged.date, taggedAmount: Number(tagged.amount) };
}

async function proveEverySavingsItemOpens() {
  const untagged = await card(false);
  const tagged = await card(true);
  for (const [name, c] of [['lute untagged', untagged], ['lute tagged', tagged]]) {
    const keys = c.savings.items.map((item) => item.id);
    // #1802: kite (due 2026-10-21, inside this 10-09..10-22 period) stays on the card until two weeks after its date.
    assert.deepEqual(keys, ['commitment:kite', 'commitment:loom', 'commitment:lute'], name + ': every goal is on the card');
    for (const key of keys) {
      assert.equal((c.savings.details || []).filter((d) => d.key === key).length, 1, name + ': ' + key + ' opens');
    }
    const loom = c.savings.details.find((d) => d.key === 'commitment:loom').commitmentCost.taggedSpend;
    assert.equal(loom.status, 'known', name + ': loom has its tagged tally');
    assert.deepEqual(loom.recon.map((row) => [row.date, row.amount]), [[c.taggedDate, c.taggedAmount]], name + ': loom lists its one tagged row');
    assert.equal(loom.amount, c.taggedAmount, name + ': at the row amount');
  }
  const luteOf = (c) => c.savings.details.find((d) => d.key === 'commitment:lute');
  assert.equal(luteOf(untagged).commitmentCost.taggedSpend, undefined, 'untagged lute opens with no tagged tally');
  assert.deepEqual(luteOf(untagged).memberDetails, [], 'and no member lines');
  assert.equal(luteOf(tagged).commitmentCost.taggedSpend.status, 'known', 'tagged lute has its tally');
  assert.equal(luteOf(tagged).commitmentCost.taggedSpend.amount, 0, 'with no rows: the existing empty state');

  // Whether lute is tagged moves nothing else.
  assert.deepEqual(untagged.view.amounts, tagged.view.amounts, 'every simulator figure is the same either way');
  assert.deepEqual(untagged.savings.items, tagged.savings.items, 'the card items are the same either way');
  assert.deepEqual(untagged.savings.totals, tagged.savings.totals, 'the card totals are the same either way');
  assert.deepEqual(untagged.savings.details.find((d) => d.key === 'commitment:loom'),
    tagged.savings.details.find((d) => d.key === 'commitment:loom'), "loom's sheet is the same either way");
}

module.exports = { proveEverySavingsItemOpens };
