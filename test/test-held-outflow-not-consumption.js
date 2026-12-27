'use strict';
// Historical Rank 18 baseline, superseded for qualified posted cash by D6.
/* Rank 18 (lead ruling under OD-021): a loan/mortgage payment or reversed
 * income is never household consumption. A Mortgage-labelled debit, or a
 * debit in an income category, that no other owner claims (represented bill,
 * obligation, debt or card payment, transfer) is held To confirm: out of
 * every spending category, Other spending and budget progress, and deducted
 * exactly once from Balance After Deductions and from the planned close as
 * its own named term (the savings-item pattern). Never both, never neither.
 *
 * Invented world only (test/acceptance/harness.js): biweekly salary 1,400
 * received Oct 9, plan Groceries 300 + Eating out 100 (budget hold 400),
 * opening 2,500 on chequing, as-of Oct 14, no bills. Every expected figure
 * is hand arithmetic on those inputs:
 *   control:          BAD 1,400 - 0 - 400 = 1,000; close 2,500 + 1,400 - 0 - 400 = 3,500
 *   3.7 and N4-U. Posted 400 fits the plan. Pending 400 stays separate under R42.
 *   The posted 50 is pay taken back, not spending (#2616): it comes off beside the plan and never out of its unused room.
 *   1,400 - 50 - 400 = 950 and 2,500 + 1,400 - 50 - 400 = 3,450. With the 400 in the plan as well: the same 950 and 3,450.
 * In every case the budget hold stays 400, Other spending 0 and household
 * budget progress actual 0: the held money is not consumption.
 *
 * Also: a pending held debit still leaves cash (deducted the same), and the
 * private period-history projection fails closed on a non-zero held term
 * (owner stop pending Dale: the field is not in its allowlist yet), while a
 * period with no held term projects exactly as before.
 *
 * `node test/test-held-outflow-not-consumption.js`
 */
// Current cases partition posted Other spending from the residual held term,
// while preserving the independent proof for saved historical terms.
const H = require('./acceptance/harness.js');
const { withInventedCards } = require('./lib/invented-card-evidence');
// The shared history fixture declares no cards; the held-term forgery below needs a published BAD, which needs card information
// (a missing card blanks BAD, CROSS-1). Local to this test; the shared fixture stays untouched.
const F = require('../public/forecast.js');
const Pg = require('../scripts/private-period-history-postgres');
const History = require('../scripts/private-period-history');
const { input, capture } = require('./fixtures/private-period-history-input');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};
const near = (a, b) => typeof a === 'number' && Math.abs(a - b) < 0.005;

const MORTGAGE = 116;
function world(extra) {
  const w = H.baseWorld();
  w.debts = withInventedCards(w.asOf, w.debts || []);
  w.categories.push({ id: MORTGAGE, name: 'Mortgage' });
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    ...extra];
  return w;
}
const mortgage = (o = {}) => H.lm({ date: '2026-10-12', amount: 400, category: MORTGAGE, account: 'chequing-a', payee: 'Invented lender', ...o });
const incomeDebit = () => H.lm({ date: '2026-10-13', amount: 50, category: 'Payroll', account: 'chequing-a', payee: 'Invented clawback' });

function run(extra) {
  const w = world(extra);
  const { data, packet, error } = H.dataOf(w);
  if (error) throw error;
  const v = F.recommend(data.plan, w.asOf, { debts: data.debts, currentPeriodActuals: packet })
    .payPeriodViews.find(r => r.start === '2026-10-09');
  return {
    v, plan: data.plan, packet,
    other: (v.householdBudget.find(r => r.id === 'other-spending') || {}).spent || 0,
    progress: v.budgetProgress && v.budgetProgress.household && v.budgetProgress.household.actual
      ? v.budgetProgress.household.actual.amount : null,
  };
}

const control = run([]);
console.log('\n=== control: no held debit ===');
ok(near(control.v.balanceAfterDeductions, 1000), 'BAD 1,400 - 400 = 1,000', String(control.v.balanceAfterDeductions));
ok(near(control.v.plannedPeriodClose, 3500), 'close 2,500 + 1,400 - 400 = 3,500', String(control.v.plannedPeriodClose));
ok(!control.v.heldOutflowsToConfirm && !Object.hasOwn(control.v.predictedEndingBalanceTerms || {}, 'heldOutflowSpending')
  && !Object.hasOwn(control.v.plannedPeriodCloseTerms || {}, 'heldOutflowSpending'), 'nothing held, no held term published');

