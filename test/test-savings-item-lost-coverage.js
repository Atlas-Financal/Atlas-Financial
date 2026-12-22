'use strict';
/* Rules this file reads (corrected 2026-12-22): OD-062, only the goal's own tag takes a purchase out of the Household Budget, so
 * one that only sits in the goal's category is ordinary spending; Amendment 3.7, the Budget is one pot, the larger of total
 * budgeted and total spent; Amendment 3.5, a tagged goal purchase does not come off Surplus; Amendments 3.3 and 3.6, a figure
 * that a dropped row of unknown size could change stays blank, and Surplus may read low, never high.
 *
 * A savings-linked purchase is counted once when the period's actuals are
 * ready, and when actuals coverage is lost (or one category is withheld) the
 * figures that would need it are withheld rather than published without it.
 * BACKLOG #1323 follow-up, verified 2026-11-18.
 *
 * Why this holds (public/forecast.js):
 *  - there is no savings-item term: a tagged purchase is not deducted, and
 *    one linked only by its category is in the hold, under lost coverage too;
 *  - a linked charge needs a Savings pool, and a pool with an allocation
 *    policy puts the next opening on the S1 seed (current Bills stock less
 *    the remaining household requirement). That seed needs complete
 *    transaction coverage for the stock AND a known spent on every category,
 *    so under lost coverage it is null and the close and next opening are
 *    withheld, never a figure missing the charge.
 * An unlinked category purchase IS counted by the lost-coverage hold
 * (max(plan, known posted)); this test pins that too, so no comment can again
 * claim the two are treated alike.
 *
 * Mutant (recorded on the PR): making the S1 seed non-null under lost coverage
 * (drop the transactionCoverage gate on the stock and the spent-known gate on
 * the remaining budget) publishes a next opening of 80 and fails section 2.
 *
 * Invented data only. `node test/test-savings-item-lost-coverage.js`
 */
