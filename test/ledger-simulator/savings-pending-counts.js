'use strict';

// OD-089 (savings half). A ledger-sorted pending charge on a savings item counts
// as paid, exactly as the posted charge it will become: Spent counts it, Funded
// and Remaining publish, the pending line is an ordinary line, and the nearest-
// due-first pour is neither stopped nor reduced by it. A pending row the ledger
// has not sorted to the item counts nothing. Invented household only; Atlas
// reads the tag and matches nothing else (rule 17).
//
// Hand-computed with the simulator's seed-37 terms: every item is planned at
// $251.85 (25185 cents). The earlier item, kite, carries tag 72101; the later
// item, loom, tag 72102. The invented Savings balance is the opening below.
const assert = require('node:assert/strict');
const F = require('../../public/forecast');
const Memory = require('../../scripts/server-observation-memory');
const H = require('../acceptance/harness');
const { build } = require('./habits');
const { update, opened, SEED, ITEM } = require('./savings-item-remaining');

const PLANNED = 25185;
const KITE_TAG = 72101;
const LOOM_TAG = 72102;

// One purchase from the simulator's own habit, resized, tagged, kept on `key`.
// `pending` leaves it a pending provider row that never posts in the window.
function purchase(start, { tag, cents, pending = false, key = 'card', habit = 'savings-card' }) {
  const event = build(SEED, habit, start);
  assert.equal(event.purchases.length, 1);
  const ids = new Set(event.purchases[0].ids);
  for (const row of event.rows) {
    if (!ids.has(row.id)) continue;
    Object.assign(row, { key, cents, tags: tag == null ? [] : [tag], ...(pending ? { pending: true } : {}) });
  }
  event.entries = event.entries.filter(entry => !(pending && ids.has(entry.id)))
    .map(entry => (ids.has(entry.id) ? { ...entry, key, cents } : entry));
  event.purchases = event.purchases.map(row => ({ ...row, key,
    versions: row.versions.map(version => ({ ...version, cents })) }));
  return event;
}

// Several events in one household: the first event's shape, the rest folded in.
function merge(...events) {
  const [first, ...rest] = events;
  const merged = { ...first, rows: [...first.rows], entries: [...first.entries],
    purchases: [...first.purchases], transfers: [...first.transfers] };
  for (const event of rest) {
    merged.rows.push(...event.rows);
    merged.entries.push(...event.entries);
    merged.purchases.push(...event.purchases);
    merged.transfers.push(...event.transfers);
  }
  return merged;
}

// The Stack's pour for every item: [saved, needed] by key, straight from Forecast.
function pour(data) {
  const advice = F.recommend(data.plan, F.budgetAsOf(data), F.budgetRecommendInputs(data));
  const view = advice.payPeriodViews.find(period => period.timelineRole === 'current');
  return new Map(view.stackSummary.savings.items.map(item => [item.id, [item.saved, item.needed]]));
}

const terms = result => ['Funded', 'Spent', 'Remaining'].map(label => result.terms.get(label));
const KITE = 'commitment:kite';

// Read one item's sheet across the days a pending charge is outstanding.
async function read(event, opening, days = [1, 3]) {
  const memory = Memory.create();
  await update(memory, event, 0, opening);
  const out = [];
  for (const day of days) {
    const data = await update(memory, event, day, opening);
    const advice = F.recommend(data.plan, F.budgetAsOf(data), F.budgetRecommendInputs(data));
    out.push({ ...(await opened(data)), pour: pour(data), backing: advice.savingsFunding.backing });
  }
  return out;
}

