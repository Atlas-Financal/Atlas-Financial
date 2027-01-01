'use strict';
/* #2806 (3,6). A card's actual payment for the next statement belongs to the
 * pay period of the debit. Opening the later card cannot show it a second
 * time. The minimum shown there is what was open when this period started.
 * The sheet's full earlier purchase balance is separate; subtract current
 * payments once only, with the remaining minimum as a floor.
 *
 * All amounts invented, see ledger-simulator/card-ended-purchase-carry.
 * Hand income 1000, planned Budget 150, no other outlay, no new spending
 * beyond the Budget. Running Surplus is 850 less what is still open of the
 * minimum and less what was paid beyond the purchases the Budget counted:
 * a plain payment repays those first, and nothing of it comes off again
 * (the one card rule, sentences 2, 3 and 6; #2525).
 */
const assert = require('node:assert/strict');
const { read, loadWorld, paid, NEXT_LATE: NOW } = require('./ledger-simulator/card-ended-purchase-carry');
const buy = (amount, date = '2026-10-02') => ['card', amount, date, 'purchase'];
// One monthly statement, before the old period; every qualified early
// payment after it is toward the next minimum (no other minimum is due).
const monthly = world => (rows, options) => world(rows, { ...options, edit(input) {
  options.edit(input);
  input.data.plan.obligations = input.data.plan.obligations.filter(one => one.date !== '2026-09-25');
  input.data.debts.find(debt => debt.id === 'travelvisa').statementCloseDay = 15;
} });
const CASES = [
  // Name, prior purchase, earlier pay, current spend, min, current pay,
  // row [paid,total], sheet min/spent, paid, earlier, owing, Surplus.
  ['minimum fully paid before', 100, 40, 0, 30, 0, [0, 0], ['Minimum', 0, 0, 60, 60], 850],
  ['minimum partly paid before', 100, 20, 0, 30, 0, [0, 10], ['Minimum', 10, 0, 80, 80], 840],
  // The 5 repays 5 of the 80; 30 - 20 - 5 = 5 is still held: 850 - 5.
  ['part before, rest partially paid today', 100, 20, 0, 30, 5, [5, 10], ['Minimum', 10, 5, 80, 75], 845],
  ['part before, current payment pending', 100, 20, 0, 30, 5, [5, 10], ['Minimum', 10, 5, 80, 75], 840, true],
  // 45 + 55 = 100 and 45 + 20 = 65 meet the 60, and all of it repays the 100 counted before: 850 - 0.
  ['45 early, 55 more today pays all of the earlier 100', 100, 45, 0, 60, 55, [55, 15], ['Minimum', 15, 55, 55, 0], 850],
  ['45 early, 20 more today leaves 35 earlier debt', 100, 45, 0, 60, 20, [20, 15], ['Minimum', 15, 20, 55, 35], 850],
  ['45 early, 5 today, no earlier purchases', 0, 45, 0, 60, 5, [5, 15], ['Minimum', 15, 5, null, 10], 835],
  ['all paid before, no earlier purchases', 0, 40, 0, 30, 0, [0, 0], ['Minimum', 0, 0, null, 0], 850],
  // The old-debt payment in #2806 (3) now stands in the row on this base,
  // even when current purchases exceed it, and occurs once in its list.
  ['older debt payment beside no new spending', 100, 0, 0, 25, 72.58, [72.58, 25], ['Minimum', 25, 72.58, 100, 27.42], 850],
  ['older debt payment beside new spending', 100, 0, 110, 25, 72.58, [72.58, 110], ['Spent', 110, 72.58, 100, 137.42], 850],
  ['minimum already paid and current spending', 100, 40, 15, 30, 0, [0, 15], ['Spent', 15, 0, 60, 75], 850],
  // 45 + 80 = 125 left, 100 + 5 of it repays counted purchases: 20 comes off, and the 100 is met: 850 - 20.
  ['partial early minimum, new spending and sufficient current payment', 100, 45, 5, 100, 80, [80, 55], ['Spent', 5, 80, 55, 0], 830],
];
const money = text => text == null || text.includes('—') ? null : Number(text.replace(/[^\d.\-]/g, ''));
const text = html => html?.replace(/<[^>]*>/g, '').trim();
function amount(sheet, name) {
  return money(text(new RegExp('<dt>' + name + '</dt><dd[^>]*>([\\s\\S]*?)</dd>').exec(sheet)?.[1]));
}
async function proveCreditNextMinimumSheet() {
  const world = monthly(loadWorld()), failures = [];
  for (const [name, old, early, spent, minimum, payment, expectedRow, expectedSheet, expectedSurplus, pending = false] of CASES) {
    const today = payment ? paid(payment, NOW) : [];
    const current = pending ? [[...today[0].slice(0, 4), { ...today[0][4], is_pending: true, status: 'pending' }]] : today;
    const rows = [...(old ? [buy(old, '2026-09-20')] : []), ...(early ? paid(early, '2026-09-30') : []),
      ...(spent ? [buy(spent)] : []), ...current];
    const page = await read(world, NOW, rows, { secondMinimum: minimum, statement: true });
    const row = page.line.creditRow;
    const printed = [money(text(/class="stack-credit-x[^"]*"[^>]*>([\s\S]*?)<\/span>/.exec(page.row)?.[1])),
      money(text(/class="stack-credit-of[^"]*"[^>]*>([\s\S]*?)<\/i>/.exec(page.row)?.[1]))];
    const sheet = [expectedSheet[0], amount(page.sheet, expectedSheet[0]), amount(page.sheet, 'Paid back'),
      amount(page.sheet, 'Earlier purchases to repay'), amount(page.sheet, 'Still owing')];
    const list = [...page.sheet.matchAll(/Payment sent<\/span><span[^>]*>\+?([^<]*)</g)].map(m => money(m[1]));
    if (pending) assert.equal(page.line.minimumRemainder.amount, 10, 'pending display does not cover the minimum');
    const actual = [[row.paid, row.total], printed, sheet, list, page.view.stackSummary.surplus.amount];
    const expected = [expectedRow, expectedRow, expectedSheet, payment ? [payment] : [], expectedSurplus];
    try { assert.deepEqual(actual, expected); console.log('PASS ' + name); }
    catch (_) { failures.push(name + ': ' + JSON.stringify({ actual, expected })); console.log('FAIL ' + failures.at(-1)); }
  }
  assert.equal(failures.length, 0, failures.join('\n'));
}
if (require.main === module) proveCreditNextMinimumSheet().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { proveCreditNextMinimumSheet };
