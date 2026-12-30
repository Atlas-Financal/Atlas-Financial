'use strict';
/* The waterfall's Credit dropdown (owner, Dale, 2026-12-02): "just the owed and total for every line item". Each row is the card's name
 * and "paid / total" and nothing else: no check mark, no Minimum, no Left, no caption, no date. This supersedes the 2026-11-20
 * rule that a paid minimum draws a check here; the published coverage still reaches the card sheet.
 *
 *   - Its rows are the selected period's published credit lines with a minimum, payment or target (falling back to
 *     stackSummary.bills.cardMinimums when no lines are published): a card with nothing due, paid or targeted has no row.
 *   - No row carries a check, whatever coverage and trust Forecast publishes, in any period.
 *   - Each row's paid / total pair is built by Forecast's own publishCreditRows: the total is the larger of the card's spending and its
 *     minimum (amendment 3.8), and a side with no known activity prints $0 (3.6).
 *   - The Credit total is unchanged.
 *
 * Driven through the rendered waterfall with the real shell, waterfall and Credit block. Invented ids, names and amounts.
 * node test/test-stack-credit-minimum-checks.js
 */
const { standIn, withTargets } = require('./lib/stack-credit-target');
const { pairInDollars } = require('./lib/whole-dollars');
const Publisher = require('../public/forecast-card-period.js');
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
// Since D3c the row prints the line's minimumPaid over its minimum: the stub derives minimumPaid the way
// Forecast publishes it — withheld when coverage is unknown, otherwise the paid amount capped at the minimum.
const bareLine = (id, cov, minimumAmount = 10, paidAmount = 1, spentAmount = 1) => ({ id, label: 'Forecast ' + id, paid: fig(paidAmount), spent: fig(spentAmount), net: fig(0), minimum: fig(minimumAmount), toGo: fig(0),
  minimumPaid: cov.value === 'unknown' || paidAmount == null ? fig(null, 'unavailable') : fig(Math.min(paidAmount, minimumAmount)),
  paidBack: fig(paidAmount), target: fig(minimumAmount), stillToPayBack: fig(0),
  state: 'x', status: 'paid-back', minimumCovered: cov, balance: fig(null), transactions: [] });
// Forecast publishes the row pair itself (line.creditRow, D70 3c) and the renderer prints it and nothing else. The pair here is built by
// Forecast's own publisher from the stubbed line, never by a formula of this test: paid over the larger of the card's spending and the minimum due (3.8).
const publishedRow = card => ({ ...card, creditRow: Publisher.publishCreditRows({ lines: withTargets([{ ...card, creditRow: undefined }]), totals: {} }).lines[0].creditRow });
const line = (...args) => publishedRow(bareLine(...args));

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
const CHECK = /wf-check|✓|Minimum paid|Minimum covered/;
const DESCRIPTOR = /Minimum|Left|Paid back|Target|Owed|✓/;
const printedOf = row => row.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

console.log('1. Only the minimums due this pay period');
{
  const { rows } = render(view());
  // Re-point (3.6: a card row with no known activity prints $0 on each side; TL prevention (a): every card the stack lists has its row, in order).
  ok(JSON.stringify(Object.keys(rows)) === '["cardA","cardB","cardC","cardD","cardE","heloc"]', 'the rows are exactly the period\'s published credit lines, in order',
    JSON.stringify(Object.keys(rows)));
  ok(printedOf(rows.cardC).endsWith(' $0 / $1') && !CHECK.test(rows.cardC), 'a card with no minimum due lists its spending, $0 / $1 (3.8), with no check, although its published coverage reads true', printedOf(rows.cardC));
  const quiet = render(view(), { lines: [line('cardC', covered(true), 0, 0, 0)] }).rows.cardC;
  ok(printedOf(quiet).endsWith(' $0 / $0') && !CHECK.test(quiet), 'a card with nothing due and nothing spent lists as $0 / $0 (3.6), with no check', printedOf(quiet));
}

console.log('2. No check mark and no descriptor, whatever coverage Forecast publishes (owner, Dale, 2026-12-02)');
{
  const { html, rows } = render(view());
  for (const id of ['cardA', 'cardB', 'cardD', 'cardE', 'heloc']) {
    ok(!CHECK.test(rows[id]) && !DESCRIPTOR.test(printedOf(rows[id])), `${id}: the row prints no check and no descriptor`, printedOf(rows[id]));
  }
  ok(!CHECK.test(html) && !DESCRIPTOR.test(printedOf(html.split('wf-credit')[1] || '').replace(/Credit/, '')), 'no check and no descriptor anywhere in the dropdown');
    ok(printedOf(rows.cardA).endsWith(' $1 / $25') && printedOf(rows.cardB).endsWith(' $1 / $30') && printedOf(rows.cardD).endsWith(' $1 / $15') && printedOf(rows.cardE).endsWith(' $1 / $12') && printedOf(rows.heloc).endsWith(' $1 / $210'),
    'each row keeps its published paid amount over its total and nothing else (3.6: a known amount prints as itself, so unknown coverage does not hide a known $1)', JSON.stringify([rows.cardA, rows.cardB, rows.cardD, rows.cardE, rows.heloc].map(printedOf)));
  // The renderer's own contract, whatever Forecast publishes: a side with no published amount is a dash, never $0.
  const withheld = render(view(), { lines: [{ ...line('heloc', covered('unknown'), 210), creditRow: { paid: null, total: 210, held: false, exact: false } }] }).rows.heloc;
  ok(printedOf(withheld).endsWith(' — / $210'), 'a pair published with no paid amount prints a dash for that side, never $0', printedOf(withheld));
  ok(!/wf-due|wf-caption|paid-caption/.test(html), 'no date, caption or header label');
}

