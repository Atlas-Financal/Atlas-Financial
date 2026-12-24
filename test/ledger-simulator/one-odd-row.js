'use strict';

// #1715: one posted Bills row in another currency, or with an amount that
// cannot be read, no longer blanks the whole page on a process with no
// retained picture. The row is held out of its one budget category, the
// figures it touches show the existing dash, and every other figure is the
// clean ledger's own figure. A process that holds a full picture keeps
// showing it, as before. Invented household only.
const assert = require('node:assert/strict');
const { replay } = require('./replay');

const ROW = (day) => 410000 + day; // transport.js targets this posted Bills grocery row
// Figures the held-out grocery row feeds: the category, the spending total and
// everything drawn after spending. Each shows the dash.
// RP-BUDGET re-point, rules 3.7 (one Budget pot: the deduction is max(budgeted, spent) over the pot) and 3.1-1 (a figure comes
// only from its own evidence; unsupported amounts show a dash). The household hold now has a path from the held-out row: it is
// max(budgeted 481.39, known spent + the held-out amount x), and x (another currency, or unreadable) is unknown, so the pot
// could exceed 481.39 and is not supported: it shows the dash with the other touched figures. Was: householdHold untouched
// (equal to the clean ledger's figure), which only held while each row's hold was its own max(plan, spent).
const TOUCHED = ['groceries', 'spending', 'householdHold', 'bad', 'surplus', 'billsEnd'];
// Figures with no path from that row. Each must equal the clean ledger.
const UNTOUCHED = ['income', 'cash', 'billLoad', 'cardMinimum', 'cardTarget', 'otherIncome'];

async function proveOneOddRow() {
  const seed = 37;
  const day = 5;
  const clean = (await replay(seed, day, [])).view;
  assert.ok(clean.qualified, 'control: the clean ledger qualifies');
  for (const key of [...TOUCHED, ...UNTOUCHED]) assert.equal(typeof clean.amounts[key], 'number', 'control: clean ' + key);
  assert.ok(clean.buys.some((row) => row.id === ROW(day)), 'control: the clean row is a counted purchase');

  for (const fault of ['foreign-currency', 'malformed-amount']) {
    // A fresh process: no retained picture.
    const { view: cold } = await replay(seed, day, [], fault);
    assert.equal(cold.qualified, false, fault + ': never a complete cohort');
    assert.equal(cold.retained, false, fault + ': nothing retained on a fresh process');
    for (const key of UNTOUCHED) {
      assert.equal(cold.amounts[key], clean.amounts[key], fault + ': ' + key + ' shows the clean figure');
    }
    for (const key of TOUCHED) assert.equal(cold.amounts[key], null, fault + ': ' + key + ' shows the dash');
    assert.ok(!cold.buys.some((row) => row.id === ROW(day)), fault + ': the row is held out');
    assert.ok(!cold.spendingRows.some((row) => row.id === ROW(day)), fault + ': the row is in no list');
    assert.deepEqual(cold.moves, [], fault + ': no money move on a held-out row');
    for (const key of ['bad', 'surplus']) {
      assert.ok(['unavailable', 'unknown'].includes(cold.trust[key]), fault + ': ' + key + ' is not called estimated or better');
    }

    // A warm process: yesterday's full picture stands, unchanged.
    const { raw: yesterday, view: prior } = await replay(seed, day - 1, []);
    assert.ok(prior.qualified);
    const { view: warm } = await replay(seed, day, [], fault, yesterday);
    assert.equal(warm.retained, true, fault + ': the retained full picture is served');
    assert.equal(warm.sourceDay, day - 1, fault + ': from its own day');
    for (const key of Object.keys(prior.amounts)) {
      assert.equal(warm.amounts[key], prior.amounts[key], fault + ': retained ' + key + ' unchanged');
    }
  }
}

module.exports = { proveOneOddRow };
