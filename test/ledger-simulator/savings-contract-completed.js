'use strict';

const assert = require('node:assert/strict');
const { reading, debit } = require('./savings-contract-fixture');
const { date } = require('./household');

// Rule 3. The 100 debit is already in the 190 balance. Before close the first
// claim is 151.85. After either kind of close, all 190 goes to the second goal.
async function proveSavingsCompletedPeriod() {
  const close = input => { input.data.plan.commitments.find(g => g.id === 'kite').settledOn = date(6); };
  const read = (day, edit) => reading({ day, edit, event: debit(1, 10000) });
  for (const day of [5, 12]) {
    const before = await read(day);
    assert.equal(before.goal('kite').completed, false);
    assert.equal(before.goal('kite').text, 'Invented kite | Oct 21, 2026 | ✓ | Funded | $100 spent of $251.85');
    assert.equal(before.goal('loom').item.saved, 38.15);
  }
  for (const result of [await read(8, close), await read(13)]) {
    const done = result.goal('kite');
    assert.equal(done.completed, true, 'both owner and date closes belong in the Completed group');
    assert.equal(done.text, 'Invented kite | ✓ | Completed | $100 spent of $251.85');
    assert.ok(done.item?.saved == null && done.item?.needed == null);
    assert.equal(done.terms.Spent, '$100');
    assert.equal(result.goal('loom').text, 'Invented loom | Dec 11, 2026 | $190 | of $251.85');
    assert.deepEqual([result.totals.saved, result.totals.needed, result.totals.unallocated], [190, 251.85, 0]);
  }
  // The next pay period: a goal that finished in an earlier one stays in the Completed group (owner, 2027-01-01).
  const earlierDate = await read(15);
  assert.equal(earlierDate.goal('kite').text, 'Invented kite | ✓ | Completed | $100 spent of $251.85');
  assert.equal(earlierDate.goal('kite').completed, true);
  const earlierClose = await read(15, close);
  // OD-062: the tally carries across pay periods until two weeks after the item's date, Oct 21 + 14 = Nov 4. On Oct 24 the
  // closed goal is still on the card with it. (How it leaves is savings-item-two-weeks.)
  assert.match(earlierClose.goal('kite').text, /\$100 spent of \$251\.85$/, 'the tally is still on the card');
  assert.ok(earlierClose.goal('kite').item?.saved == null, 'and it takes nothing from the pot');
  for (const result of [earlierDate, earlierClose]) assert.equal(result.goal('loom').item.saved, 190);
}

module.exports = { proveSavingsCompletedPeriod };