console.log('3. Covered, projected and future periods print the same rows');
{
  ok(!CHECK.test(render(view({ timelineRole: 'future' })).html), 'a future period: no check');
  ok(!CHECK.test(render(view({ evidenceState: 'projected' })).html), 'a projected period: no check');
  ok(!CHECK.test(render(view(), { lines: null }).html), 'no Credit reading (no Forecast): no check, and the rows still show');
  ok(Object.keys(render(view(), { lines: null }).rows).length === 5, 'the due rows are unchanged without a reading');
  const byName = [line('Forecast cardB', covered(true))];
  const named = view();
  named.stackSummary.creditBreakdown = { rows: [{ debtId: 'cardB', amount: 30, trust: 'calculated' }] };
  const mismatch = render(named, { lines: byName });
  ok(!CHECK.test(mismatch.html), 'a line whose id differs draws no check on any row');
  for (const trust of ['unknown', 'unavailable', undefined, null, 'verified-ish', 'verified']) {
    const lines = [line('cardA', { value: true, trust, reasons: [] })];
    ok(!CHECK.test(render(view(), { lines }).html), `covered true with trust ${JSON.stringify(trust)}: still no check`);
  }
}

// The row prints Forecast's published pair, the paid amount over the larger of spending and minimum (3.8), and no descriptor or left.
{
  for (const [minimum, paid, left, coveredState, expected, spent = 1] of [
    [0.37, 0, 0.37, false, '$0 / $0.37', 0],
    [0.37, 0, 0.37, false, '$0 / $1'],
    [25, 24.63, 0.37, false, '$24.63 / $25'],
    [25.4, 25, 0.4, false, '$25 / $25.40'],
    [0.37, 0.37, 0, true, '$0.37 / $0.37', 0.37],
    [0.37, 0.37, 0, true, '$0.37 / $1'],
    [25, 25, 0, true, '$25 / $25'],
    [25, null, null, 'unknown', '$0 / $25'],
    [25, 0, 25, false, '$0 / $25'],
  ]) {
    const trust = left === null ? 'unavailable' : 'calculated';
    const card = publishedRow({ ...bareLine('cardA', covered(coveredState), minimum, paid, spent), paidBack: fig(paid, trust),
      target: fig(minimum), stillToPayBack: fig(left, trust) });
    assert.deepEqual([card.creditRow.paid, card.creditRow.total], expected.split(' / ').map(side => Number(side.slice(1))), 'published to the cent: ' + expected);
    const v = view();
    v.stackSummary.creditBreakdown = { rows: [{ debtId: card.id, amount: left, trust }] };
    const row = render(v, { lines: [card] }).rows.cardA;
    const printed = printedOf(row);
    assert.ok(printed.endsWith(' ' + pairInDollars(expected)), printed); // whole dollars in the top card (Dale, 2026-12-29)
    assert.ok(!DESCRIPTOR.test(printed) && !CHECK.test(row), 'no descriptor or check on ' + printed);
  }
  checks++;
  console.log('  PASS  seven published minimumPaid / minimum pairs print as "paid / total" and nothing else');
}

console.log('4. Mutants are caught');
{
  const src = read('public/stack-waterfall.js');
  // A restored "Minimum" label, a restored "Left" label and a restored caption each print a descriptor the checks above reject.
  const left = src.replace('${ROW_SIDE(line.creditRow.total, line.creditRow.paid)}</span>',
    '${ROW_SIDE(line.creditRow.total, line.creditRow.paid)}</span><small>Left</small>');
  assert.notEqual(left, src, 'the Left mutant applies');
  ok(DESCRIPTOR.test(printedOf(render(view(), { source: left }).rows.cardA)), 'a restored "Left" label is caught');
  const minimum = src.replace('${ROW_SIDE(line.creditRow.total, line.creditRow.paid)}</span>',
    '${ROW_SIDE(line.creditRow.total, line.creditRow.paid)}</span><small>Minimum</small>');
  assert.notEqual(minimum, src, 'the Minimum mutant applies');
  ok(DESCRIPTOR.test(printedOf(render(view(), { source: minimum }).rows.cardA)), 'a restored "Minimum" label is caught');
  const checkBack = src.replace('${ROW_SIDE(line.creditRow.total, line.creditRow.paid)}</span></span></li>', '${ROW_SIDE(line.creditRow.total, line.creditRow.paid)}</span><span class="wf-check" role="img" aria-label="Minimum paid">\\u2713</span></span></li>');
  assert.notEqual(checkBack, src, 'the check mutant applies');
  ok(CHECK.test(render(view(), { source: checkBack }).rows.cardA), 'a restored check mark is caught');
}

console.log(`\nAll ${checks} credit minimum check checks passed`);