const H = require('./acceptance/harness.js');
const F = require('../public/forecast.js');
const closingInput = require('./fixtures/savings-future-closing-data');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail !== '' ? ' — ' + detail : ''}`);
};

// 1. Harness world: pay 1,400 on Oct 9, Groceries 300 + Restaurants 100
// (hold 400), a 62.40 grocery purchase, a Savings pool, a trip linked by the
// Trip category (106) and by the trip's tag (201), as of Oct 14. Hand
// arithmetic for the active close: 2,500 opening + 1,400 - 400 hold = 3,500,
// Surplus 1,400 - 400 = 1,000. Untagged Trip 200: spent 62.40 + 200 = 262.40,
// inside the 400 pot, nothing moves. Untagged Trip 400: spent 462.40, the pot
// is 462.40, so 3,437.60 and 937.60. Tagged 200 or 400: nothing moves.
// Lost coverage keeps the careful sum of rows: Trip 200 is in no budgeted row
// (400 + 200 = 600); 200 Restaurants is max(100, 200) (500).
function run(extra, mode, pool = true) {
  const w = H.baseWorld();
  w.commitments = [{ id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 600, confidence: 'confirmed', sinkingFund: true }];
  if (pool) w.savingsPool = { value: 1000 };
  w.tags = [{ id: 201, name: 'Invented trip' }];
  w.links = [{ categoryId: 106 }, { tagId: 201 }].map(by => ({ ...by, goalRef: { kind: 'commitment', id: 'trip' },
    occurrenceDate: '2026-11-20', effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' }));
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    H.lm({ date: '2026-10-11', amount: 62.4, category: 'Groceries', account: 'chequing-a', payee: 'Invented grocer' }), ...extra];
  const { data, packet, error } = H.dataOf(w);
  if (error) throw error;
  if (mode !== 'ready') {
    packet.transactionCoverage = 'incomplete';
    if (mode === 'one category withheld') {
      packet.coverageExceptCategories = true;
      packet.droppedCategoryRows = [{ date: '2026-10-11', categoryId: 'groceries' }];
    }
  }
  const views = F.recommend(data.plan, w.asOf, { debts: data.debts, currentPeriodActuals: packet }).payPeriodViews;
  const active = views.find(v => v.start === '2026-10-09'), next = views.find(v => v.start === '2026-10-23');
  const linkedRow = packet.transactions.find(t => t.displayedPayee === 'Invented outfitter');
  return { active, next, hold: active.budgetHold, surplus: active.stackSummary.surplus.amount,
    item: (active.predictedEndingBalanceTerms || {}).savingsItemSpending || 0,
    kind: linkedRow ? F.classifyCurrentPeriodTransaction(linkedRow, data.plan, { packet }).kind : null };
}
const linked = (amount = 200, tagged = false) => H.lm({ date: '2026-10-12', amount, category: 106, account: 'chequing-a',
  payee: 'Invented outfitter', ...(tagged ? { tagIds: [201] } : {}) });
const unlinked = () => H.lm({ date: '2026-10-12', amount: 200, category: 'Restaurants', account: 'chequing-a', payee: 'Invented diner' });

console.log('1. A linked charge: counted once when ready, withheld (never omitted) when coverage is lost');
{
  const figures = r => JSON.stringify([r.active.plannedPeriodClose, r.surplus, r.hold, r.item]);
  const control = run([], 'ready'), r = run([linked()], 'ready'), big = run([linked(400)], 'ready');
  const t = run([linked(200, true)], 'ready'), bigTagged = run([linked(400, true)], 'ready');
  ok(t.kind === 'savings-item' && r.kind === 'unclassified', 'only the tagged purchase classifies as a savings item (OD-062)', `${t.kind}, ${r.kind}`);
  ok(figures(control) === '[3500,1000,400,0]' && figures(r) === '[3500,1000,400,0]',
    'ready, untagged 200: inside the one 400 pot, close 3,500, Surplus 1,000', figures(r));
  ok(figures(big) === '[3437.6,937.6,462.4,0]', 'ready, untagged 400: the pot is the 462.40 spent, once (3,437.60; Surplus 937.60)', figures(big));
  ok(t.surplus === 1000 && t.hold === 400 && bigTagged.surplus === 1000 && bigTagged.hold === 400,
    'ready, tagged 200 or 400: a goal purchase is outside the pot and does not come off Surplus', `${figures(t)} ${figures(bigTagged)}`);
  for (const mode of ['coverage lost', 'one category withheld']) {
    const l = run([linked()], mode), u = run([unlinked()], mode);
    // One category withheld: a Groceries row of unknown size was dropped, so what the Budget takes is unknown: blank, never a
    // figure that could be too small (Amendments 3.3, 3.6).
    const dropped = mode === 'one category withheld';
    ok(l.item === 0 && l.hold === (dropped ? null : 600), dropped ? `${mode}: the hold is blank and there is no item term`
      : `${mode}: the untagged charge is in the hold (400 + 200 = 600), once, with no item term`, JSON.stringify({ item: l.item, hold: l.hold }));
    const lt = run([linked(200, true)], mode);
    ok(dropped ? lt.surplus === null && l.surplus === null : l.surplus === 800 && Number.isFinite(lt.surplus) && lt.surplus <= 1000,
      dropped ? `${mode}: Surplus is blank` : `${mode}: Surplus reads low, never high (untagged 1,400 - 600 = 800; tagged at most 1,000)`,
      JSON.stringify([l.surplus, lt.surplus]));
    ok(l.active.plannedPeriodClose == null && l.active.balanceAfterDeductions == null,
      `${mode}: the close and Balance After Deductions are withheld, not published without the charge`,
      JSON.stringify({ close: l.active.plannedPeriodClose, bad: l.active.balanceAfterDeductions }));
    ok(l.next != null && l.next.opening == null, `${mode}: the next period exists and its opening is withheld`, String(l.next && l.next.opening));
    ok(u.hold === (dropped ? null : 500), dropped ? `${mode}: the hold stays blank beside an unlinked 200 purchase`
      : `${mode}: an unlinked 200 purchase IS counted by the hold (max(100, 200) + 300 = 500)`, String(u.hold));
  }
}

// 1b. Negative case: the same Trip-category charge with no Savings pool is
// not a savings item. It is ordinary Other spending, so the hold counts it.
// Ready, one pot (3.7): 200 fits in the 400 (next opening 3,000 as without
// it); 400 makes it 462.40 (3,000 - 62.40 = 2,937.60). Lost coverage: 400 +
// 200 = 600, next opening 2,800. A dropped row of unknown size: both blank.
console.log('\n1b. No Savings pool: the charge is ordinary spending, counted in every mode');
for (const mode of ['ready', 'coverage lost', 'one category withheld']) {
  const n = run([linked()], mode, false), c = run([], mode, false), b = run([linked(400)], mode, false);
  const want = { ready: [400, 3000, 3000, 462.4, 2937.6], 'coverage lost': [600, 3000, 2800, 800, 2600],
    'one category withheld': [null, null, null, null, null] }[mode];
  ok(n.kind !== 'savings-item' && b.kind !== 'savings-item' && n.item === 0 && b.item === 0 && n.hold === want[0] && b.hold === want[3],
    `${mode}: not a savings item; the hold is ${want[0]} with the 200 and ${want[3]} with 400`, JSON.stringify({ kind: n.kind, item: n.item, hold: [n.hold, b.hold] }));
  ok(n.next != null && c.next != null && b.next != null && c.next.opening === want[1] && n.next.opening === want[2] && b.next.opening === want[4],
    `${mode}: the next opening is ${want[1]} without it, ${want[2]} with the 200, ${want[4]} with 400`,
    JSON.stringify([c, n, b].map(x => x.next && x.next.opening)));
}

// 2. The S1 seed: the incumbent future-closing fixture carries a known next
// opening (80) when actuals are ready; with transaction coverage lost the seed
// is null, so the opening and the active close are withheld.
console.log('\n2. The S1 seed is withheld under lost coverage');
{
  const seed = lost => {
    const x = closingInput();
    if (lost) x.opts.currentPeriodActuals.transactionCoverage = 'incomplete';
    const views = F.recommend(x.plan, x.asOf, { ...x.opts, weeklyVariable: 0, debts: [] }).payPeriodViews
      .filter(v => v.role !== 'lookback');
    return { close: views[0].plannedPeriodClose, opening: views[1].opening, source: views[1].openingSource };
  };
  const ready = seed(false), lost = seed(true);
  ok(ready.opening === 80 && ready.source === 'carry-forward' && ready.close === 80,
    'ready: the next opening is carried (80)', JSON.stringify(ready));
  ok(lost.opening == null && lost.close == null, 'coverage lost: the next opening and the close are withheld', JSON.stringify(lost));
}

if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nAll savings-item lost-coverage checks passed.');
