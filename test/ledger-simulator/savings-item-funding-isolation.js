'use strict';

// #2181: a tagged card purchase is money the Savings pot already owes the card. Rule: take the charge out first, then share what is
// left, so the shares plus the unpaid charge never exceed the pot. This replaces the reading this case used to hold (#821 7563782364,
// #2307 7563892628: no card reserve for a tagged spend), which promised the unpaid charge to a goal a second time.
// All rows and values are invented.
const assert = require('node:assert/strict');
const { build } = require('./habits');
const { update, SEED } = require('./savings-item-remaining');
const Memory = require('../../scripts/server-observation-memory');
const { loadStackPage } = require('../lib/budget-page-harness');
const { walk } = require('../lib/served-visibility');

const FIRST = 'commitment:kite', SECOND = 'commitment:loom';
const OPEN = 29000;

function purchase(tag, cents, { pending = false, paid = false } = {}) {
  const event = build(SEED, paid ? 'savings-covered' : 'savings-card', 1);
  const ids = new Set(event.purchases[0].ids);
  for (const row of event.rows) {
    if (ids.has(row.id)) Object.assign(row, { cents, tags: tag === null ? [] : [tag], ...(pending ? { pending: true } : {}) });
    if (paid && row.key === 'pool') row.payee = 'QQ129 TFR-TO C/C';
  }
  event.entries = event.entries.filter(entry => !(pending && ids.has(entry.id)));
  for (const entry of event.entries) if (ids.has(entry.id)) entry.cents = cents;
  event.onlyItemOnCard = true;
  return event;
}

async function show(data) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(row => row.timelineRole === 'current');
  const stack = view.stackSummary.savings;
  const terms = id => Object.fromEntries([...page.sandbox.StackSheet.html(page.context(), 'savings:' + id)
    .matchAll(/<dt[^>]*>([^<]+)<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/g)].map(([, label, cell]) => [label, walk(cell).text]));
  return { rows: Array.from(stack.items, row => [row.id, row.saved, row.needed]), stock: stack.totals.balance,
    first: terms(FIRST), second: terms(SECOND) };
}

async function read(event, days = [1], opening = OPEN) {
  const memory = Memory.create();
  await update(memory, event, 0, opening);
  const result = [];
  for (const day of days) result.push(await show(await update(memory, event, day, opening)));
  return result;
}

const cents = value => Math.round(value * 100);
// The shares plus what the pot still owes the card, against the pot itself.
function fits(state, owed, why) {
  const shares = state.rows.reduce((sum, [, saved]) => sum + cents(saved), 0);
  assert.ok(shares + owed <= cents(state.stock), why + ': ' + shares + ' + ' + owed + ' fits ' + cents(state.stock));
}

