'use strict';

// Dot's FINISH (#2307 7575028711): qualified Savings cash that left after its balance reading reduces that pot exactly once, whether the
// goal names a pool or not, and the Stack card and the native allocation say the same. Invented figures only: kite and loom 251.85;
// loom's 28.99 card purchase paid from Savings (day 3); an 80.00 Savings debit tagged to kite.
const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const F = require('../../public/forecast');
const { update } = require('./savings-item-remaining');
const { cardPurchase } = require('./savings-item-remaining-fixture');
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
const markPending = input => { for (const row of input.payload.transactions) if ((row.tag_ids || []).includes(72101)) row.is_pending = true; };
const reserveReadAt = day => input => {
  const account = input.payload.plaid_accounts.find(row => row.id === providerId('reserve'));
  for (const key of ['balance_last_update', 'last_update', 'balance_as_of']) if (account[key] !== undefined) account[key] = date(day) + 'T12:00:00Z';
};
const moveDebitTo = (event, key) => {
  for (const row of event.rows) if (row.key === 'pool') row.key = key;
  event.entries = event.entries.map(entry => entry.key === 'pool' ? { ...entry, key } : entry);
  return event;
};
const unpaidPurchase = () => {
  const event = cardPurchase(), legs = new Set(event.transfers.flatMap(move => [move.debit, move.receipt]));
  event.rows = event.rows.filter(row => !legs.has(row.id));
  event.entries = event.entries.filter(entry => !legs.has(entry.id));
  event.transfers = [];
  return event;
};
// The payment leg itself also carries the goal tag: the same debit must leave the pot once, not directly and as a card payment.
const taggedPaymentPurchase = () => {
  const event = cardPurchase(), legs = new Set(event.transfers.map(move => move.debit));
  for (const row of event.rows) if (legs.has(row.id)) row.tags = [72102];
  return event;
};
const omitCoverageRule = input => { delete input.data.plan.cardPurchaseCoverage; };
const unpool = input => { for (const pool of input.data.plan.savingsEarmarks.pools) pool.goalRefs = []; };
function debit(day, cents) {
  const event = build(37, 'savings-card', day), ids = new Set(event.purchases[0].ids);
  for (const row of event.rows) if (ids.has(row.id)) Object.assign(row, { key: 'pool', cents, tags: [72101] });
  event.entries = event.entries.map(entry => ids.has(entry.id) ? { ...entry, key: 'pool', cents } : entry);
  event.purchases = event.purchases.map(row => ({ ...row, key: 'pool', versions: row.versions.map(v => ({ ...v, cents })) }));
  return event;
}
async function read(event, day, ...edits) {
  const data = await update(Memory.create(), event, day, 29000, 120, input => edits.forEach(edit => edit(input)));
  const page = await loadStackPage({ data });
  const card = page.context().recommendation.payPeriodViews.find(view => view.timelineRole === 'current').stackSummary.savings;
  const advice = F.recommend(data.plan, F.budgetAsOf(data), F.budgetRecommendInputs(data));
  return {
    card: new Map(card.items.map(item => [item.id.replace('commitment:', ''), item.saved])),
    native: new Map((advice.savingsFunding.backing.items || []).map(item => [item.id, item.saved])),
    unallocated: card.totals.unallocated,
  };
}
async function proveSavingsAfterReadingCash() {
  const cases = [
    // [label, event, read day, edits, other-goal share (loom) both readers must show]
    ['open card purchase paid after the reading, pool-named', cardPurchase(), 5, [reportedAt(2, 290)], 9.16],
    ['open card purchase paid after the reading, unpooled', cardPurchase(), 5, [reportedAt(2, 290), unpool], 9.16],
    ['open tagged debit after the reading, pool-named', debit(5, 8000), 6, [reportedAt(4, 290)], 38.15],
    ['open tagged debit after the reading, unpooled', debit(5, 8000), 6, [reportedAt(4, 290), unpool], 38.15],
    ['finished tagged debit after the reading, pool-named', debit(12, 8000), 13, [reportedAt(11, 290)], 210],
    ['finished tagged debit after the reading, unpooled', debit(12, 8000), 13, [reportedAt(11, 290), unpool], 210],
    // Control: the debit is already in the reported balance (reading dated after it), so nothing leaves twice.
    ['open tagged debit already in the balance, unpooled', debit(5, 8000), 8, [reportedAt(7, 290), unpool], 118.15],
    // Controls (unpooled, loom share both readers). A pending row is not proof cash left: unchanged from before this fix.
    ['pending tagged debit is not promoted', debit(5, 8000), 6, [reportedAt(4, 290), unpool, markPending], 118.15],
    ['the same debit once posted leaves the pot', debit(5, 8000), 7, [reportedAt(4, 290), unpool], 38.15],
    // Another payer's debit never reduces Savings.
    ['debit from another account', moveDebitTo(debit(5, 8000), 'weekly'), 6, [reportedAt(4, 290), unpool], 118.15],
    // Split cutoffs: each account uses its own reading date; a proof for one account never resolves the other.
    ['second account read after its debit (already reflected)', moveDebitTo(debit(5, 8000), 'reserve'), 6, [reportedAt(4, 290), reserveReadAt(6), unpool], 118.15],
    ['second account read before its debit', moveDebitTo(debit(5, 8000), 'reserve'), 6, [reportedAt(4, 290), reserveReadAt(3), unpool], 38.15],
    // One debit that is both tagged and a card payment counts once.
    ['direct tag plus card payment leg counts once', taggedPaymentPurchase(), 5, [reportedAt(2, 290), unpool], 9.16],
  ];
  for (const [label, event, day, edits, loom] of cases) {
    const got = await read(event, day, ...edits);
    assert.equal(got.card.get('loom'), loom, `${label}: Stack card loom share`);
    assert.equal(got.native.get('loom'), loom, `${label}: native loom share`);
    // Ruling 2026-12-19 (forecast-savings.js R40): no Unallocated figure while a Savings movement is pending, since it would ignore the
    // pending debit. In the pending case the goal share (118.15) is still before that 80 debit, which is why Unallocated is withheld (null).
    // By hand: 290 poured into kite 171.85 + loom 118.15 = 290, but the 80 may still leave the pot, so no zero is claimed. Every other case: 0.
    const expectedUnallocated = label === 'pending tagged debit is not promoted' ? null : 0;
    assert.equal(got.unallocated, expectedUnallocated, `${label}: ${expectedUnallocated === null ? 'Unallocated withheld while the debit is pending' : 'no unallocated cash'}`);
  }
  // A valid reading dated the SAME day as the Savings payment: order against the reading is unknown, so BOTH readers hold the
  // unpooled goal (card and native withhold its share); neither publishes a deducted amount.
  const sameDay = await read(cardPurchase(), 5, reportedAt(3, 290), unpool);
  assert.equal(sameDay.card.get('loom'), null, 'same-day payment: card holds the share');
  assert.equal(sameDay.native.get('loom') ?? null, null, 'same-day payment: native holds the share too');
  // Missing payment allocations (the aggregate coverage rule omitted from the plan): with a valid reading, an unpooled card charge and
  // a Savings debit after the reading, native HOLDS the share. The identical case with no debit, and the complete-but-empty allocation
  // case (rule present, nothing paid), do NOT hold.
  const noRule = await read(cardPurchase(), 5, reportedAt(2, 290), unpool, omitCoverageRule);
  assert.equal(noRule.native.get('loom') ?? null, null, 'rule omitted with a possible reserve debit: native holds');
  assert.equal(noRule.card.get('loom') ?? null, null, 'rule omitted with a possible reserve debit: card holds too (unavailable, not zero)');
  // By hand: a goal purchase is paid by Savings by default (amendment 3.5), so loom's 28.99 card purchase takes its share off even while no
  // payment is seen yet: 38.15 - 28.99 = 9.16. Neither reader holds (the share is published, not withheld).
  const noRuleNoDebit = await read(unpaidPurchase(), 5, reportedAt(2, 290), unpool, omitCoverageRule);
  assert.equal(noRuleNoDebit.native.get('loom'), 9.16, 'rule omitted, no debit: native does not hold (38.15 - 28.99)');
  assert.equal(noRuleNoDebit.card.get('loom'), 9.16, 'rule omitted, no debit: card does not hold (38.15 - 28.99)');
  const emptyAllocations = await read(unpaidPurchase(), 5, reportedAt(2, 290), unpool);
  assert.equal(emptyAllocations.native.get('loom'), 9.16, 'rule present, empty allocations: native does not hold (38.15 - 28.99, amendment 3.5)');
  assert.equal(emptyAllocations.card.get('loom'), 9.16, 'rule present, empty allocations: card does not hold (38.15 - 28.99, amendment 3.5)');
  // No proved Savings payment: an unpaid card charge and a card charge paid from another account leave the old qualified result on
  // BOTH readers (no new native withhold, no deduction). Equal to main.
  const paidElsewhere = cardPurchase();
  for (const row of paidElsewhere.rows) if (row.key === 'pool') row.key = 'weekly';
  paidElsewhere.entries = paidElsewhere.entries.map(entry => entry.key === 'pool' ? { ...entry, key: 'weekly' } : entry);
  for (const move of paidElsewhere.transfers) if (move.from === 'pool') move.from = 'weekly';
  // By hand: unpaid, the goal purchase is still paid by Savings by default (amendment 3.5): 38.15 - 28.99 = 9.16. Paid from another
  // account, Savings pays nothing: 38.15.
  for (const [label, event, share] of [['unpaid card charge', unpaidPurchase(), 9.16], ['card charge paid from another account', paidElsewhere, 38.15]]) {
    const got = await read(event, 5, reportedAt(2, 290), unpool);
    assert.equal(got.card.get('loom'), share, `${label}: card share`);
    assert.equal(got.native.get('loom'), share, `${label}: native share (no new withhold)`);
    assert.equal(got.unallocated, 0, `${label}: no unallocated cash`);
  }
  // A goal with a tagged refund keeps its earlier behaviour: its charge is not newly deducted without the refund offsetting it.
  const refunded = build(37, 'savings-refund', 1);
  for (const row of refunded.rows) row.key = 'pool';
  refunded.entries = refunded.entries.map(entry => ({ ...entry, key: 'pool' }));
  const refundRead = await read(refunded, 4, reportedAt(1, 290), unpool);
  assert.equal(refundRead.native.get('loom'), 39.16, 'refund control: native share unchanged by the unpooled admission');
}
module.exports = { proveSavingsAfterReadingCash };
if (require.main === module) proveSavingsAfterReadingCash().then(() => console.log('ok'), error => { console.error(error); process.exit(1); });
