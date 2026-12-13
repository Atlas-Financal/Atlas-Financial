'use strict';
/* Credit only shows open minimums on cards with no period spending.
 * Each row identifies the minimum and prints paid / due, with a dash
 * for unavailable evidence. No check, extra caption or date.
 * Driven through the rendered waterfall with the real shell, waterfall and Credit block. Invented ids, names and amounts.
 * node test/test-stack-credit-minimum-checks.js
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
// Since D3c the row prints the line's minimumPaid over its minimum: the stub derives minimumPaid the way
// Forecast publishes it — withheld when coverage is unknown, otherwise the paid amount capped at the minimum.
const line = (id, cov, minimumAmount = 10, paidAmount = 1) => ({ id, label: 'Forecast ' + id, paid: fig(paidAmount), spent: fig(0), currentPurchaseRemainder: fig(0), net: fig(0), minimum: fig(minimumAmount), toGo: fig(0),
  minimumPaid: cov.value === 'unknown' || paidAmount == null ? fig(null, 'unavailable') : fig(Math.min(paidAmount, minimumAmount)),
  paidBack: fig(paidAmount), target: fig(minimumAmount), stillToPayBack: fig(0),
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
const CHECK = /wf-check|✓|Minimum paid|Minimum covered/;
const printedOf = row => row.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

console.log('1. Open minimums only on cards without spending');
{
  assertOpenRows(render(view()));
}
function assertOpenRows({ html, rows }) {
  assert.deepEqual(Object.keys(rows), ['cardB', 'cardD', 'heloc']);
  for (const [id, pair] of [['cardB', '$1 / $30'], ['cardD', '— / $15'], ['heloc', '— / $210']]) {
    assert.equal(printedOf(rows[id]), 'Forecast ' + id + ' Minimum ' + pair);
  }
  assert.doesNotMatch(html, CHECK);
  assert.doesNotMatch(html, /wf-due|wf-caption|paid-caption/);
}

console.log('2. Covered rows stay hidden and missing readings keep their fallback');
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

// These are published amounts. The row prints the published minimumPaid over the published minimum and no descriptor or left.
{
  for (const [minimum, paid, left, coveredState, expected] of [
    [0.37, 0, 0.37, false, '$0 / $0.37'],
    [25, 24.63, 0.37, false, '$24.63 / $25'],
    [25.4, 25, 0.4, false, '$25 / $25.40'],
    [0.37, 0.37, 0, true, '$0.37 / $0.37'],
    [25, 25, 0, true, '$25 / $25'],
    [25, null, null, 'unknown', '— / $25'],
    [25, 0, 25, false, '$0 / $25'],
  ]) {
    const trust = left === null ? 'unavailable' : 'calculated';
    const card = { ...line('cardA', covered(coveredState), minimum, paid), paidBack: fig(paid, trust),
      target: fig(minimum), stillToPayBack: fig(left, trust) };
    const v = view();
    v.stackSummary.creditBreakdown = { rows: [{ debtId: card.id, amount: left, trust }] };
    const row = render(v, { lines: [card] }).rows.cardA;
    if (coveredState === true) {
      assert.equal(row, undefined, 'a paid minimum alone is quiet');
      continue;
    }
    const printed = printedOf(row);
    assert.ok(printed.endsWith(' ' + expected), printed);
    assert.equal(printed, 'Forecast cardA Minimum ' + expected);
    assert.ok(!CHECK.test(row));
  }
  checks++;
  console.log('  PASS  seven minimum cases preserve cents, unknowns and paid-row suppression');
}

console.log('4. Mutants are caught');
{
  const src = read('public/stack-waterfall.js');
  const anchor = '<span class="wf-card-ratio">';
  assert.equal(src.split(anchor).length, 3, 'fallback and normal row');
  for (const [label, injected] of [
    ['Left', 'Left '], ['duplicate minimum', 'Minimum '], ['check', '✓ '],
    ['silent paid tick', '<span class="wf-check" aria-hidden="true"></span>'],
    ['screen-reader paid claim', '<span role="img" aria-label="Minimum paid"></span>'],
  ]) {
    const mutated = src.replaceAll(anchor, anchor + injected);
    const output = render(view(), { source: mutated });
    assert.throws(() => assertOpenRows(output), assert.AssertionError, label);
  }
}

console.log(`\nAll ${checks} credit minimum check checks passed`);
