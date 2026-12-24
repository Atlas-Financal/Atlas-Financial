'use strict';

// OD-089 (savings half). A ledger-sorted pending charge on a savings item counts
// as paid, exactly as the posted charge it will become: Spent counts it, Funded
// and Remaining publish, the pending line is an ordinary line, and a pending
// card debit reserves its own funded share like a posted one. A pending row
// the ledger has not sorted to the item counts nothing. Invented household only; Atlas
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

// A purchase as the ledger shows it: a pending row and, later, a NEW posted row of
// the same value with a new id and no field linking them (the pending row may
// linger or vanish). Either side may be left out.
function twin({ pendingWhen, postedWhen, until }) {
  const parts = [];
  if (pendingWhen != null) {
    const event = purchase(1, { tag: LOOM_TAG, cents: 2899, pending: true });
    for (const row of event.rows) Object.assign(row, { when: pendingWhen, sync: pendingWhen, ...(until ? { until } : {}) });
    parts.push(event);
  }
  if (postedWhen != null) {
    const event = purchase(4, { tag: LOOM_TAG, cents: 2899 });
    event.start = 1; // the event is live from the first day, whatever day its row posts
    for (const row of event.rows) Object.assign(row, { when: postedWhen, sync: postedWhen });
    for (const entry of event.entries) entry.day = postedWhen;
    for (const row of event.purchases) for (const version of row.versions) Object.assign(version, { when: postedWhen, day: postedWhen });
    parts.push(event);
  }
  return merge(...parts);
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
// `first`: day 0 was never read, so no earlier balance is known.
async function read(event, opening, days = [1, 3], { first = false } = {}) {
  const memory = Memory.create();
  if (!first) await update(memory, event, 0, opening);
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
  // a card. Hand: Spent 28.99 + 5.00 = 33.99; both are owed from the pot at once (amendment 3.1, part 3), so loom's share is 38.15 - 33.99 = 4.16;
  // Funded = 4.16 + 33.99 = 38.15 and Remaining = 38.15 - 33.99 = 4.16 (SR2). Still needed: 251.85 - 33.99 = 217.86. The pending line is listed
  // like the posted one. (Old behaviour: the loom row is withheld and the sheet
  // shows Funded and Remaining as dashes beside a Pending badge.)
  const mixed = merge(purchase(1, { tag: LOOM_TAG, cents: 2899 }), purchase(2, { tag: LOOM_TAG, cents: 500, pending: true }));
  for (const day of await read(mixed, 29000, [2, 3])) {
    assert.deepEqual(terms(day), ['$38.15', '$33.99', '$4.16'], 'posted and pending lines both count; Remaining is Funded 38.15 less 33.99');
    assert.deepEqual(day.pour.get(ITEM), [4.16, 217.86], 'both lines lower loom\u2019s claim, and both leave its share');
    assert.deepEqual(day.pour.get(KITE), [251.85, 251.85], 'the earlier item is untouched');
    assert.ok(!/pending/i.test(day.text), 'no Pending badge or confirm wording');
    assert.ok(day.text.includes('$5') && day.text.includes('$28.99'), 'both lines are listed');
  }

  // (2) The same pending line with no tag: the ledger has not sorted it to any
  // item, so it counts nothing (it is ordinary household spending). Hand: Spent
  // 28.99; the pot leaves loom 290 - 251.85 - 28.99 = 9.16; Funded 9.16 + 28.99 = 38.15, Remaining 9.16; still needed 222.86.
  const unsorted = merge(purchase(1, { tag: LOOM_TAG, cents: 2899 }), purchase(2, { tag: null, cents: 500, pending: true }));
  for (const day of await read(unsorted, 29000, [2, 3])) {
    assert.deepEqual(terms(day), ['$38.15', '$28.99', '$9.16'], 'an unsorted pending row counts nothing');
    assert.deepEqual(day.pour.get(ITEM), [9.16, 222.86]);
    assert.ok(!day.text.includes('$5.00'), 'and is not listed on the item');
  }

  // (3) A pending charge that is later released without ever posting (a pre-
  // authorization that fell off): it counts while it is in the ledger, and counts
  // nothing once it is gone. No stale amount is left behind.
  const released = purchase(1, { tag: LOOM_TAG, cents: 2899, pending: true });
  for (const row of released.rows) row.until = 3;
  const [whilePending, afterRelease] = await read(released, 29000);
  assert.deepEqual(terms(whilePending), ['$38.15', '$28.99', '$9.16'], 'counted while the ledger shows it');
  assert.deepEqual(whilePending.pour.get(ITEM), [9.16, 222.86]);
  assert.equal(afterRelease.terms.get('Spent'), '$0', 'released, it counts nothing');
  assert.deepEqual(afterRelease.pour.get(ITEM), [38.15, 251.85], 'the item is back to its full need');

  // (4) Two items, the earlier one underfunded: opening $100.00 funds kite at
  // $100.00 of its $251.85 and loom at $0. A pending $21.51 charge on kite lowers
  // kite's claim to 251.85 - 21.51 = 230.34, and is owed from the pot at once: kite holds 100.00 - 21.51 = 78.49; loom stays at zero.
  const underfunded = purchase(1, { tag: KITE_TAG, cents: 2151, pending: true });
  const [dayOne] = await read(underfunded, 10000, [1]);
  assert.deepEqual(dayOne.pour.get(KITE), [78.49, 230.34]);
  assert.deepEqual(dayOne.pour.get(ITEM), [0, 251.85], 'the later item is neither reduced nor held');
  const baseline = await read(purchase(1, { tag: KITE_TAG, cents: 2151, pending: false }), 10000, [1]);
  assert.deepEqual([...dayOne.pour], [...baseline[0].pour], 'pending and posted publish the same pour');

  // (5) The same earlier-item charge with a funded later item: opening $290.00,
  // kite's pending $21.51. Kite claims 230.34 and the pot leaves loom 290.00 - 21.51 - 230.34 = 38.15.
  const [funded] = await read(purchase(1, { tag: KITE_TAG, cents: 2151, pending: true }), 29000, [1]);
  assert.deepEqual(funded.pour.get(KITE), [230.34, 230.34]);
  assert.deepEqual(funded.pour.get(ITEM), [38.15, 251.85]);

  // (6) Count a sorted pending charge from Savings on its item at once.
  // A posted charge counts too. A bank reading dated the same day cannot prove by
  // itself whether it already includes the debit; the balance of the day before
  // can: 290.00 - 27.93 = 262.07. Then the pour is the later one, and a newer
  // reading doesn't subtract the charge twice. Backing waits that day either way.
  for (const pending of [true, false]) {
    const fromPot = purchase(1, { tag: LOOM_TAG, cents: 2793, pending, key: 'pool' });
    const [sameDay, later] = await read(fromPot, 29000);
    if (!pending) {
      assert.deepEqual(terms(sameDay), ['$38.15', '$27.93', '$10.22'], 'posted on the stock date, and the balance of the day before proves it is in');
      assert.deepEqual(sameDay.pour.get(ITEM), [10.22, 223.92], 'the share is the later one');
      assert.equal(sameDay.backing.status, 'unavailable');
      assert.match(sameDay.backing.reason, /Reported balance cutoffs/);
      const [unproved] = await read(fromPot, 29000, [1], { first: true });
      assert.deepEqual(terms(unproved), ['—', '$27.93', '—'], 'no earlier balance: Spent still counts; the Goal is withheld, so Remaining is a dash');
      assert.deepEqual(unproved.pour.get(ITEM), [null, null], 'the dependent share is withheld');
      assert.equal(unproved.backing.status, 'unavailable');
      assert.match(unproved.backing.reason, /Reported balance cutoffs/);
    }
    for (const day of pending ? [sameDay, later] : [later]) {
      // By hand: 290 - 27.93 - 251.85 = 10.22 is loom's share; Funded = 10.22 + 27.93 = 38.15 and Remaining 10.22 (SR2).
      assert.deepEqual(terms(day), ['$38.15', '$27.93', '$10.22'], 'pending or proved included');
      assert.deepEqual(day.pour.get(ITEM), [10.22, 223.92]);
      assert.deepEqual(day.pour.get(KITE), [251.85, 251.85]);
      assert.equal(day.backing.status, 'ready');
      assert.ok(!/pending/i.test(day.text));
    }
  }

  // (7) An unsorted pending debit from the Savings account cannot be placed on any
  // item, so it still holds the backing it could change (unchanged from before).
  const strayDebit = purchase(1, { tag: null, cents: 2793, pending: true, key: 'pool' });
  const [stray] = await read(strayDebit, 29000, [1]);
  assert.equal(stray.backing.status, 'unavailable', 'an unsorted pending Savings debit still holds the backing');
  assert.match(stray.backing.reason, /Pending savings movement/);
  // (7b) OD-094 item 3 / #2209 (Grok Bot, 2026-12-06): a pending move INTO the Savings account holds no backing only
  // when a posted Bills-side debit proves it, paired on account identity (the bank's transfer reference and date, one
  // source, one receipt, equal and opposite, from the Bills account). Backing then comes from the posted stock alone: the
  // pending credit adds nothing until it posts. By hand the pour is the no-move opening: kite 251.85, loom 290.00 - 251.85
  // = 38.15. Every other shape of pending credit still holds the backing.
  const transferPair = (start, { ref = 'QA123', receiptRef = ref, from = 'bills', sourcePending = false, idBase = 1109000, extraReceipt = false, extraSource = false, receiptCents = 2793 } = {}) => {
    const event = build(SEED, 'savings-card', start);
    const row = (id, key, cents, payee, pending) => ({ id, when: start, sync: start, key, cents, label: 'Payment, Transfer', payee, ...(pending ? { pending: true } : {}) });
    event.rows = [row(idBase, from, 2793, ref + ' TFR-TO INVENTED', sourcePending), row(idBase + 1, 'pool', -receiptCents, receiptRef + ' TFR-FR INVENTED', true)];
    if (extraReceipt) event.rows.push(row(idBase + 2, 'pool', -2793, receiptRef + ' TFR-FR INVENTED', true));
    if (extraSource) event.rows.push(row(idBase + 3, from, 2793, ref + ' TFR-TO INVENTED', false));
    event.entries = sourcePending ? [] : [{ id: idBase, key: from, cents: 2793, day: start }, ...(extraSource ? [{ id: idBase + 3, key: from, cents: 2793, day: start }] : [])];
    event.purchases = []; event.transfers = [];
    return event;
  };
  const [paired] = await read(transferPair(1), 29000, [1]);
  assert.equal(paired.backing.status, 'ready', 'a pending move proved by a posted Bills debit holds no backing');
  assert.deepEqual(paired.pour.get(KITE), [251.85, 251.85]);
  assert.deepEqual(paired.pour.get(ITEM), [38.15, 251.85], 'the pending credit adds nothing until it posts (posted stock only)');
  for (const [label, event, day] of [
    ['a pending credit with no Bills debit at all', purchase(1, { tag: null, cents: -2793, pending: true, key: 'pool' }), 1],
    ['an equal debit under a different transfer reference (amount alone proves nothing)', transferPair(1, { receiptRef: 'QB456' }), 1],
    ['a debit that is itself still pending', transferPair(1, { sourcePending: true }), 1],
    ['a debit from the Weekly account, not Bills', transferPair(1, { from: 'weekly' }), 1],
    ['two receipts under one reference (ambiguous)', transferPair(1, { extraReceipt: true }), 1],
    ['two debits under one reference for one receipt (ambiguous)', transferPair(1, { extraSource: true }), 1],
    ['a debit and a receipt of different amounts under one reference', transferPair(1, { receiptCents: 2000 }), 1],
    ['a proved move beside an unsorted pending debit out of the pot', merge(transferPair(1), purchase(2, { tag: null, cents: 2793, pending: true, key: 'pool' })), 2],
  ]) {
    const [held] = await read(event, 29000, [day]);
    assert.equal(held.backing.status, 'unavailable', label + ' still holds the backing');
    assert.match(held.backing.reason, /Pending savings movement|savings movement lacks/, label);
  }
  // (8) Spent passes what the pot held for loom, $38.15: a pending $50.00 line takes Spent to $50.00. Its share is
  // max(38.15 - 50.00, 0) = 0, so Funded = 0 + 50.00 = $50 and Remaining $0, never negative (SR2). The sheet says the excess:
  // 50.00 - 38.15 = $11.85. Pending and posted agree.
  for (const pending of [true, false]) {
    for (const day of await read(purchase(1, { tag: LOOM_TAG, cents: 5000, pending }), 29000)) {
      assert.deepEqual(terms(day), ['$50', '$50', '$0'], 'pending ' + pending);
      assert.equal(day.funding.remaining.amount, 0, 'nothing is left of what was set aside');
      assert.equal(day.funding.overspend.amount, 11.85);
      assert.ok(day.text.includes('$11.85 over the funded amount'));
      assert.ok(!day.text.includes('-') && !day.text.includes('−'), 'no negative figure');
    }
  }
  // (9) A pending row and its posted twin (#2150, the ledger inserts a NEW posted row
  // and the pending row may linger beside it or vanish): the purchase counts ONCE.
  // Hand: one $28.99 line, loom Funded 38.15, Spent 28.99, Remaining 9.16, need
  // 251.85 - 28.99 = 222.86. The twin is dated earlier than the posted row, and the
  // pending row may later vanish: same figures every time. Dated the same day, loom waits (below).
  const once = ['$38.15', '$28.99', '$9.16'];
  const lines = text => (text.match(/PAYPAL/g) || []).length; // one listed line per purchase
  const twins = [
    ['pending dated the day before its posted twin, both present', { pendingWhen: 2, postedWhen: 3, days: [3, 4] }],
    ['pending and posted twin dated the same day, both present', { pendingWhen: 3, postedWhen: 3, days: [3, 4], held: true }],
    ['pending dated earlier, then gone: the posted row alone', { pendingWhen: 2, postedWhen: 3, until: 4, days: [3, 4, 5] }],
  ];
  for (const [name, spec] of twins) {
    const event = twin(spec);
    for (const day of await read(event, 29000, spec.days)) {
      if (day.terms.get('Spent') === '$0') continue;
      // A same-day pair with no link from the provider can be one purchase or two (an unlinked look-alike stays separate),
      // and nothing here proves which: 28.99 or 57.98. So loom alone waits, every figure a dash and no line listed, until the
      // pending row goes. The other goal, kite, does not wait. Card spending leaves the pot before the goals are funded: its 251.85
      // holds if the two rows are one purchase (290 - 28.99 = 261.01 is enough for it); if they are two it is 290 - 57.98 = 232.02.
      if (spec.held) {
        assert.deepEqual(terms(day), ['—', '—', '—'], name + ': a dash, never one of the two readings');
        assert.deepEqual(day.pour.get(ITEM), [null, null], name);
        assert.deepEqual(day.pour.get(KITE), [251.85, 251.85], name + ': the other goal does not wait');
        assert.equal(lines(day.text), 0, name + ': no line');
        continue;
      }
      assert.deepEqual(terms(day), once, name);
      assert.deepEqual(day.pour.get(ITEM), [9.16, 222.86], name);
      assert.deepEqual(day.pour.get(KITE), [251.85, 251.85], name);
      assert.equal(lines(day.text), 1, name + ': one line');
    }
  }
  // Pending only counts once; posted only counts once (same figures).
  const [pendingOnly] = await read(twin({ pendingWhen: 2, postedWhen: null, days: [3] }), 29000, [3]);
  assert.deepEqual(terms(pendingOnly), once, 'pending only');
  const [postedOnly] = await read(twin({ pendingWhen: null, postedWhen: 3, days: [3] }), 29000, [3]);
  assert.deepEqual(terms(postedOnly), once, 'posted only');
  // Two genuine purchases of the same value stay two: Spent 28.99 * 2 = 57.98;
  // share max(38.15 - 57.98, 0) = 0, so Funded 57.98 and Remaining 0 (SR2); over by 19.83.
  const genuine = merge(purchase(2, { tag: LOOM_TAG, cents: 2899 }), purchase(3, { tag: LOOM_TAG, cents: 2899 }));
  const [pair] = await read(genuine, 29000, [3]);
  assert.deepEqual(terms(pair), ['$57.98', '$57.98', '$0'], 'two genuine same-value purchases stay two');
  return { planned: PLANNED };
}

module.exports = { proveSavingsPendingCounts, twin };
if (require.main === module) {
  proveSavingsPendingCounts().finally(() => H.closeBrowser())
    .catch(error => { console.error(error); process.exitCode = 1; });
}
