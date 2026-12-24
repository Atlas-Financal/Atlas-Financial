'use strict';
// Rule 17 (#1705, #1821): an off-date payment needs qualifying history, a native
// recurring link or the approved note. These four samples have none. Compare
// the served Stack row and its remaining amount with the invented journal.
const assert = require('node:assert/strict');
const { build } = require('./ledger-simulator/habits');
const { observation } = require('./ledger-simulator/replay');
const { date, terms } = require('./ledger-simulator/household');
const { loadStackPage } = require('./lib/budget-page-harness');

const SEED = 73, READ_DAY = 5; // read on Oct 14, after the latest (two days late) payment has posted
let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };
const quiet = async fn => { const e = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = e; } };

// The kiln bill's row as the Stack page draws it, and Forecast's own row for the same occurrence.
async function read(habit, start) {
  const seen = await quiet(() => observation(SEED, READ_DAY, [build(SEED, habit, start)]));
  ok(seen.qualified, habit + ': the invented reading is qualified (a current, complete refresh)');
  const page = await loadStackPage({ data: seen.data });
  ok(page.status() === 'rendered', habit + ': the Stack page renders');
  const html = page.blockHtml('cards');
  const i = html.indexOf('data-stack-sheet="bill:kiln@' + date(3) + '"');
  ok(i >= 0, habit + ': the kiln bill row for its ' + date(3) + ' occurrence is drawn');
  const row = html.slice(html.lastIndexOf('<li', i), html.indexOf('</li>', i));
  const view = page.context().recommendation.payPeriodViews.find(v => v.role === 'active');
  const bill = view.bills.find(b => b.id === 'kiln' && b.date === date(3));
  return { row, bill, checked: /class="sc-check"[^>]*aria-label="Paid"/.test(row), paidLabel: /aria-label="Paid \$/.test(row) };
}
const cents = v => Math.round(v * 100);

(async () => {
  const bill = terms(SEED).bill; // the invented kiln amount in cents (the journal's, not the observer's)
  // RP-BILLS owner Rule 2 (2026-12-16: a name alone never settles a bill): the journal carries no payment history,
  // native link or approved note for the kiln, so even the due-day debit is a name only. It is held as the occurrence's
  // name-only payment (counted once) but never Paid: the row stays planned with the full bill due.
  console.log('1. Due date, right account and name, no history: a name only, not paid (Rule 2)');
  {
    const r = await read('bill-bills', 3);
    ok(!r.checked && !r.paidLabel && /aria-label="Planned \$/.test(r.row)
      && r.bill.stackBillPaid === false && r.bill.status === 'still due' && cents(r.bill.remaining) === bill,
      'due-day payee-only payment: the row stays planned with the full bill due (Rule 2)', r.row);
  }

  console.log('2. One or two days off the due date, right account, name and amount');
  const cases = [['bill-due-early-2', 1], ['bill-due-early-1', 2], ['bill-due-late-1', 4], ['bill-due-late-2', 5]];
  for (const [habit, start] of cases) {
    const r = await read(habit, start);
    ok(!r.checked && !r.paidLabel && /aria-label="Planned \$/.test(r.row)
      && r.bill.stackBillPaid === false && r.bill.status === 'still due' && cents(r.bill.remaining) === bill,
      habit + ' on ' + date(start) + ': the row stays planned with the full bill due', r.row);
  }

  console.log('3. Controls that must hold with any window: another name or another account never ties');
  for (const [habit, start, label] of [['bill-renamed', 4, 'another payee name, one day late'],
    ['bill-weekly', 4, 'paid from the Weekly account, one day late']]) {
    const r = await read(habit, start);
    ok(!r.checked && r.bill.stackBillPaid === false && cents(r.bill.remaining) === bill, habit + ': ' + label + ' stays unpaid', r.row);
  }
  console.log('PASS bill paid off its due date (#1705): ' + checks + ' checks');
})().catch(error => { console.error(error); process.exitCode = 1; });
