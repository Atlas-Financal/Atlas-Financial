'use strict';
/* The waterfall's Credit dropdown (owner, Dale, 2026-11-20): "only showing what minimums are due that pay period. And once
 * that minimum is paid I want a check mark here as well."
 *
 *   - Its rows are the selected period's published credit lines with a minimum, payment or target (falling back to
 *     stackSummary.bills.cardMinimums when no lines are published): a card with nothing due, paid or targeted has no row.
 *   - A row carries a check exactly when the Credit block's one reading (StackCredit.line, Forecast.stackCreditLines)
 *     publishes that card's minimumCovered.value as true, joined by debt id. Soft when that coverage is estimated. None
 *     for false or 'unknown', none in a projected or future period, none without a published coverage.
 *   - Amounts and the Credit total are unchanged.
 *
 * Driven through the rendered waterfall with the real shell, waterfall and Credit block. Invented ids, names and amounts.
 * `node test/test-stack-credit-minimum-checks.js`
 */
const { standIn } = require('./lib/stack-credit-target');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };

function load(waterfallSource = read('public/stack-waterfall.js')) {
  const ctx = { console, URLSearchParams, Intl, Map, WeakMap, Number, String, Object, Array, JSON, Math, Date,
    location: { search: '' }, document: { addEventListener: () => {}, getElementById: () => null } };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('public/stack-shell.js'), ctx);
  const fns = {};
  const register = ctx.StackBlocks.register.bind(ctx.StackBlocks);
  // Desk ruling (E): the Credit lines are Forecast's view publication; standIn places the stubbed lines there first.
  ctx.StackBlocks.register = (name, fn) => { fns[name] = standIn(fn); register(name, fns[name]); };
  vm.runInContext(waterfallSource, ctx);
  vm.runInContext(read('public/stack-credit.js'), ctx);
  return fns;
}
const fig = (amount, trust = 'calculated') => ({ amount, trust, reasons: [] });
const covered = (value, trust = 'calculated') => ({ value, trust, reasons: [] });
const line = (id, cov, minimumAmount = 10, paidAmount = 1) => ({ id, label: 'Forecast ' + id, paid: fig(paidAmount), spent: fig(1), net: fig(0), minimum: fig(minimumAmount), toGo: fig(0),
  state: 'x', status: 'paid-back', minimumCovered: cov, balance: fig(null), transactions: [] });

// Invented period: three minimums due (cardA paid, cardB not yet, cardE paid on an estimated check), the HELOC's cash
// minimum with no published coverage, and cardC whose minimum is not due this period although its coverage reads true.
// Each line's minimum matches its cardMinimums amount below; cardC publishes nothing due, paid or targeted, so the
// dropdown (which now reads the credit lines) gives it no row.
const LINES = [line('cardA', covered(true), 25), line('cardB', covered(false), 30), line('cardC', covered(true), 0, 0),
  line('cardD', covered('unknown'), 15), line('cardE', covered(true, 'estimated'), 12), line('heloc', covered('unknown'), 210)];
function view(over = {}) {
  return Object.assign({ start: '2031-03-01', end: '2031-03-14', timelineRole: 'current',
    stackSummary: { bills: { mortgage: 0, other: 0, trust: 'calculated',
      cardMinimums: [{ debtId: 'cardA', amount: 25 }, { debtId: 'cardB', amount: 30 }, { debtId: 'cardD', amount: 15 },
        { debtId: 'cardE', amount: 12 }, { debtId: 'heloc', amount: 210 }] },
      surplus: { amount: 1, terms: { income: 1, bills: 0, household: 0, mortgage: 0, credit: 292 }, trust: 'calculated' } } }, over);
}
function render(v, { lines = LINES, source } = {}) {
  const fns = load(source);
  const el = { innerHTML: '', addEventListener: () => {}, querySelector: () => null };
  fns.waterfall(el, { data: { debts: [], meta: { asOf: '2031-03-10' }, liveOverlay: null }, plan: {},
    recommendation: { payPeriodViews: [v] }, selectedPeriodKey: v.start,
    Forecast: lines ? { cardPeriodMovements: () => ({}), stackCreditLines: () => ({ lines, totals: { completeness: 'complete' } }) } : null });
  const rows = Object.fromEntries([...el.innerHTML.matchAll(/<li class="wf-card" data-row="card" data-debt-id="([^"]*)">([\s\S]*?)<\/li>/g)]
    .map(m => [m[1], m[2]]));
  return { html: el.innerHTML, rows };
}
const CHECK = /<span class="wf-check( stack-est)?" role="img" aria-label="Minimum paid">✓<\/span>/;

console.log('1. Only the minimums due this pay period');
{
  const { rows } = render(view());
  ok(JSON.stringify(Object.keys(rows)) === '["cardA","cardB","cardD","cardE","heloc"]', 'the rows are exactly the period\'s cardMinimums, in order',
    JSON.stringify(Object.keys(rows)));
  ok(!('cardC' in rows), 'a card with no minimum due this period has no row, even with a covered check published');
}

