'use strict';

// LANE-M (TABLES1 S2, gate finished-goal-card-payment; TL D9 Dec 19): a goal-tagged card purchase paid from Savings in 2+ parts, or one
// Savings payment for 2+ goal-tagged purchases on the same card, is matched to those purchases ONLY on positive evidence.
// Rules (W\AMENDMENTS-EXPORT.md): 3.5 rule 1 (L222/L238) "By default a tagged purchase is paid by Savings"; L15 "Release only the covered
// reserve, once" and "Do not infer a destination from amount or date alone"; 3.1-3 (L105) "Count ledger evidence once"; 3.1-1 (L101)
// "Keep uncertainty local". TL D9: a payment that could equally belong to another purchase stays UNPLACED (figure low or blank).
// Hand arithmetic (invented figures, never read from the code under test). World: finished goal kite 251.85 owns one plain-tagged 28.99
// card purchase (day 1 of the period); open goal loom 251.85; Savings opening 290.00; the Savings balance is reported on the day named.
//   Savings money that left AFTER the reported balance leaves once: loom saved = min(251.85, balance - that money).
//   split 10.00 + 18.99 after a 260.00 balance (day 0):   260.00 - 28.99 = 231.01, Unallocated 260.00 - 28.99 - 231.01 = 0   (gate L106)
//   the same split already inside a 231.01 balance (day 4): nothing left after it: 231.01, Unallocated 0 (not deducted twice)
//   mixed 40.99 = kite 28.99 + loom's own 12.00, balance 200.00 (day 0): 200.00 - 40.99 = 159.01; 12.00 alone: 200.00 - 12.00 = 188.00;
//     the difference is the finished part 28.99 exactly (gate L118), Unallocated 0 (gate L119)
//   10.01 + 18.98 (sum 28.99 to the cent): 231.01, 0.   No payment at all: 251.85, Unallocated 260.00 - 251.85 = 8.15.
// Uncertain shapes (positive evidence missing) must NOT print the released 231.01: they print the held/blank figure, never higher:
//   an extra unrelated 5.00 Savings payment to the same card; a second goal's purchase on the same card; parts that add to 28.98;
//   parts that add to the whole-dollar round-up 29.00 (TL Dec 20: split payments match exactly, no round-up);
//   a part dated before the purchase; a third tagged purchase beside a mixed payment; first part on the balance day (gate L109/L110: held).
// A tagged refund beside the charge (not linked by the ledger) leaves the Savings payments as they are: same reading as one 28.99 payment.
const assert = require('node:assert/strict');
const Memory = require('../scripts/server-observation-memory');
const { update } = require('./ledger-simulator/savings-item-remaining-fixture');
const { cardPurchase } = require('./ledger-simulator/savings-item-remaining-fixture');
const { providerId, date } = require('./ledger-simulator/household');
const { loadStackPage } = require('./lib/budget-page-harness');

