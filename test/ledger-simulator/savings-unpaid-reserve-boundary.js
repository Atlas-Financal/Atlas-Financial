'use strict';

// #2411 (Dot's FINISH, #2307 7591338231): an UNPAID dated reserve that the native backing still carries keeps its claim on the Stack card across
// the pay-period boundary, so the later goal's share and Unallocated stay what the allocator says. A claim the backing cannot know stays unknown
// on the card (never freed as a known zero). Paid and finished retirement is unchanged. Invented figures: a 50.00 dated reserve due day 10, goals
// kite (due day 12, finishes after it) and loom (251.85 each), Savings balance 261.01 dated the day before each read; day 12 is inside the first
// pay period and day 14 is the first day of the next one.
const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const F = require('../../public/forecast');
const { update } = require('./savings-item-remaining');
const { build } = require('./habits');
const { providerId, date } = require('./household');
const { loadStackPage } = require('../lib/budget-page-harness');
const reportedAt = (day, value) => input => {
  const pool = input.payload.plaid_accounts.find(row => row.id === providerId('pool'));
  pool.balance = value.toFixed(2);
  for (const row of input.data.plan.savingsPoolObservation.accounts) row.value = row.accountId === 'savings' ? value : 0;
  input.data.plan.savingsPoolObservation.asOf = date(day);
  for (const key of ['balance_last_update', 'last_update', 'balance_as_of']) if (pool[key] !== undefined) pool[key] = date(day) + 'T12:00:00Z';
};
const reserve = plannedAmount => input => {
  input.data.plan.budget.categories.push({ id: 'dated-kiln', label: 'Invented dated kiln', class: 'reserve', plannedAmount,
    planningDate: date(10), confidence: 'confirmed' });
  input.data.plan.savingsEarmarks.pools[0].goalRefs.push({ kind: 'budget-reserve', id: 'dated-kiln' });
};
const closeKite = input => { input.data.plan.commitments.find(row => row.id === 'kite').settledOn = date(11); };
function tagged(day, cents) {
  const event = build(37, 'savings-card', day), ids = new Set(event.purchases[0].ids);
  for (const row of event.rows) if (ids.has(row.id)) Object.assign(row, { key: 'pool', cents, tags: [72102] });
  event.entries = event.entries.map(entry => ids.has(entry.id) ? { ...entry, key: 'pool', cents } : entry);
  event.purchases = event.purchases.map(row => ({ ...row, key: 'pool', versions: row.versions.map(v => ({ ...v, cents })) }));
  return event;
}
async function read(day, ...edits) {
  const data = await update(Memory.create(), tagged(60, 100), day, 29000, 120, input => [reportedAt(day - 1, 261.01), ...edits].forEach(edit => edit(input)));
  const page = await loadStackPage({ data });
  const savings = page.context().recommendation.payPeriodViews.find(view => view.timelineRole === 'current').stackSummary.savings;
  const advice = F.recommend(data.plan, F.budgetAsOf(data), F.budgetRecommendInputs(data));
  const card = new Map(savings.items.map(item => [item.id.replace(/^(commitment|budget-reserve):/, ''), [item.saved, item.needed]]));
  const native = new Map((advice.savingsFunding.backing.items || []).map(item => [item.id, [item.needed, item.saved]]));
  return { card, native, unallocated: savings.totals.unallocated };
}
async function proveSavingsUnpaidReserveBoundary() {
  // Both sides of the boundary: the reserve keeps its claim and the later goal gets what is left; the card agrees with the allocator.
  for (const day of [12, 14]) {
    const r = await read(day, reserve(50));
    assert.deepEqual(r.card.get('dated-kiln'), [50, 50], `day ${day}: the unpaid reserve keeps its claim on the card`);
    assert.deepEqual(r.native.get('dated-kiln'), [50, 50], `day ${day}: the backing carries it`);
    assert.equal(r.unallocated, 0, `day ${day}: nothing is freed into Unallocated`);
    assert.equal(r.card.get('loom')[0], day === 12 ? 0 : 211.01, `day ${day}: the later goal's share`);
    assert.equal(r.native.get('loom')[1], day === 12 ? 0 : 211.01, `day ${day}: native agrees on the later goal's share`);
  }
  // Finished retirement is unchanged: kite finishes after day 12 and its row is a dash on day 14.
  const finished = await read(14, reserve(50));
  assert.deepEqual(finished.card.get('kite'), [null, null], 'the finished goal still retires');
  // Unknown claim: the card keeps it unknown on both sides, never a known zero (the later goal is not freed).
  for (const day of [12, 14]) {
    const unknown = await read(day, reserve(null));
    assert.deepEqual(unknown.card.get('dated-kiln'), [null, null], `day ${day}: an unknown reserve claim stays unknown`);
    assert.deepEqual(unknown.card.get('loom'), [null, null], `day ${day}: the later goal is not freed by an unknown claim`);
    assert.equal(unknown.unallocated, null, `day ${day}: no unallocated figure is invented`);
  }
  // Owner-closed (paid) retirement is unchanged: with no reserve the later goal gets the pot on both sides, with one it gets what is left.
  for (const day of [12, 14]) {
    const closed = await read(day, closeKite);
    assert.deepEqual(closed.card.get('loom'), [251.85, 251.85], `day ${day}: an owner-closed goal retires as before`);
    assert.equal(closed.unallocated, 9.16, `day ${day}: the unclaimed remainder is unchanged`);
  }
  const closedWithReserve = await read(14, closeKite, reserve(50));
  assert.deepEqual(closedWithReserve.card.get('dated-kiln'), [50, 50], 'owner-closed goal beside an unpaid reserve: the reserve is held');
  assert.equal(closedWithReserve.card.get('loom')[0], 211.01, 'and the later goal gets what is left');
}
module.exports = { proveSavingsUnpaidReserveBoundary };
if (require.main === module) proveSavingsUnpaidReserveBoundary().then(() => console.log('ok'), error => { console.error(error); process.exit(1); });