console.log('2. A check once the minimum is paid');
{
  const { html, rows } = render(view());
  ok(CHECK.test(rows.cardA) && !/stack-est/.test(rows.cardA.match(CHECK)[0]), 'due and covered (calculated): a plain check', rows.cardA);
  ok(!CHECK.test(rows.cardB), 'due but not covered: no check');
  ok(!CHECK.test(rows.cardD), 'coverage unknown: no check');
  ok(CHECK.test(rows.cardE) && !/stack-est/.test(rows.cardE.match(CHECK)[0]), 'covered on an estimated check: the same plain check');
  ok(/aria-label="Minimum paid">/.test(rows.cardA) && /aria-label="Minimum paid">/.test(rows.cardE) && !/estimated/.test(rows.cardE),
    'both checks have the same accessible name, with no "estimated"');
  ok(!CHECK.test(rows.heloc), 'the HELOC with no published coverage: no check');
  // Whatever the page's money format (whole dollars since #1480), each row prints its own published amount.
  ok(/\$25(\.00)?(?![\d.,])/.test(rows.cardA) && /\$30(\.00)?(?![\d.,])/.test(rows.cardB) && /\$210(\.00)?(?![\d.,])/.test(rows.heloc),
    'each row keeps its published amount');
  ok((html.match(/✓/g) || []).length === 2, 'exactly two checks in the dropdown');
}

console.log('3. Never guessed');
{
  ok(!CHECK.test(render(view({ timelineRole: 'future' })).html), 'a future period: no check');
  ok(!CHECK.test(render(view({ evidenceState: 'projected' })).html), 'a projected period: no check');
  ok(!CHECK.test(render(view(), { lines: null }).html), 'no Credit reading (no Forecast): no check, and the rows still show');
  ok(Object.keys(render(view(), { lines: null }).rows).length === 5, 'the due rows are unchanged without a reading');
  // A line joins a row by debt id only: a line labelled like cardB but with another id never lends its check to cardB's
  // row. It may draw its own row (rows now come from the published lines), and the check sits only on that row.
  const byName = [line('Forecast cardB', covered(true))];
  const named = view();
  named.stackSummary.creditBreakdown = { rows: [{ debtId: 'cardB', amount: 30, trust: 'calculated' }] };
  const mismatch = render(named, { lines: byName });
  ok(!CHECK.test(mismatch.rows.cardB), 'a line whose id differs is never matched by its name: the cardB row has no check', mismatch.rows.cardB);
  ok(CHECK.test(mismatch.rows['Forecast cardB']) && (mismatch.html.match(/✓/g) || []).length === 1,
    'the check appears once, only on the row that carries the line\'s own id');
}

console.log('3b. Only a coverage Forecast vouches for (REVIEWER 2, 7047727410)');
{
  // The reviewer's case: one period bill with an unrecognised confidence word makes the bills split's trust, and so
  // the card's minimumCovered trust, 'unknown' (or 'unavailable') while value stays true. No check is drawn.
  for (const trust of ['unknown', 'unavailable', undefined, null, 'verified-ish']) {
    const lines = [line('cardA', { value: true, trust, reasons: ['bill-confidence-unrecognised'] })];
    ok(!CHECK.test(render(view(), { lines }).html), `covered true with trust ${JSON.stringify(trust)}: no check`);
  }
  const verified = render(view(), { lines: [line('cardA', covered(true, 'verified'))] }).rows.cardA;
  ok(CHECK.test(verified) && /aria-label="Minimum paid">/.test(verified), 'covered true, verified: a plain check');
}

// These are published amounts. Left can differ from both the minimum and the rounded payment.
{
  for (const [minimum, paid, left, coveredState, expected] of [
    [0.37, 0, 0.37, false, '$0 / $0.37 Minimum $0.37 Left $0.37'],
    [25, 24.63, 0.37, false, '$25 / $25 Minimum $25 Left $0.37'],
    [25, 25, 0, true, '$25 / $25 Minimum $25 ✓ Left $0'],
    [25, null, null, 'unknown', '— / $25 Minimum $25 Left —'],
    [25, 0, 25, false, '$0 / $25 Minimum $25 Left $25'],
  ]) {
    const trust = left === null ? 'unavailable' : 'calculated';
    const card = { ...line('cardA', covered(coveredState), minimum, paid), paidBack: fig(paid, trust),
      target: fig(minimum), stillToPayBack: fig(left, trust) };
    const v = view();
    v.stackSummary.creditBreakdown = { rows: [{ debtId: card.id, amount: left, trust }] };
    const row = render(v, { lines: [card] }).rows.cardA;
    const printed = row.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    assert.ok(printed.endsWith(' ' + expected), printed);
    assert.equal(CHECK.test(row), coveredState === true);
  }
}

console.log('4. Mutants are caught');
{
  const src = read('public/stack-waterfall.js');
  const truthy = src.replace('covered.value !== true || !CHECK_TRUST.has(covered.trust)', '!covered.value || !CHECK_TRUST.has(covered.trust)');
  assert.notEqual(truthy, src);
  ok(CHECK.test(render(view(), { source: truthy }).rows.cardD), 'reading coverage as truthy (a check for \'unknown\') is caught');
  const noFuture = src.replace("if (!view || view.timelineRole === 'future' || projected) return '';", "if (!view) return '';");
  assert.notEqual(noFuture, src);
  ok(CHECK.test(render(view({ timelineRole: 'future' }), { source: noFuture }).html), 'dropping the projected-period guard is caught');
  const anyTrust = src.replace("covered.value !== true || !CHECK_TRUST.has(covered.trust)", "covered.value !== true");
  assert.notEqual(anyTrust, src);
  ok(CHECK.test(render(view(), { source: anyTrust, lines: [line('cardA', covered(true, 'unknown'))] }).html),
    'dropping the trust requirement (a check on unknown trust) is caught');
}

console.log(`\nAll ${checks} credit minimum check checks passed`);