for (const [name, extra, held, bad, close, beside = 0] of [ // beside: comes off beside the Budget hold
  ['a 400 Mortgage-labelled debit, no planned mortgage', [mortgage()], 400, 1000, 3500], // 3.7 and N4-U
  ['the same debit still pending', [mortgage({ pending: true })], 400, 600, 3100],
  ['a 50 debit in an income category (a reversal)', [incomeDebit()], 50, 950, 3450, 50], // #2616
  ['both together', [mortgage(), incomeDebit()], 450, 950, 3450], // 3.7 and N4-U
]) {
  console.log(`\n=== ${name} ===`);
  const r = run(extra);
  const t = r.v.predictedEndingBalanceTerms || {}, c = r.v.plannedPeriodCloseTerms || {};
  ok(near(r.v.balanceAfterDeductions, bad), `BAD ${bad}: deducted once`, String(r.v.balanceAfterDeductions));
  const pending = extra.filter(row => row.is_pending === true);
  const residual = pending.reduce((sum, row) => sum + Number(row.amount), 0);
  const moved = held - residual;
  ok(near(t.heldOutflowSpending || 0, residual + beside) && t.closes === true, 'only pending and pay taken back stay beside the Budget and the terms close');
  ok(near(r.v.plannedPeriodClose, close) && near(c.heldOutflowSpending || 0, residual),
    'the close deducts each cash amount exactly once');
  ok(near(r.v.budgetHold, Math.max(400, moved)) && near(t.householdBudgetHold, Math.max(400, moved)), 'posted cash is in Budget hold'); // 3.7
  ok(r.other === moved && r.progress === moved, 'Other and household progress include posted cash only');
  const list = r.v.heldOutflowsToConfirm;
  const listed = Math.round((list?.recon || []).reduce((sum, row) => sum + Number(row.amount) * 100, 0));
  ok((list?.recon.length || 0) === pending.length && listed === Math.round(residual * 100),
    'only the pending rows stay in To confirm');
  for (const tx of r.packet.transactions.filter(x => x.id !== r.packet.transactions[0].id)) {
    const cls = F.classifyCurrentPeriodTransaction(tx, r.plan, { packet: r.packet, currentPeriodActuals: r.packet });
    ok(cls.kind === 'held-outflow' && cls.householdSpending === false && cls.needsConfirmation === true,
      `${tx.categoryLabel} raw row remains unassigned, never marked as an identified payment`, `${cls.kind}/${cls.reason}`);
  }
}

console.log('\n=== a completed period: the listed rows and the deducted term still agree ===');
{
  // As-of Oct 24, Oct 9-22 is a completed (lookback) period. A posted 400
  // and a pending 50 Mortgage debit are partitioned, never counted twice.
  const w = H.baseWorld('2026-10-24');
  w.debts = withInventedCards(w.asOf, w.debts || []);
  w.categories.push({ id: MORTGAGE, name: 'Mortgage' });
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    mortgage(), mortgage({ date: '2026-10-13', amount: 50, pending: true })];
  const { data, packet, error } = H.dataOf(w);
  if (error) throw error;
  const v = F.recommend(data.plan, w.asOf, { debts: data.debts, currentPeriodActuals: packet })
    .payPeriodViews.find(r => r.start === '2026-10-09');
  const list = v.heldOutflowsToConfirm, t = v.predictedEndingBalanceTerms || {};
  const listed = list ? Math.round(list.recon.reduce((sum, row) => sum + Number(row.amount) * 100, 0)) : null;
  const moved = v.householdBudget.find(r => r.id === 'other-spending');
  ok(listed === 5000 && near(list.total, 50) && near(t.heldOutflowSpending, 50) && t.closes === true
    && moved?.spent === 400, 'completed period: 400 posted in Other, 50 held, terms close');
}

console.log('\n=== lost coverage: the held row is still deducted once (#1323 review) ===');
{
  // The reviewer's invented world: when the period's actuals are not fully
  // covered, the household hold counts the known posted rows, so on main a
  // held row's twin (Other spending) was carried out of cash. The held term
  // must do the same, or the next period opens 400 too high.
  //   no debit:      next period opens 2,500 + 1,400 - 400 (hold) + ... = 3,000
  //   400 posted debit: 3,000 - 400 = 2,600, counted once in known Other.
  const nextOpening = (mode, extra) => {
    const w = world([H.lm({ date: '2026-10-11', amount: 62.4, category: 'Groceries', account: 'chequing-a', payee: 'Invented grocer' }), ...extra]);
    const { data, packet, error } = H.dataOf(w);
    if (error) throw error;
    packet.transactionCoverage = 'incomplete';
    if (mode === 'one category withheld') {
      packet.coverageExceptCategories = true;
      packet.droppedCategoryRows = [{ date: '2026-10-11', categoryId: 'groceries' }];
    }
    const views = F.recommend(data.plan, w.asOf, { debts: data.debts, currentPeriodActuals: packet }).payPeriodViews;
    const active = views.find(r => r.start === '2026-10-09'), next = views.find(r => r.start === '2026-10-23');
    return { opening: next && next.opening, hold: active.budgetHold, held: active.heldOutflowsToConfirm };
  };
  {
    const mode = 'coverage lost';
    const control = nextOpening(mode, []), held = nextOpening(mode, [mortgage()]);
    ok(near(control.opening, 3000), `${mode}, control: next period opens at 3,000`, String(control.opening));
    ok(near(held.opening, 2600), `${mode}: the held 400 is carried out of cash once, next period opens at 2,600 (not 3,000)`, String(held.opening));
    ok(near(held.hold, 800) && !held.held,
      `${mode}: Budget reserves the 400 without a second deduction`, JSON.stringify({ hold: held.hold, held: held.held && held.held.total }));
  }
  {
    // 3.7 (ONE POT, TL ruling): the Budget deduction is max(total budgeted, total spent). With the Groceries
    // category's rows withheld (the Oct 11 row dropped), total spent is unknown, so max(400, unknown) is unknown: the hold is
    // null, never a number, and so is every opening that sums it (2,500 + 1,400 - unknown). Withheld, never 3,000 or 2,600.
    const mode = 'one category withheld';
    const control = nextOpening(mode, []), held = nextOpening(mode, [mortgage()]);
    ok(control.opening === null && control.hold === null, `${mode}, control: the hold and the next opening are withheld (null)`,
      JSON.stringify({ opening: control.opening, hold: control.hold }));
    ok(held.opening === null, `${mode}: with the 400 posted the next opening is withheld too (null), never 3,000`, String(held.opening));
    ok(held.hold === null && !held.held,
      `${mode}: the hold is withheld (null) and the 400 is not held a second time`, JSON.stringify({ hold: held.hold, held: held.held && held.held.total }));
  }
}

