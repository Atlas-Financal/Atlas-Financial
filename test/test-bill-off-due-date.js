'use strict';
// #1705 (Budget page truth audit, part 3 item 2): a bill paid from the right account, under the right name and at
// exactly the bill's amount, one or two days before or after its due date, gets no paid check on the default page.
// The default identity rule ties a payment only on the scheduled day (scripts/provider-observe.js
// postingDateRelation); a rule can opt into a window, and which window is Grok Bot's call (rule 17).
//
// KNOWN FAILURE, recorded the way #1693 defines: the simulator's known-failure ledger carries
// `bill-paid-off-due-date` (test/ledger-simulator/known-failures.json), and the four off-day cases below are listed
// in KNOWN_UNTIED. This test asserts the outcome the household should read (the check and nothing still due) for
// every case not in that list, and the current, wrong outcome for the cases in it. When the agreed observer change
// ties a case, this test fails on that case and says so: remove it from KNOWN_UNTIED (and the ledger entry, which
// the gate then reports STALE) in the pull request that fixed it, and the case becomes an ordinary passing check.
//
// Path: the invented simulator household (test/ledger-simulator/household.js, seed 73; the kiln bill is due on its
// day 3, the 12th) -> the production observer and Live.fromObservation -> the served document -> the real Stack page
// scripts (test/lib/budget-page-harness.js) -> the bill's row on the Bills card. Expected values come from the
// journal (the bill's own invented amount), never from the code under test. Controls that must hold before and after
// any window: the due-day payment ties; a payment under another name, or from the Weekly account, does not.
// `node test/test-bill-off-due-date.js`
const assert = require('node:assert/strict');
const { build } = require('./ledger-simulator/habits');
const { observation } = require('./ledger-simulator/replay');
const { date, terms } = require('./ledger-simulator/household');
const { loadStackPage } = require('./lib/budget-page-harness');

const SEED = 73, READ_DAY = 5; // read on Oct 14, after the latest (two days late) payment has posted
const KNOWN_UNTIED = new Set(['bill-due-early-2', 'bill-due-early-1', 'bill-due-late-1', 'bill-due-late-2']);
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
  console.log('1. Control: paid on the due date, right account and name: paid');
  {
    const r = await read('bill-bills', 3);
    ok(r.checked && r.paidLabel && r.bill.stackBillPaid === true && cents(r.bill.remaining) === 0,
      'due-day payment: the row reads "Paid" with the check, nothing remaining', r.row);
  }

  console.log('2. One or two days off the due date, right account, name and amount');
  const cases = [['bill-due-early-2', 1], ['bill-due-early-1', 2], ['bill-due-late-1', 4], ['bill-due-late-2', 5]];
  const tied = [];
  for (const [habit, start] of cases) {
    const r = await read(habit, start);
    const paid = r.checked && r.bill.stackBillPaid === true && cents(r.bill.remaining) === 0;
    if (KNOWN_UNTIED.has(habit)) {
      if (paid) { tied.push(habit); continue; }
      ok(!r.checked && /aria-label="Planned \$/.test(r.row) && cents(r.bill.remaining) === bill,
        'KNOWN FAILURE #1705 ' + habit + ' (paid ' + date(start) + ', due ' + date(3) + '): no check, "Planned", the whole bill still due', r.row);
    } else {
      ok(paid, habit + ' (paid ' + date(start) + ', due ' + date(3) + '): the row reads "Paid" with the check, nothing remaining', r.row);
    }
  }
  assert.deepEqual(tied, [], 'now tied: ' + tied.join(', ') + '. Remove these from KNOWN_UNTIED here, and the '
    + 'bill-paid-off-due-date entry from test/ledger-simulator/known-failures.json, in the pull request that fixed them.');

  console.log('3. Controls that must hold with any window: another name or another account never ties');
  for (const [habit, start, label] of [['bill-renamed', 4, 'another payee name, one day late'],
    ['bill-weekly', 4, 'paid from the Weekly account, one day late']]) {
    const r = await read(habit, start);
    ok(!r.checked && r.bill.stackBillPaid !== true && cents(r.bill.remaining) === bill, habit + ': ' + label + ' stays unpaid', r.row);
  }
  console.log('PASS bill paid off its due date (#1705): ' + checks + ' checks; four off-day cases recorded as a known failure');
})().catch(error => { console.error(error); process.exitCode = 1; });
