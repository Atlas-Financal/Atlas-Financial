'use strict';
/* A savings-linked purchase is counted once when the period's actuals are
 * ready, and when actuals coverage is lost (or one category is withheld) the
 * figures that would need it are withheld rather than published without it.
 * BACKLOG #1323 follow-up, verified 2026-11-18.
 *
 * Why this holds (public/forecast.js):
 *  - the savings-item term is deducted only when spentReady; under lost
 *    coverage it is 0, and the linked charge sits in no category, so neither
 *    the hold nor the item term carries it;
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
// Trip category (106), as of Oct 14. Hand arithmetic for the active close:
// 2,500 opening + 1,400 - 400 hold = 3,500; a linked 200 adds an item term of
// 200 (3,300); an unlinked 200 Restaurants raises the hold to 500, since
// Restaurants becomes max(100, 200) (3,400).
function run(extra, mode, pool = true) {
  const w = H.baseWorld();
  w.commitments = [{ id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 600, confidence: 'confirmed', sinkingFund: true }];
  if (pool) w.savingsPool = { value: 1000 };
  w.links = [{ categoryId: 106, goalRef: { kind: 'commitment', id: 'trip' }, occurrenceDate: '2026-11-20',
    effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' }];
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
  const linkedRow = packet.transactions.find(t => Number(t.amount) === 200);
  return { active, next, hold: active.budgetHold,
    item: (active.predictedEndingBalanceTerms || {}).savingsItemSpending || 0,
    kind: linkedRow ? F.classifyCurrentPeriodTransaction(linkedRow, data.plan, { packet }).kind : null };
}
const linked = () => H.lm({ date: '2026-10-12', amount: 200, category: 106, account: 'chequing-a', payee: 'Invented outfitter' });
const unlinked = () => H.lm({ date: '2026-10-12', amount: 200, category: 'Restaurants', account: 'chequing-a', payee: 'Invented diner' });

console.log('1. A linked charge: counted once when ready, withheld (never omitted) when coverage is lost');
{
  const control = run([], 'ready'), r = run([linked()], 'ready');
  // CORE1-r4 R13 (amendment 3.5; public/forecast-ledger-reading.js): "only the exact goal tag proves Savings paid. A link-only member
  // with no goal tag is ordinary spending in its own category (or Other)". This purchase is linked by category and carries no tag.
  // Amendment 3.7 R28 ONE POT (public/forecast-period-waterfall.js): 62.40 + 200 = 262.40 is inside the 400 budget, so the hold stays
  // 400, there is no item term, and the close stays 2,500 + 1,400 - 400 = 3,500.
  ok(r.kind !== 'savings-item', 'the link-only purchase is not a savings item', r.kind);
  ok(control.active.plannedPeriodClose === 3500 && r.active.plannedPeriodClose === 3500 && r.item === 0 && r.hold === 400,
    'ready: link-only purchase is inside the one pot: hold 400, no item term, close 3,500', JSON.stringify({ close: r.active.plannedPeriodClose, item: r.item, hold: r.hold }));
  for (const mode of ['coverage lost', 'one category withheld']) {
    const l = run([linked()], mode), u = run([unlinked()], mode);
    // R13: ordinary spending, so lost coverage counts it over the plan like any other: 400 + 200 = 600, never an item term.
    // One category withheld: that category's spending is unknown, so the total hold is "unknown (null), never the other categories'
    // sum read as the whole" (public/forecast-period-waterfall.js, the total hold).
    const want = mode === 'coverage lost' ? 600 : null;
    ok(l.item === 0 && l.hold === want, `${mode}: the link-only charge is in the hold, not the item term`, JSON.stringify({ item: l.item, hold: l.hold }));
    ok(l.active.plannedPeriodClose == null && l.active.balanceAfterDeductions == null,
      `${mode}: the close and Balance After Deductions are withheld, not published without the charge`,
      JSON.stringify({ close: l.active.plannedPeriodClose, bad: l.active.balanceAfterDeductions }));
    ok(l.next != null && l.next.opening == null, `${mode}: the next period exists and its opening is withheld`, String(l.next && l.next.opening));
    // Unlinked, coverage lost: max(plan, known posted) = groceries 300 + restaurants max(100, 200) = 500. Withheld: unknown.
    const wantUnlinked = mode === 'coverage lost' ? 500 : null;
    ok(u.hold === wantUnlinked, `${mode}: an unlinked 200 purchase: the hold is ${wantUnlinked}`, String(u.hold));
  }
}

// 1b. Negative case: the same Trip-category charge with no Savings pool is
// not a savings item. It is ordinary Other spending, so the hold counts it
// in every mode: 400 + 200 = 600. The carried next opening drops by exactly
// the 200 (control 3,000, with the charge 2,800), lost coverage included.
console.log('\n1b. No Savings pool: the charge is ordinary spending, counted in every mode');
for (const mode of ['ready', 'coverage lost', 'one category withheld']) {
  const n = run([linked()], mode, false), c = run([], mode, false);
  // Ready actuals hold ONE POT (R28): 262.40 is inside 400, so the hold stays 400 and the next opening stays 3,000. Lost coverage has
  // no one pot: 400 + 200 = 600 and 3,000 - 200 = 2,800. One category withheld: the hold is unknown, and ARCHITECTURE.md (Owner
  // simplification, 2026-10-15) records "Unknown sweep means unknown dependent Budget openings": blank, never a number.
  const hold = { ready: 400, 'coverage lost': 600, 'one category withheld': null }[mode];
  const opening = { ready: 3000, 'coverage lost': 2800, 'one category withheld': null }[mode];
  const controlOpening = mode === 'one category withheld' ? null : 3000;
  ok(n.kind !== 'savings-item' && n.item === 0 && n.hold === hold,
    `${mode}: not a savings item; the hold is ${hold}`, JSON.stringify({ kind: n.kind, item: n.item, hold: n.hold }));
  ok(n.next != null && c.next != null && c.next.opening === controlOpening && n.next.opening === opening,
    `${mode}: the next opening is ${opening} (control ${controlOpening})`, JSON.stringify({ control: c.next && c.next.opening, charge: n.next && n.next.opening }));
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