const KITE_TAG = 72101, LOOM_TAG = 72102;
const reportedAt = (day, value) => input => {
  const pool = input.payload.plaid_accounts.find(row => row.id === providerId('pool'));
  pool.balance = value.toFixed(2);
  for (const row of input.data.plan.savingsPoolObservation.accounts) row.value = row.accountId === 'savings' ? value : 0;
  input.data.plan.savingsPoolObservation.asOf = date(day);
  for (const key of ['balance_last_update', 'last_update', 'balance_as_of']) if (pool[key] !== undefined) pool[key] = date(day) + 'T12:00:00Z';
};
// The finished kite's 28.99 card purchase, paid once from Savings (fixture legs), or unpaid, or paid from Bills.
function purchase({ payer = 'pool', paid = true } = {}) {
  const event = cardPurchase();
  for (const row of event.rows) if (row.tags?.length) row.tags = [KITE_TAG];
  if (!paid) {
    const legs = new Set(event.transfers.flatMap(move => [move.debit, move.receipt]));
    event.rows = event.rows.filter(row => !legs.has(row.id));
    event.entries = event.entries.filter(entry => !legs.has(entry.id));
    event.transfers = [];
  } else if (payer !== 'pool') {
    for (const row of event.rows) if (row.key === 'pool') row.key = payer;
    for (const entry of event.entries) if (entry.key === 'pool') entry.key = payer;
    for (const move of event.transfers) if (move.from === 'pool') move.from = payer;
  }
  return event;
}
const place = (row, day) => { row.when = day; row.sync = day; };
// Set the fixture's payment legs to `cents` on `day`.
function setLegs(event, cents, day) {
  const legs = event.transfers[0];
  for (const row of event.rows) if (row.id === legs.debit || row.id === legs.receipt) { row.cents = Math.sign(row.cents) * cents; if (day != null) place(row, day); }
  for (const entry of event.entries) if (entry.id === legs.debit || entry.id === legs.receipt) { entry.cents = Math.sign(entry.cents) * cents; if (day != null) entry.day = day; }
  legs.cents = cents; if (day != null) legs.at = day;
}
// One more Savings -> card payment of `cents` on `day` (copied from the fixture's own legs; ids offset by `shift`).
function addPayment(event, cents, day, shift) {
  const legs = event.transfers[0];
  const debit = { ...event.rows.find(row => row.id === legs.debit), id: legs.debit + shift, cents };
  const receipt = { ...event.rows.find(row => row.id === legs.receipt), id: legs.receipt + shift, cents: -cents };
  place(debit, day); place(receipt, day);
  event.rows.push(debit, receipt);
  event.entries.push({ ...event.entries.find(entry => entry.id === legs.debit), id: debit.id, cents, day },
    { ...event.entries.find(entry => entry.id === legs.receipt), id: receipt.id, cents: -cents, day });
  event.transfers.push({ ...legs, debit: debit.id, receipt: receipt.id, cents, at: day });
  return event;
}
// The kite purchase paid in two parts: `first` cents on `firstDay`, `second` cents on day 3 (the gate's split is 1000 + 1899).
const split = (firstDay, first = 1000, second = 1899) => {
  const event = purchase();
  setLegs(event, first, firstDay);
  return addPayment(event, second, 3, 10);
};
// A second plain-tagged purchase on the same card (`cents`, `tag`, day `day`), optionally a refund (negative cents).
function addTagged(event, cents, tag, day, shift = 20) {
  const base = event.rows.find(row => row.tags?.length && row.cents > 0), baseEntry = event.entries.find(entry => entry.id === base.id);
  const row = { ...base, id: base.id + shift, cents, when: day, sync: day, tags: [tag] };
  event.rows.push(row);
  event.entries.push({ ...baseEntry, id: row.id, cents, day });
  if (cents > 0) event.purchases.push({ ...event.purchases[0], ids: [row.id], versions: event.purchases[0].versions.map(version => ({ ...version, cents, day, when: day })) });
  return event;
}
// The gate's mixed payment: kite 28.99 + loom's own 12.00 on the same card, one Savings payment (40.99, or 12.00 when the kite is absent).
function mixed({ withFinished = true, extraTagged = 0 } = {}) {
  const event = addTagged(purchase(), 1200, LOOM_TAG, 2);
  if (extraTagged) addTagged(event, extraTagged, LOOM_TAG, 2, 30);
  const base = event.rows.find(row => row.tags?.[0] === KITE_TAG);
  if (!withFinished) {
    event.rows = event.rows.filter(row => row.id !== base.id);
    event.entries = event.entries.filter(entry => entry.id !== base.id);
    event.purchases = event.purchases.filter(row => !row.ids.includes(base.id));
  }
  setLegs(event, withFinished ? 4099 : 1200, null);
  return event;
}
async function loom(event, edit) {
  const data = await update(Memory.create(), event, 13, 29000, 120, edit);
  const page = await loadStackPage({ data });
  const savings = page.context().recommendation.payPeriodViews.find(view => view.timelineRole === 'current').stackSummary.savings;
  const row = savings.items.find(item => item.id === 'commitment:loom');
  return { saved: row ? row.saved : null, needed: row ? row.needed : null, unallocated: savings.totals.unallocated };
}