console.log('\n=== period history projection: a held term is persisted, never dropped (owner decision 2026-11-18) ===');
{
  // Harness stub: a copy without a .git checkout has no engine version, and capture fails closed
  // (history-engine-version-unavailable). Outside a checkout only, supply the deployed-runtime metadata the engine reads,
  // with an invented 40-hex commit, and restore the environment afterwards. A real checkout keeps its own git path.
  const fsys = require('fs'), path = require('path');
  const saved = { RENDER: process.env.RENDER, RENDER_GIT_COMMIT: process.env.RENDER_GIT_COMMIT };
  const restoreEnv = () => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } };
  if (!fsys.existsSync(path.join(__dirname, '..', '.git'))) {
    process.env.RENDER = 'true'; process.env.RENDER_GIT_COMMIT = 'c4c4c4c4' + 'e'.repeat(32);
  }
  try {
  const reseal = candidate => {
    const body = { schema: candidate.schema, capturedAt: candidate.capturedAt, content: candidate.content };
    return { ...body, captureId: History.contract.digest(body) };
  };
  const withCards = x => { x.data.debts = withInventedCards(x.data.meta.asOf, x.data.debts || []); return x; };
  const plain = capture(withCards(input({ bills: [{ id: 'hydro', label: 'Invented hydro', amount: 50, frequency: 'monthly', day: 5, confidence: 'confirmed' }] })));
  let projected = null, error = null;
  try { projected = Pg.project(plain); } catch (e) { error = e; }
  ok(projected && projected.schema === Pg.PROJECTION_SCHEMA, 'a period with no held term projects exactly as before', error && error.code);
  ok(projected && !Object.hasOwn(projected.content.publication.predictedEndingBalanceTerms || {}, 'heldOutflowSpending'),
    'no held term is invented where none was published');
  const forged = JSON.parse(JSON.stringify(plain));
  const terms = forged.content.publication.predictedEndingBalanceTerms;
  ok(terms && typeof terms === 'object', 'the fixture publishes BAD terms to forge');
  if (terms) {
    terms.heldOutflowSpending = 40;
    let kept = null, code = null;
    try { kept = Pg.project(reseal(forged)); } catch (e) { code = e.code; }
    ok(kept && kept.content.publication.predictedEndingBalanceTerms.heldOutflowSpending === 40,
      'a non-zero held term is persisted as published, never silently dropped', String(code));
  }
  } finally { restoreEnv(); }
}

function hasBrowser() {
  try { require.resolve('playwright'); return true; } catch { return false; }
}
(async () => {
  if (!hasBrowser() || process.env.ATLAS_SKIP_BROWSER === '1') {
    console.log('\n  SKIP  page cases: Playwright Chromium is not available here');
  } else {
    console.log('\n=== page: the face shows To confirm only when a held term is published ===');
    const face = async extra => H.withBudget(world(extra), async p => p.page.evaluate(() => {
      const slot = document.querySelector('[data-blend-extra-term="heldOutflowSpending"]');
      const note = document.querySelector('[data-budget-held-outflows-browse]');
      return { slot: slot ? slot.textContent.replace(/\s+/g, ' ').trim() : null,
        extras: document.querySelectorAll('[data-blend-extra-term]').length,
        note: note ? note.textContent.replace(/\s+/g, ' ').trim() : null };
    }));
    const none = await face([]);
    ok(none.extras === 0 && none.slot === null && none.note === null, 'control: no extra face slot and no To confirm note', JSON.stringify(none));
    const held = await face([mortgage({ pending: true })]);
    ok(held.extras === 1 && /To confirm\s*\$400\.00/.test(held.slot || ''), 'held: one face slot, To confirm $400.00, copied from the term', JSON.stringify(held));
    ok(/To confirm \$400\.00 1 payment · not counted as spending/.test(held.note || ''), 'held: the browse note lists one pending payment, not spending', held.note);
    await H.closeBrowser();
  }
  console.log(failures ? `\n${failures} FAILED` : '\nAll held-outflow checks passed');
  process.exit(failures ? 1 : 0);
})();
