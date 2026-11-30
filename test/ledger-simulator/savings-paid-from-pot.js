'use strict';

// #1804 (Dale, #821 7263504039): a purchase carrying an exact savings-item tag
// is paid from that item's pot. The simulator's own park-return event moves
// money from Bills into Savings and back from Savings into Bills (own-account
// moves, neutral under #1681), then makes a Bills purchase. Tagged to loom,
// that purchase shows on loom's tally and leaves Balance After Deductions and
// the Stack surplus exactly where they are with no event at all. The same
// event untagged is ordinary spending, and the item counts nothing. Invented
// household only; Atlas reads the tag and matches nothing else (rule 17).
const assert = require('node:assert/strict');
const F = require('../../public/forecast');
const { build } = require('./habits');
const { observation, publish } = require('./replay');
const { world } = require('./household');

const seed = 37;
const DAY = 6;
const LOOM_TAG = 72102;

// The park-return event, its Bills purchase carrying loom's tag or no tag.
// The purchase and both moves are sized to the given cents, so a case can make
// it larger than the Household budget's remaining room.
function parkReturn(tagged, cents) {
  const event = build(seed, 'park-return', 1);
  const bought = new Set(event.purchases.flatMap((p) => p.ids));
  assert.equal(bought.size, 1, 'park-return makes one Bills purchase');
  const size = (row) => ({ ...row, cents: Math.sign(row.cents) * cents });
  event.rows = event.rows.map((row) => ({ ...size(row), ...(bought.has(row.id) ? { tags: tagged ? [LOOM_TAG] : [] } : {}) }));
  event.entries = event.entries.map(size);
  event.purchases = event.purchases.map((p) => ({ ...p, versions: p.versions.map((v) => ({ ...v, cents })) }));
  event.transfers = event.transfers.map((t) => ({ ...t, cents }));
  return event;
}

async function read(events) {
  const input = world(seed, DAY, events);
  for (const goal of input.data.plan.commitments) goal.sinkingFund = true;
  const { raw, view } = publish(await observation(seed, DAY, events, undefined, input), null);
  assert.ok(view.qualified, 'the invented reading qualifies');
  const data = raw.data, asOf = F.budgetAsOf(data);
  const advice = F.recommend(data.plan, asOf, F.budgetRecommendInputs(data));
  const funding = F.savingsFundingPublication(advice.savingsFunding, { asOf, advice });
  const tally = funding?.rows.find((row) => row.key === 'commitment:loom')?.commitmentCost?.taggedSpend || null;
  const active = advice.payPeriodViews.find((v) => v.role === 'active');
  return { view, tally, itemTerm: active?.stackSummary?.surplus?.terms?.savingsItemSpending };
}

async function proveSavingsPaidFromPot() {
  const none = await read([]);
  assert.ok(Number.isInteger(none.view.amounts.bad) && Number.isInteger(none.view.amounts.surplus),
    'with no event both period figures are published');

  // Larger than the whole Household budget's remaining room, so untagged it must lower the surplus.
  const cents = none.view.amounts.householdHold - none.view.amounts.spending + 5000;
  const paid = await read([parkReturn(true, cents)]);
  assert.deepEqual([paid.view.amounts.bad, paid.view.amounts.surplus], [none.view.amounts.bad, none.view.amounts.surplus],
    'the tagged purchase funded from Savings leaves both period figures unchanged');
  assert.equal(paid.itemTerm, undefined, 'no savings-item term is deducted');
  assert.deepEqual([paid.tally?.status, Math.round(paid.tally?.amount * 100)], ['known', cents],
    'loom shows the purchase');
  assert.notEqual(paid.tally?.trust, 'verified', 'and never calls it verified');
  assert.equal(paid.view.amounts.income, none.view.amounts.income, 'the Savings -> Bills move is not income');

  const plain = await read([parkReturn(false, cents)]);
  assert.deepEqual([plain.tally?.status, plain.tally?.amount], ['known', 0], 'untagged, loom counts nothing');
  assert.equal(plain.view.amounts.spending, none.view.amounts.spending + cents, 'untagged, it is ordinary spending');
  const lowered = none.view.amounts.bad - plain.view.amounts.bad;
  assert.ok(lowered >= 5000 && lowered <= cents, 'untagged, it lowers Balance After Deductions');
  assert.equal(none.view.amounts.surplus - plain.view.amounts.surplus, lowered, 'and the surplus by the same amount');
  return { none: none.view.amounts, paid: paid.view.amounts, plain: plain.view.amounts, cents };
}

module.exports = { proveSavingsPaidFromPot };
