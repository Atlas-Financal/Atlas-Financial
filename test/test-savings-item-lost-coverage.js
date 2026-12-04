'use strict';
/* A tag-linked purchase is counted once on its pot when the period's actuals
 * are ready. It does not also lower the close: a tagged purchase is paid
 * from the pot. When actuals coverage is lost (or one category is withheld)
 * the close and Balance After Deductions stay withheld.
 * BACKLOG #1323 follow-up, verified 2026-11-18, retargeted when pot
 * assignment became the item tag.
 *
 * Why this holds:
 *  - ready: the tag classifies the charge as a savings item, so the hold
 *    stays 400. The item term stays 0. The close stays 3,500. The pot
 *    records paid 200 (need 600 - 200 = 400, saved 400).
 *  - lost coverage: the close and Balance After Deductions are withheld.
 *    The lost-coverage hold seeds the known 200 into Other (hold 600)
 *    while the pot still records paid 200. The old "in neither the hold
 *    nor the item term" figure existed when a category link removed the
 *    charge from every category.
 *  - a category purchase with no item tag is not a savings item. The hold
 *    counts it. An unlinked category purchase is counted the same way.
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
// 2,500 opening + 1,400 - 400 hold = 3,500. A tagged 200 does not add an
// item term, so the close stays 3,500 and the pot records paid 200. An
// unlinked 200 Restaurants raises the hold to 500, since Restaurants
// becomes max(100, 200).
function run(extra, mode, pool = true) {
  const w = H.baseWorld();
  w.commitments = [{ id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 600, confidence: 'confirmed', sinkingFund: true }];
  if (pool) w.savingsPool = { value: 1000 };
  w.tags = [{ id: 201, name: 'invented-trip-tag' }];
  w.links = [{ tagId: 201, goalRef: { kind: 'commitment', id: 'trip' }, occurrenceDate: '2026-11-20',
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
  const advice = F.recommend(data.plan, w.asOf, { debts: data.debts, currentPeriodActuals: packet });
  const views = advice.payPeriodViews;
  const active = views.find(v => v.start === '2026-10-09'), next = views.find(v => v.start === '2026-10-23');
  const linkedRow = packet.transactions.find(t => Number(t.amount) === 200);
  const pub = F.savingsFundingPublication(advice.savingsFunding, { asOf: w.asOf, advice });
  const paid = pub && pub.rows && pub.rows.find(row => row.key === 'commitment:trip')?.commitmentCost?.confirmedLinkedPaid;
  return { active, next, hold: active.budgetHold,
    item: (active.predictedEndingBalanceTerms || {}).savingsItemSpending || 0,
    kind: linkedRow ? F.classifyCurrentPeriodTransaction(linkedRow, data.plan, { packet }).kind : null,
    paid: paid && paid.status === 'known' ? paid.amount : null };
}
const linked = () => H.lm({ date: '2026-10-12', amount: 200, category: 106, tagIds: [201], account: 'chequing-a', payee: 'Invented outfitter' });
const categoryOnly = () => H.lm({ date: '2026-10-12', amount: 200, category: 106, account: 'chequing-a', payee: 'Invented outfitter' });
const unlinked = () => H.lm({ date: '2026-10-12', amount: 200, category: 'Restaurants', account: 'chequing-a', payee: 'Invented diner' });

console.log('1. A linked charge: counted once when ready, withheld (never omitted) when coverage is lost');
{
  const control = run([], 'ready'), r = run([linked()], 'ready');
  ok(r.kind === 'savings-item', 'the linked purchase classifies as a savings item', r.kind);
  ok(control.active.plannedPeriodClose === 3500 && r.active.plannedPeriodClose === 3500 && r.item === 0 && r.hold === 400 && r.paid === 200,
    'ready: hold 400, item term 0, close stays 3,500, and the pot records paid 200',
    JSON.stringify({ close: r.active.plannedPeriodClose, item: r.item, hold: r.hold, paid: r.paid }));
  for (const mode of ['coverage lost', 'one category withheld']) {
    const l = run([linked()], mode), u = run([unlinked()], mode);
    ok(l.item === 0 && l.hold === 600 && l.paid === 200,
      `${mode}: the item term stays 0, the pot still records paid 200, and the lost-coverage hold seeds the 200`,
      JSON.stringify({ item: l.item, hold: l.hold, paid: l.paid }));
    ok(l.active.plannedPeriodClose == null && l.active.balanceAfterDeductions == null,
      `${mode}: the close and Balance After Deductions are withheld, not published without the charge`,
      JSON.stringify({ close: l.active.plannedPeriodClose, bad: l.active.balanceAfterDeductions }));
    ok(l.next != null && l.next.opening == null, `${mode}: the next period exists and its opening is withheld`, String(l.next && l.next.opening));
    ok(u.hold === 500, `${mode}: an unlinked 200 purchase IS counted by the hold (max(100, 200) + 300 = 500)`, String(u.hold));
  }
}

// 1b. A Trip-category charge with no item tag does not assign a pot, whether
// or not a Savings pool exists. It is ordinary Other spending, so the hold
// counts it in every mode: 400 + 200 = 600. The carried next opening drops
// by exactly the 200 (control 3,000, with the charge 2,800).
console.log('\n1b. A category with no item tag is ordinary spending, counted in every mode');
for (const mode of ['ready', 'coverage lost', 'one category withheld']) {
  const n = run([categoryOnly()], mode, false), c = run([], mode, false);
  ok(n.kind !== 'savings-item' && n.item === 0 && n.hold === 600,
    `${mode}: not a savings item; the hold counts it (400 + 200 = 600)`, JSON.stringify({ kind: n.kind, item: n.item, hold: n.hold }));
  ok(n.next != null && c.next != null && c.next.opening === 3000 && n.next.opening === 2800,
    `${mode}: the next opening drops by the 200 (3,000 to 2,800)`, JSON.stringify({ control: c.next && c.next.opening, charge: n.next && n.next.opening }));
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
