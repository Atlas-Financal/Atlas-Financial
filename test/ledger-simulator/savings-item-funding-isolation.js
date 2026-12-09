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
  const [charged, sameDay, moved] = await read(purchase(72101, 2899, { paid: true }), [1, 3, 4]);
  assert.deepEqual(charged.rows, [[FIRST, 222.86, 222.86], [SECOND, 38.15, 251.85]], 'tagged purchase may not fund a different item');
  assert.equal(charged.stock, 290, 'earmarking does not alter the observed stock');
  assert.deepEqual([charged.first.Funded, charged.first.Spent, charged.first.Remaining], ['$251.85', '$28.99', '$222.86']);
  assert.deepEqual(charged.second, ordinary.second, 'other item’s served terms are unchanged');
  assert.deepEqual(moved.rows, charged.rows, 'proved Savings payment and its reservation are not both deducted');
  assert.equal(moved.stock, 261.01, 'the actual posted payment is visible in observed cash');
  assert.equal(sameDay.rows[1][1], null, 'inclusion of a same-day reserve debit in the dated stock is unproven');
  const [pending] = await read(purchase(72101, 2899, { pending: true }));
  assert.deepEqual(pending.rows, charged.rows, 'the sorted pending debit reserves the same item share');

  // A $50.00 card purchase tagged to the later item exceeds its $38.15 own
  // funding. The earlier item still holds its full share, not $240.00.
  const [short] = await read(purchase(72102, 5000));
  assert.deepEqual(short.rows, [[FIRST, 251.85, 251.85], [SECOND, 0, 201.85]], 'reserve is capped at the tagged share');
  assert.deepEqual([short.second.Funded, short.second.Spent, short.second.Remaining], ['$38.15', '$50', '$201.85']);
  // Spending beyond even the earlier item's full plan cannot reserve the
  // excess from a later item's already-funded share.
  const [overPlan] = await read(purchase(72101, 27000));
  assert.deepEqual(overPlan.rows, [[FIRST, 0, 0], [SECOND, 38.15, 251.85]]);
  assert.deepEqual(overPlan.second, ordinary.second);
}

module.exports = { proveSavingsItemFundingIsolation };
if (require.main === module) proveSavingsItemFundingIsolation()
  .catch(error => { console.error(error); process.exitCode = 1; });
