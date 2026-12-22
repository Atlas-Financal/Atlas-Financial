'use strict';

// Two Savings goals share one pot. A card charge tagged to either goal is money the pot already owes the card, so it
// leaves the pot before any goal gets a share. What the goals are promised plus what the card is owed can never be more
// than the pot. Before this, a charge tagged to the LATER goal was taken out only after the earlier goal had its full
// share: a 50.00 charge against a 290.00 pot still promised 251.85 to the earlier goal, 301.85 in all.
//
// Every figure is hand arithmetic on the invented pot of 290.00 and two invented goals of 251.85 each, kite due first.
//   50.00 tagged to loom:  290.00 - 50.00 = 240.00. Kite needs 251.85, gets 240.00. Loom gets 0.00.
//   28.99 tagged to kite:  290.00 - 28.99 = 261.01. Kite needs 251.85 - 28.99 = 222.86. Loom gets 38.15.
//   270.00 tagged to kite, above its 251.85 plan: all 270.00 is owed. 290.00 - 270.00 = 20.00. Kite needs 0.00. Loom gets 20.00.
//   300.00 tagged to kite: more than the pot. 0.00 is left, so neither goal gets a share.
//   300.00 pot, 48.15 tagged to loom: 300.00 - 48.15 = 251.85. Kite is exactly full, loom gets 0.00.
//   300.00 pot, 48.16 tagged to loom: 251.84 is left. Kite gets 251.84, one cent short.
const assert = require('node:assert/strict');
const { build } = require('./habits');
const { update, SEED } = require('./savings-item-remaining');
const Memory = require('../../scripts/server-observation-memory');
const F = require('../../public/forecast');

const KITE = 72101, LOOM = 72102;
const cents = value => Math.round(value * 100);

function purchase(tag, amount) {
  const event = build(SEED, 'savings-card', 1);
  const ids = new Set(event.purchases[0].ids);
  for (const row of event.rows) if (ids.has(row.id)) Object.assign(row, { cents: amount, tags: tag === null ? [] : [tag] });
  for (const entry of event.entries) if (ids.has(entry.id)) entry.cents = amount;
  event.onlyItemOnCard = true;
  return event;
}

async function read(tag, amount, pot) {
  const memory = Memory.create(), event = purchase(tag, amount);
  await update(memory, event, 0, pot);
  const data = await update(memory, event, 1, pot);
  const advice = F.recommend(data.plan, F.budgetAsOf(data), F.budgetRecommendInputs(data));
  const view = advice.payPeriodViews.find(row => row.timelineRole === 'current');
  const shares = rows => rows.map(row => row.saved === null ? null : cents(row.saved));
  return { page: shares(view.stackSummary.savings.items), trust: view.stackSummary.savings.items.map(row => row.trust),
    stock: cents(view.stackSummary.savings.totals.balance) };
}

async function proveSavingsChargeLeavesPotFirst() {
  for (const [name, tag, amount, pot, owed, expected] of [
    ['no tagged charge', null, 5000, 29000, 0, [25185, 3815]],
    ['50.00 tagged to the later goal', LOOM, 5000, 29000, 5000, [24000, 0]],
    ['28.99 tagged to the earlier goal', KITE, 2899, 29000, 2899, [22286, 3815]],
    ['a charge above the earlier goal\'s plan', KITE, 27000, 29000, 27000, [0, 2000]],
    ['the pot covers the charge and the earlier goal exactly', LOOM, 4815, 30000, 4815, [25185, 0]],
    ['one cent less than that', LOOM, 4816, 30000, 4816, [25184, 0]],
  ]) {
    const seen = await read(tag, amount, pot);
    assert.equal(seen.stock, pot, name + ': the observed pot itself is unchanged');
    assert.deepEqual(seen.page, expected, name + ': the page shares');
    assert.ok(expected.reduce((sum, share) => sum + share, 0) + owed <= pot, name + ': hand figures fit the pot');
    assert.ok(seen.page.reduce((sum, share) => sum + share, 0) + owed <= pot, name + ': promises plus the charge fit the pot');
  }
  const beyond = await read(KITE, 30000, 29000);
  assert.deepEqual([beyond.stock, beyond.page], [29000, [0, 0]], 'a charge larger than the pot leaves no share, and never a negative one');

  // The backing allocation (withheld on the page while a tagged charge is unpaid) uses the same rule. 290.00 pot, 10.00 liability.
  const pool = (kite, loom) => F.savingsItemLedger.pool({ cashCents: 29000, liabilities: [{ ref: 'invented-debit', cents: 1000 }], needs: [
    { key: 'kite', needDate: '2026-11-01', rank: 0, unpaidCents: 25185, cardReserveCents: kite },
    { key: 'loom', needDate: '2026-12-01', rank: 1, unpaidCents: 25185, cardReserveCents: loom }] });
  // 290.00 - 10.00 - 50.00 = 230.00: all of it to kite. With 0.00 charged: 251.85 and 28.15.
  assert.deepEqual(pool(0, 5000).shares.map(row => row.cents), [23000, 0], 'backing: the later charge leaves first');
  assert.deepEqual(pool(0, 0).shares.map(row => row.cents), [25185, 2815], 'backing: no charge');
  // An unknown charge has no amount to take out, so it stops the pour at its own goal and is never read as zero there.
  assert.deepEqual(pool(0, null).shares.map(row => row.cents), [25185, null], 'backing: an unknown charge withholds its own goal');

  // The earlier goal's share is short only because of the later goal's charge, so it is an estimate, never surer than that.
  assert.equal((await read(LOOM, 5000, 29000)).trust[0], 'estimated', 'a share cut by a held charge is estimated');
}

module.exports = { proveSavingsChargeLeavesPotFirst };
if (require.main === module) proveSavingsChargeLeavesPotFirst().catch(error => { console.error(error); process.exitCode = 1; });