async function proveSavingsItemFundingIsolation() {
  // Opening: 290.00 = 251.85 for the earlier item + 38.15 for the later item.
  // Earlier tagged card purchase: its remaining share is 251.85 - 28.99
  // = 222.86. The 28.99 is still in the observed pot but cannot fund item two:
  // 290.00 - 28.99 = 261.01, and 261.01 - 222.86 = 38.15.
  // After the qualified matching payment, the observed pot falls by 28.99;
  // the reservation releases once, with the same item shares either way.
  const [ordinary] = await read(purchase(null, 2899));
  assert.deepEqual(ordinary.rows, [[FIRST, 251.85, 251.85], [SECOND, 38.15, 251.85]]);
  // After the matching payment the observed pot is 261.01 and nothing is owed: 261.01 - 222.86 = 38.15 again. One subtraction, never two.
  const [charged, sameDay, moved] = await read(purchase(72101, 2899, { paid: true }), [1, 3, 4]);
  assert.deepEqual(charged.rows, [[FIRST, 222.86, 222.86], [SECOND, 38.15, 251.85]], 'the unpaid charge funds no item');
  fits(charged, 2899, 'an unpaid charge on the earlier item');
  assert.equal(charged.stock, 290, 'earmarking does not alter the observed stock');
  // Funded = the share + Spent = 222.86 + 28.99 = 251.85, and Remaining = Funded - Spent = 222.86. The two Funded figures are the
  // whole pot, never more: 251.85 + 38.15 = 290.00.
  assert.deepEqual([charged.first.Funded, charged.first.Spent, charged.first.Remaining], ['$251.85', '$28.99', '$222.86']);
  assert.equal(charged.second.Funded, '$38.15', 'the later item\u2019s served Funded follows its share');
  assert.deepEqual(moved.rows, [[FIRST, 222.86, 222.86], [SECOND, 38.15, 251.85]],
    'after the payment the observed pot falls by 28.99 and the charge is no longer owed: the same shares, counted once');
  fits(moved, 0, 'after the matching payment');
  assert.equal(moved.stock, 261.01, 'the actual posted payment is visible in observed cash');
  // Control, ambiguous: a same-day payment may or may not already be in the dated balance, so the later share stays HELD (not an
  // exact figure) exactly as before; removing a duplicate reserve is not proof of order.
  assert.equal(sameDay.rows[1][1], null, 'inclusion of a same-day reserve debit in the dated stock is unproven: held');
  // Control, independently ordered: the payment dated after the balance reading is exact (see moved above).
  const [pending] = await read(purchase(72101, 2899, { pending: true }));
  assert.deepEqual(pending.rows, charged.rows, 'the sorted pending debit reserves the same item share');

  // A $50.00 card purchase tagged to the later item exceeds its $38.15 own
  // funding. It leaves the pot first: 290.00 - 50.00 = 240.00. The earlier item needs 251.85 and gets 240.00; the later item,
  // still short 251.85 - 50.00 = 201.85, gets 0.00.
  const [short] = await read(purchase(72102, 5000));
  assert.deepEqual(short.rows, [[FIRST, 240, 251.85], [SECOND, 0, 201.85]], 'the charge leaves the pot before either item gets a share');
  fits(short, 5000, 'a charge above the later item\u2019s own funding');
  // Funded = 0.00 + 50.00 = 50.00; Remaining = 50.00 - 50.00 = 0.00.
  assert.deepEqual([short.second.Funded, short.second.Spent, short.second.Remaining], ['$50', '$50', '$0']);
  // Controls for a card payment tagged to the later item (paid from Savings on day 3, the day of the balance reading). Ambiguous: the
  // payment may or may not already be in that dated balance, so the later share stays HELD, never an exact figure. Independently
  // ordered: the payment dated after the reading (day 4) is exact, counted once. Savings paid 28.99, which is neither the 50.00
  // purchase nor that purchase rounded up, so it is matched to no purchase and all 50.00 is still owed (the cautious reading): the
  // observed pot is 290.00 - 28.99 = 261.01, less 50.00 = 211.01, all of it to the earlier item.
  const [, shortSameDay, shortOrdered] = await read(purchase(72102, 5000, { paid: true }), [1, 3, 4]);
  assert.equal(shortSameDay.rows[1][1], null, 'ambiguous same-day payment: the later share stays held');
  assert.deepEqual(shortOrdered.rows, [[FIRST, 211.01, 251.85], [SECOND, 0, 201.85]], 'independently ordered payment: exact');
  assert.equal(shortOrdered.stock, 261.01, 'the later payment is visible in observed cash once');
  fits(shortOrdered, 5000, 'an unmatched payment');
  // Spending beyond even the earlier item's full plan leaves it a zero claim (never negative). All 270.00 is owed to the card:
  // 290.00 - 270.00 = 20.00 for the later item.
  const [overPlan] = await read(purchase(72101, 27000));
  assert.deepEqual(overPlan.rows, [[FIRST, 0, 0], [SECOND, 20, 251.85]]);
  fits(overPlan, 27000, 'a charge above the earlier item\u2019s plan');
  assert.equal(overPlan.second.Funded, '$20');
}

module.exports = { proveSavingsItemFundingIsolation };
if (require.main === module) proveSavingsItemFundingIsolation()
  .catch(error => { console.error(error); process.exitCode = 1; });
