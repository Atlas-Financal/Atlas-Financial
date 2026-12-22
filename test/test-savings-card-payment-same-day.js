'use strict';
/* A card payment from Savings dated on the same day as the bank's Savings balance. The balance may or may not include it yet.
 * The Savings card shows the bank's own figure, and the payment is never taken off a second time.
 * The invented household of test/release-replay on Nov 27: 612.40 goes to the Travel card for eight trip purchases and 287.60 to Bills.
 *   3,340.00 - 612.40 - 287.60 = 2,440.00 in the bank.
 * A goal is shown only if the pot covers it with all of that day's money still to leave: 2,440.00 - 612.40 - 287.60 = 1,540.00.
 * The rest stay blank, so the shares shown never exceed that worst case.
 * The real refresh and the real Budget page. `node test/test-savings-card-payment-same-day.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
if (!require('node:fs').existsSync(require('node:path').join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const Atlas = require('./release-replay/atlas');
const { World } = Atlas;

const DAY = '2026-11-27', BEFORE = '2026-11-26';
const tagOf = goal => World.ACCOUNT_MAP.savingsLinks.links.find(link => link.goalRef.id === goal).tagId;
const isPayment = row => Math.abs(Number(row.amount)) === 612.4; // both sides: Savings and the card
const priced = (row, amount, more) => { const value = Number(row.amount) < 0 ? -amount : amount; return { ...row, amount: value.toFixed(4), to_base: value, ...more }; };
const payment = change => rows => rows.flatMap(row => isPayment(row) ? change(row) : [row]);
const dated = date => payment(row => [{ ...row, date }]);
const forGoal = goal => rows => rows.map(row => ({ ...row, tag_ids: (row.tag_ids || []).map(id => id === tagOf('trip') ? tagOf(goal) : id) }));

// The Savings card that day. `bank`: the balance the bank states; `read`: the day it states it for; `rows`: a change to the ledger.
async function savings({ bank = 2440, read = DAY, rows } = {}) {
  const feed = await World.provider(), server = Atlas.server(feed.base, Atlas.archive());
  try {
    feed.day(DAY);
    feed.spoil({ transactions: rows, accounts: list => {
      const account = Object.values(list).flat().find(row => (row.plaid_account_id ?? row.id) === World.ACCOUNT.savings.pid);
      for (const [key, value] of Object.entries(account)) if (typeof value === 'string' && value.startsWith(DAY)) account[key] = value.replace(DAY, read);
      Object.assign(account, { balance: bank.toFixed(4), to_base: bank });
    } });
    const { data } = await server.read(DAY, { archive: false });
    assert.equal(data.liveOverlay.observedAsOf, DAY);
    const page = await Atlas.loadStackPage({ data });
    assert.equal(page.status(), 'rendered');
    const { stackSummary } = page.context().recommendation.payPeriodViews.find(view => view.role === 'active');
    const shown = stackSummary.savingsAtBalance || stackSummary.savings; // what the card prints
    return { balance: shown.totals.balance, goals: Object.fromEntries(shown.items.map(item => [item.id.split(':')[1], item.saved])),
      reasons: Array.from(shown.totals.reasons) };
  } finally { await feed.close(); }
}
const BLANK = { trip: null, tires: null, camera: null };

test('the balance is the bank\'s figure, whether or not the payment is in it yet', async () => {
  assert.equal((await savings()).balance, 2440);
  assert.equal((await savings({ bank: 3340 })).balance, 3340);
});

test('a goal shows when the pot covers it with every payment still to leave', async () => {
  assert.deepEqual((await savings()).goals, { trip: 0, tires: 600, camera: 700 }); // 1,540.00 covers 1,300.00
  assert.deepEqual((await savings({ bank: 2200 })).goals, { trip: 0, tires: 600, camera: 700 }); // 1,300.00, to the cent
  assert.deepEqual((await savings({ bank: 2199.99 })).goals, { trip: 0, tires: 600, camera: null }); // 1,299.99
});

// Atlas matches neither of two payments to purchases, so the 612.40 of purchases counts as owed as well:
// 2,440.00 - 900.00 - 612.40 = 927.60 covers 600.00, not 1,300.00.
test('two payments to the card that day', async () => {
  const { balance, goals } = await savings({ rows: payment(row => [priced(row, 400), priced(row, 212.4, { id: row.id + 800000 })]) });
  assert.deepEqual({ balance, goals }, { balance: 2440, goals: { trip: 0, tires: 600, camera: null } });
});

// 620.00 matches no purchase in full: 2,432.40 - 620.00 - 287.60 - 612.40 = 912.40 covers 600.00, not 1,300.00.
test('a payment that matches no purchase counts in full as still to leave', async () => {
  const { balance, goals } = await savings({ bank: 2432.4, rows: payment(row => [priced(row, 620)]) });
  assert.deepEqual({ balance, goals }, { balance: 2432.4, goals: { trip: 0, tires: 600, camera: null } });
  // The purchases belong to no goal, and the trip still needs its 900.00: 1,540.00 covers 900.00 + 600.00 = 1,500.00, not 2,200.00.
  const other = await savings({ rows: rows => rows.map(row => ({ ...row, tag_ids: (row.tag_ids || []).filter(id => id !== tagOf('trip')) })) });
  assert.deepEqual([other.balance, other.goals], [2440, { trip: 900, tires: 600, camera: null }]);
});

// Read on Nov 26 with the payment in it: 1,500.00. The 287.60 leaves a day later: 1,500.00 - 287.60 = 1,212.40 for the goals. That
// netting takes the payment off too, a second time (600.00), so the card stays blank.
test('a pot already netted for a later withdrawal stays blank', async () => {
  const { balance, goals } = await savings({ bank: 1500, read: BEFORE, rows: rows => dated(BEFORE)(forGoal('camera')(rows)) });
  assert.deepEqual({ balance, goals }, { balance: null, goals: BLANK });
});

test('a pot below zero still says so', async () => {
  const { balance, goals, reasons } = await savings({ bank: -50 });
  assert.deepEqual({ balance, goals }, { balance: null, goals: BLANK });
  assert.ok(reasons.includes('balance-negative'));
});

test('a payment dated before or after the balance reads as it did', async () => {
  const all = { trip: 0, tires: 600, camera: 700 };
  const before = await savings({ rows: dated(BEFORE) }), after = await savings({ bank: 3340, read: BEFORE });
  assert.deepEqual([before.balance, before.goals], [2440, all]);
  assert.deepEqual([after.balance, after.goals], [3340, all]);
});