async function proveSavingsPendingCounts() {
  // Opening $290.00: kite takes its full $251.85, loom is partly funded at $38.15.

  // (1) A posted $28.99 line and a pending $5.00 line, both tagged loom, both on
  // a card. Hand: Spent 28.99 + 5.00 = 33.99; Funded 38.15; Remaining 38.15 - 33.99
  // = 4.16; loom still needs 251.85 - 33.99 = 217.86. The pending line is listed
  // like the posted one. (Old behaviour: the loom row is withheld and the sheet
  // shows Funded and Remaining as dashes beside a Pending badge.)
  const mixed = merge(purchase(1, { tag: LOOM_TAG, cents: 2899 }), purchase(2, { tag: LOOM_TAG, cents: 500, pending: true }));
  for (const day of await read(mixed, 29000, [2, 3])) {
    assert.deepEqual(terms(day), ['$38.15', '$33.99', '$4.16'], 'posted and pending lines both count');
    assert.deepEqual(day.pour.get(ITEM), [38.15, 217.86], 'loom keeps its share and its need falls by both lines');
    assert.deepEqual(day.pour.get(KITE), [251.85, 251.85], 'the earlier item is untouched');
    assert.ok(!/pending/i.test(day.text), 'no Pending badge or confirm wording');
    assert.ok(day.text.includes('$5') && day.text.includes('$28.99'), 'both lines are listed');
  }

  // (2) The same pending line with no tag: the ledger has not sorted it to any
  // item, so it counts nothing (it is ordinary household spending). Hand: Spent
  // 28.99; Remaining 38.15 - 28.99 = 9.16; need 251.85 - 28.99 = 222.86.
  const unsorted = merge(purchase(1, { tag: LOOM_TAG, cents: 2899 }), purchase(2, { tag: null, cents: 500, pending: true }));
  for (const day of await read(unsorted, 29000, [2, 3])) {
    assert.deepEqual(terms(day), ['$38.15', '$28.99', '$9.16'], 'an unsorted pending row counts nothing');
    assert.deepEqual(day.pour.get(ITEM), [38.15, 222.86]);
    assert.ok(!day.text.includes('$5.00'), 'and is not listed on the item');
  }

  // (3) A pending charge that is later released without ever posting (a pre-
  // authorization that fell off): it counts while it is in the ledger, and counts
  // nothing once it is gone. No stale amount is left behind.
  const released = purchase(1, { tag: LOOM_TAG, cents: 2899, pending: true });
  for (const row of released.rows) row.until = 3;
  const [whilePending, afterRelease] = await read(released, 29000);
  assert.deepEqual(terms(whilePending), ['$38.15', '$28.99', '$9.16'], 'counted while the ledger shows it');
  assert.deepEqual(whilePending.pour.get(ITEM), [38.15, 222.86]);
  assert.equal(afterRelease.terms.get('Spent'), '$0', 'released, it counts nothing');
  assert.deepEqual(afterRelease.pour.get(ITEM), [38.15, 251.85], 'the item is back to its full need');

  // (4) Two items, the earlier one underfunded: opening $100.00 funds kite at
  // $100.00 of its $251.85 and loom at $0. A pending $21.51 charge on kite lowers
  // kite's need to 251.85 - 21.51 = 230.34 and the pot is unchanged (paid on a
  // card), so kite still takes all $100.00 and loom stays at $0.00: an earlier
  // item's charge or shortfall never reduces a LATER item's funding.
  const underfunded = purchase(1, { tag: KITE_TAG, cents: 2151, pending: true });
  const [dayOne] = await read(underfunded, 10000, [1]);
  assert.deepEqual(dayOne.pour.get(KITE), [100, 230.34]);
  assert.deepEqual(dayOne.pour.get(ITEM), [0, 251.85], 'the later item is neither reduced nor held');
  const baseline = await read(purchase(1, { tag: KITE_TAG, cents: 2151, pending: false }), 10000, [1]);
  assert.deepEqual([...dayOne.pour], [...baseline[0].pour], 'pending and posted publish the same pour');

  // (5) The same earlier-item charge with a funded later item: opening $290.00,
  // kite's pending $21.51. Kite's need falls to 230.34 and takes 230.34; loom gets
  // the rest, 290.00 - 230.34 = 59.66, which is MORE than before, never less.
  const [funded] = await read(purchase(1, { tag: KITE_TAG, cents: 2151, pending: true }), 29000, [1]);
  assert.deepEqual(funded.pour.get(KITE), [230.34, 230.34]);
  assert.deepEqual(funded.pour.get(ITEM), [59.66, 251.85]);

  // (6) The charge comes out of the Savings account itself while still pending
  // ($27.93, tagged loom). It has left the pot, so the pour shows the balance
  // less that charge: 290.00 - 27.93 = 262.07; kite 251.85, loom 262.07 - 251.85 =
  // 10.22. Funded 38.15, Spent 27.93, Remaining 38.15 - 27.93 = 10.22. The
  // posted form of the same charge shows exactly the same figures.
  for (const pending of [true, false]) {
    const fromPot = purchase(1, { tag: LOOM_TAG, cents: 2793, pending, key: 'pool' });
    for (const day of await read(fromPot, 29000)) {
      assert.deepEqual(terms(day), ['$38.15', '$27.93', '$10.22'], 'pending ' + pending);
      assert.deepEqual(day.pour.get(ITEM), [10.22, 223.92]);
      assert.deepEqual(day.pour.get(KITE), [251.85, 251.85]);
      if (pending) assert.equal(day.backing.status, 'ready', 'a sorted pending charge holds no backing');
      assert.ok(!/pending/i.test(day.text));
    }
  }

  // (7) An unsorted pending debit from the Savings account cannot be placed on any
  // item, so it still holds the backing it could change (unchanged from before).
  const strayDebit = purchase(1, { tag: null, cents: 2793, pending: true, key: 'pool' });
  const [stray] = await read(strayDebit, 29000, [1]);
  assert.equal(stray.backing.status, 'unavailable', 'an unsorted pending Savings debit still holds the backing');
  assert.match(stray.backing.reason, /Pending savings movement/);
  // (8) Spent passes Funded (#2032, the goal-remaining floor): loom is funded at
  // $38.15; a pending $50.00 line takes Spent to $50.00. Remaining is
  // max(38.15 - 50.00, 0) = $0, never negative, and the sheet says the excess:
  // 50.00 - 38.15 = $11.85 over the funded amount. Pending and posted agree.
  for (const pending of [true, false]) {
    for (const day of await read(purchase(1, { tag: LOOM_TAG, cents: 5000, pending }), 29000)) {
      assert.deepEqual(terms(day), ['$38.15', '$50', '$0'], 'pending ' + pending);
      assert.equal(day.funding.remaining.amount, 0);
      assert.equal(day.funding.overspend.amount, 11.85);
      assert.ok(day.text.includes('$11.85 over the funded amount'));
      assert.ok(!day.text.includes('-') && !day.text.includes('−'), 'no negative figure');
    }
  }
  return { planned: PLANNED };
}

module.exports = { proveSavingsPendingCounts };
if (require.main === module) {
  proveSavingsPendingCounts().finally(() => H.closeBrowser())
    .catch(error => { console.error(error); process.exitCode = 1; });
}