const results = [];
async function check(name, run) {
  try { await run(); results.push([name, 'PASS']); console.log('PASS', name); }
  catch (error) { results.push([name, 'FAIL']); console.log('FAIL', name, '::', String(error.message).replace(/\s+/g, ' ').slice(0, 300)); }
}
const RELEASED = 231.01, HELD_PAGE = [251.85, 8.15];
// An uncertain shape attributes nothing to the kite purchase: the loom card is blank (the blank-only fail-safe in forecast-savings.js,
// which must stay in for these shapes), or, without that fail-safe, the 28.99 is not released from the 260.00 pot (Unallocated stays
// 8.15). It never prints the released reading (Unallocated 0) on a guess.
const notReleased = (got, label) => {
  const blank = got.saved == null && got.unallocated == null;
  assert.ok(blank || got.unallocated === HELD_PAGE[1], label + ': uncertain attribution must stay blank or unreleased, got ' + JSON.stringify(got));
};

(async () => {
  // RED on the stack (blank) and on BASE (251.85 / 8.15): the gate's split (L106).
  await check('S2 split 10.00 + 18.99 after a day-0 260.00 balance: 231.01 of 251.85, Unallocated 0 (gate L106)', async () => {
    const got = await loom(split(1), reportedAt(0, 260));
    assert.deepEqual([got.saved, got.needed, got.unallocated], [RELEASED, 251.85, 0]);
  });
  // RED: the gate's mixed payment (L118/L119) with the brief's hand 159.01.
  await check('S2 mixed 40.99 = finished 28.99 + open 12.00, balance 200.00: 159.01, Unallocated 0; 12.00 alone 188.00; difference 28.99 (gate L118/L119)', async () => {
    const both = await loom(mixed(), reportedAt(0, 200));
    const open = await loom(mixed({ withFinished: false }), reportedAt(0, 200));
    assert.equal(open.saved, 188);
    assert.equal(both.saved, 159.01);
    assert.equal(Math.round((open.saved - both.saved) * 100), 2899);
    assert.equal(both.unallocated, 0);
  });
  // RED: cents exact to the cent.
  await check('cents: 10.01 + 18.98 (sum 28.99) after the reading: 231.01, Unallocated 0', async () => {
    const got = await loom(split(1, 1001, 1898), reportedAt(0, 260));
    assert.deepEqual([got.saved, got.unallocated], [RELEASED, 0]);
  });
  // Control (payment before the reading): both parts already in a 231.01 balance dated day 4: not deducted twice.
  await check('control, payment before the reading: the split inside a day-4 231.01 balance stays 231.01, Unallocated 0', async () => {
    const got = await loom(split(1), reportedAt(4, 231.01));
    assert.deepEqual([got.saved, got.unallocated], [RELEASED, 0]);
  });
  // Control: the gate's sticky case (L109/L110): first part on the balance day, order unknown: held.
  await check('control, first part on the balance day (gate L109/L110): held (blank), never a known share', async () => {
    const got = await loom(split(1), reportedAt(1, 260));
    assert.equal(got.saved, null);
    assert.equal(got.unallocated, null);
  });
  // Control: one payment equal to the whole charge (gate L85) unchanged.
  await check('control, one payment equal to the whole charge: 231.01, Unallocated 0 (gate L85)', async () => {
    const got = await loom(purchase(), reportedAt(0, 260));
    assert.deepEqual([got.saved, got.unallocated], [RELEASED, 0]);
  });
  await check('control, unpaid charge: 251.85, Unallocated 8.15 (gate L91)', async () => {
    const got = await loom(purchase({ paid: false }), reportedAt(0, 260));
    assert.deepEqual([got.saved, got.unallocated], HELD_PAGE);
  });
  await check('control, split paid from Bills (not Savings): Savings untouched, 251.85, Unallocated 8.15', async () => {
    const event = split(1);
    for (const row of event.rows) if (row.key === 'pool') row.key = 'bills';
    for (const entry of event.entries) if (entry.key === 'pool') entry.key = 'bills';
    for (const move of event.transfers) if (move.from === 'pool') move.from = 'bills';
    const got = await loom(event, reportedAt(0, 260));
    assert.deepEqual([got.saved, got.unallocated], HELD_PAGE);
  });
  // Positive-evidence controls: the payment could belong elsewhere, so nothing is attributed (low or blank, never 231.01 by a guess).
  await check('positive evidence: an extra unrelated 5.00 Savings payment to the same card beside the split: not released', async () => {
    notReleased(await loom(addPayment(split(1), 500, 3, 40), reportedAt(0, 260)), 'extra payment');
  });
  await check('positive evidence: two goals on one card (loom 15.00 unpaid beside the kite split): not released', async () => {
    notReleased(await loom(addTagged(split(1), 1500, LOOM_TAG, 2), reportedAt(0, 260)), 'two goals');
  });
  await check('positive evidence: parts that add to 28.98 (one cent short): not released', async () => {
    notReleased(await loom(split(1, 1000, 1898), reportedAt(0, 260)), 'one cent short');
  });
  await check('positive evidence: a part dated before the purchase: not released', async () => {
    const event = split(1);
    const kite = event.rows.find(row => row.tags?.[0] === KITE_TAG);
    place(kite, 2);
    const entry = event.entries.find(row => row.id === kite.id);
    entry.day = 2;
    for (const p of event.purchases) p.versions = p.versions.map(version => ({ ...version, day: 2, when: 2 }));
    notReleased(await loom(event, reportedAt(0, 260)), 'part before purchase');
  });
  // A 5.00 tagged refund beside the charge, not linked to it by the ledger, is a card credit: Savings still sent 28.99 after the reading
  // (L15: that money leaves once), so the split reads exactly as one 28.99 payment does under the existing rule: 231.01, Unallocated 0.
  await check('control, a 5.00 tagged refund beside the charge: the split reads as one 28.99 payment (231.01, Unallocated 0)', async () => {
    const one = await loom(addTagged(purchase(), -500, KITE_TAG, 2), reportedAt(0, 260));
    const two = await loom(addTagged(split(1), -500, KITE_TAG, 2), reportedAt(0, 260));
    assert.deepEqual([one.saved, one.unallocated], [RELEASED, 0]);
    assert.deepEqual([two.saved, two.unallocated], [one.saved, one.unallocated]);
  });
  await check('positive evidence: mixed 40.99 with a THIRD tagged purchase (5.00) on the card: not released as 159.01', async () => {
    const got = await loom(mixed({ extraTagged: 500 }), reportedAt(0, 200));
    assert.ok(got.saved === null || got.saved >= 188 - 5, 'three purchases, one payment: no exact closed group, got ' + JSON.stringify(got));
  });
  // TL ruling 2026-12-20 (LANE-M INBOX ~03:45 BCDT): split payments match EXACTLY, no whole-dollar round-up. Parts adding to 29.00
  // for the 28.99 purchase are not proved to be for it: nothing is attributed (blank with the fail-safe; LANE-M as first sent released it and printed 231.00).
  await check('TL Dec 20 exact-only: split parts adding to the round-up (10.00 + 19.00 = 29.00 for 28.99): not released', async () => {
    notReleased(await loom(split(1, 1000, 1900), reportedAt(0, 260)), 'round-up split');
  });
  const failed = results.filter(row => row[1] === 'FAIL').length;
  console.log(`${results.length - failed}/${results.length} checks pass`);
  if (failed) process.exitCode = 1;
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
