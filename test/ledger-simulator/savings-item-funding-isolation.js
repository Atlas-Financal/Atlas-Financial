'use strict';

// #2181: a tagged card purchase reserves its own share of the Savings pot,
// never shares held for a different item. All rows and values are invented.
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

async function proveSavingsItemFundingIsolation() {
  // Opening: 290.00 = 251.85 for the earlier item + 38.15 for the later item.
  // Earlier tagged card purchase: its remaining share is 251.85 - 28.99
  // = 222.86. The 28.99 is still in the observed pot but cannot fund item two.
  // After the qualified matching payment, the observed pot falls by 28.99;
  // the reservation releases once, with the same item shares either way.
  const [ordinary] = await read(purchase(null, 2899));
  assert.deepEqual(ordinary.rows, [[FIRST, 251.85, 251.85], [SECOND, 38.15, 251.85]]);
  // Dale (#821 7563782364), Dot's FINISH (#2307 7563892628): the observed Savings balance funds the open goals due-date-first,
  // and an open goal claims only its goal less its tagged Spent, with no card reserve for that same spend. Before the card is
  // paid the 28.99 is still in the observed pot, so the later item receives it: 290 - 222.86 = 67.14. After the matching payment
  // the observed pot is 261.01, so the later item's share falls by the payment (38.15): one subtraction, never two.
  const [charged, sameDay, moved] = await read(purchase(72101, 2899, { paid: true }), [1, 3, 4]);
  assert.deepEqual(charged.rows, [[FIRST, 222.86, 222.86], [SECOND, 67.14, 251.85]], 'the observed balance funds the later item');
  assert.equal(charged.stock, 290, 'earmarking does not alter the observed stock');
  // Funded is the current published share, the card's, against the goal less Spent; it never reads the pre-purchase opening.
  assert.deepEqual([charged.first.Funded, charged.first.Spent, charged.first.Remaining], ['$222.86', '$28.99', '$222.86']);
  assert.equal(charged.second.Funded, '$67.14', 'the later item\u2019s served Funded follows its share');
  assert.deepEqual(moved.rows, [[FIRST, 222.86, 222.86], [SECOND, 38.15, 251.85]],
    'after the payment the observed pot falls by 28.99 and the later item\u2019s share falls with it, once');
  assert.equal(moved.stock, 261.01, 'the actual posted payment is visible in observed cash');
  // Control, ambiguous: a same-day payment may or may not already be in the dated balance, so the later share stays HELD (not an
  // exact figure) exactly as before; removing a duplicate reserve is not proof of order.
  assert.equal(sameDay.rows[1][1], null, 'inclusion of a same-day reserve debit in the dated stock is unproven: held');
  // Control, independently ordered: the payment dated after the balance reading is exact (see moved above).
  const [pending] = await read(purchase(72101, 2899, { pending: true }));
  assert.deepEqual(pending.rows, charged.rows, 'the sorted pending debit reserves the same item share');

  // A $50.00 card purchase tagged to the later item exceeds its $38.15 own
  // funding. The earlier item still holds its full share, not $240.00.
  const [short] = await read(purchase(72102, 5000));
  // The later item claims 251.85 - 50.00 = 201.85 and receives what the observed pot leaves after the earlier item: 38.15.
  assert.deepEqual(short.rows, [[FIRST, 251.85, 251.85], [SECOND, 38.15, 201.85]], 'no reserve for the same spend: the pot funds the later item');
  assert.deepEqual([short.second.Funded, short.second.Spent, short.second.Remaining], ['$38.15', '$50', '$201.85']);
  // Controls for a card payment tagged to the later item (paid from Savings on day 3, the day of the balance reading). Ambiguous: the
  // payment may or may not already be in that dated balance, so the later share stays HELD, never an exact figure. Independently
  // ordered: the payment dated after the reading (day 4) is exact, counted once.
  const [, shortSameDay, shortOrdered] = await read(purchase(72102, 5000, { paid: true }), [1, 3, 4]);
  assert.equal(shortSameDay.rows[1][1], null, 'ambiguous same-day payment: the later share stays held');
  assert.deepEqual(shortOrdered.rows, [[FIRST, 251.85, 251.85], [SECOND, 9.16, 201.85]], 'independently ordered payment: exact');
  // Spending beyond even the earlier item's full plan leaves it a zero claim (never negative); the observed 290 then funds the
  // later item's whole 251.85 and 38.15 stays unallocated.
  const [overPlan] = await read(purchase(72101, 27000));
  assert.deepEqual(overPlan.rows, [[FIRST, 0, 0], [SECOND, 251.85, 251.85]]);
  assert.equal(overPlan.second.Funded, '$251.85');
}

module.exports = { proveSavingsItemFundingIsolation };
if (require.main === module) proveSavingsItemFundingIsolation()
  .catch(error => { console.error(error); process.exitCode = 1; });
