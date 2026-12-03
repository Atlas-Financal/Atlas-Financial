'use strict';
/* The Credit header line in the income waterfall reads "paid back / total". Its right side is the published total of the
 * card rows listed under it (stackSummary.credit.totals.target), whether or not the Surplus deduction is published.
 * A shown row whose target is a dash holds that total: both a numeric new-charges-unavailable placeholder and an
 * explicitly unavailable target, and the Bills-minimum fallback rows the page actually prints. A withheld total stays a
 * dash. The Surplus deduction is not printed here. All cards and amounts are invented; the expected strings are literal.
 * `node test/test-credit-header-total-matches-rows.js`
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = rel => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };
const text = html => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

const c = { console, URLSearchParams, Intl, Map, WeakMap, Number, String, Object, Array, JSON, Math, Date,
  document: { addEventListener: () => {}, getElementById: () => null } };
c.window = c;
vm.createContext(c);
vm.runInContext(read('public/stack-shell.js'), c);
let creditRender = null;
const registerBlock = c.StackBlocks.register.bind(c.StackBlocks);
c.StackBlocks.register = (name, fn) => { if (name === 'credit') creditRender = fn; registerBlock(name, fn); };
vm.runInContext(read('public/stack-waterfall.js'), c);
vm.runInContext(read('public/stack-credit.js'), c);

const fig = (amount, reasons = []) => ({ amount, trust: 'calculated', reasons });
const line = (id, target, paid = 0) => ({ id, target: { ...fig(target.amount, target.reasons), newCharges: null, minimum: target.amount, overLimitBy: 0 },
  paidBack: fig(paid), minimum: fig(target.minimum == null ? target.amount : target.minimum), targetCovered: { value: false, trust: 'calculated', reasons: [] } });
function view({ surplus, target, lines, minimums = [], rows = [] }) {
  return { start: '2031-03-01', end: '2031-03-14', role: 'active',
    stackSummary: { income: {}, bills: { other: 0, mortgage: 0, cardMinimums: minimums, trust: 'calculated' }, surplus,
      credit: { lines, totals: { paidBack: fig(20), ...(target ? { target } : {}) } },
      creditBreakdown: { basis: 'targets', rows, stillToPayBack: fig(0), total: 0, trust: 'estimated' } } };
}
const render = v => {
  const html = c.StackWaterfall.html({ data: { debts: [] }, recommendation: { payPeriodViews: [v] }, selectedPeriodKey: v.start }, { creditOpen: true });
  return { head: text((/<li class="wf-line wf-credit[\s\S]*?<\/button>/.exec(html) || [''])[0]),
    rows: [...html.matchAll(/data-debt-id="([^"]+)">([\s\S]*?)<\/li>/g)].map(m => m[1] + ' ' + text(m[2].split('</b></span>')[1] || '')) };
};
const withheld = { amount: null, terms: null, trust: 'unavailable', projected: false, reason: 'invented' };
const lines = [line('visa', { amount: 100 }), line('mc', { amount: 25.5 }), line('heloc', { amount: 80 })];

console.log('1. A withheld deduction: the header total is the rows\' total, not a dash');
{
  const r = render(view({ surplus: withheld, target: fig(205.5), lines }));
  ok(r.head === '− Credit $20 / $206', 'the header reads $20 / $206 (hand sum 100 + 25.50 + 80 = 205.50)', r.head);
  ok(r.rows.join('|') === 'visa $0 / $100|mc $0 / $26|heloc $0 / $80', 'the rows each show a total', r.rows.join('|'));
}
console.log('2. A published deduction does not replace the rows total');
{
  const r = render(view({ surplus: { amount: 900, terms: { income: 1000, bills: 0, household: 0, mortgage: 0, credit: 9 }, trust: 'calculated', projected: false },
    target: fig(205.5), lines }));
  ok(r.head === '− Credit $20 / $206', 'the header is the rows total, not the published $9 deduction', r.head);
  ok(r.rows.join('|') === 'visa $0 / $100|mc $0 / $26|heloc $0 / $80', 'the rows still show their own totals', r.rows.join('|'));
}
console.log('3. No known total stays a dash');
{
  ok(render(view({ surplus: withheld, target: { amount: null, trust: 'unavailable', reasons: [] }, lines })).head === '− Credit $20 / —',
    'a withheld total is a dash');
  ok(render(view({ surplus: withheld, target: null, lines })).head === '− Credit $20 / —', 'no published total is a dash');
  const unknownZero = line('mc', { amount: 0, reasons: ['new-charges-unavailable'], minimum: 0 });
  ok(render(view({ surplus: withheld, target: fig(0), lines: [line('visa', { amount: 0 }), unknownZero] })).head === '− Credit $20 / —',
    'a zero total beside a card whose target is an unknown zero is a dash, never $0');
}
console.log('4. A positive total is withheld when a shown row is a new-charges-unavailable dash');
{
  const known = line('visa', { amount: 100 });
  const placeholder = line('mc', { amount: 0, reasons: ['new-charges-unavailable'], minimum: 15 });
  const r = render(view({ surplus: withheld, target: fig(100), lines: [known, placeholder] }));
  ok(r.rows.join('|') === 'visa $0 / $100|mc $0 / —', 'the placeholder row the page shows is a dash, not $0', r.rows.join('|'));
  ok(r.head === '− Credit $20 / —', 'the header does not print the partial $100 total over that dash', r.head);
  const unavailable = line('store', { amount: null, reasons: ['new-charges-unavailable'], minimum: 12 });
  const explicit = render(view({ surplus: withheld, target: fig(40), lines: [line('visa', { amount: 40 }), unavailable] }));
  ok(explicit.rows.join('|') === 'visa $0 / $40|store $0 / —', 'an explicitly unavailable target shows a dash', explicit.rows.join('|'));
  ok(explicit.head === '− Credit $20 / —', 'an explicitly unavailable row holds the positive total', explicit.head);
  const bound = line('mbna', { amount: 200, reasons: ['new-charges-unavailable'] });
  const shown = render(view({
    surplus: { amount: 800, terms: { income: 1000, bills: 0, household: 0, mortgage: 0, credit: 165 }, trust: 'calculated', projected: false },
    target: fig(200), lines: [bound] }));
  ok(shown.rows.join('|') === 'mbna $0 / $200' && shown.head === '− Credit $20 / $200',
    'a lower bound the row prints stays the header total, not the $165 deduction', shown.head + ' | ' + shown.rows.join('|'));
}
console.log('5. The Bills-minimum fallback uses the dash rows the page shows');
{
  const minimums = [{ debtId: 'mbna', amount: 25 }, { debtId: 'triangle', amount: 10.25 }];
  const published = { amount: 900, terms: { income: 1000, bills: 0, household: 0, mortgage: 0, credit: 35.25 }, trust: 'calculated', projected: false };
  const withDeduction = render(view({ surplus: published, target: fig(35.25), lines: [], minimums }));
  ok(withDeduction.rows.join('|') === 'mbna — / —|triangle — / —', 'the fallback rows are dashes, not the minimums', withDeduction.rows.join('|'));
  ok(withDeduction.head === '− Credit $20 / —', 'the header does not print the $35.25 deduction over those dashes', withDeduction.head);
  const withoutDeduction = render(view({ surplus: withheld, target: fig(35.25), lines: [], minimums }));
  ok(withoutDeduction.rows.join('|') === 'mbna — / —|triangle — / —', 'the same fallback rows show when the deduction is withheld', withoutDeduction.rows.join('|'));
  ok(withoutDeduction.head === '− Credit $20 / —', 'the header does not print the $35.25 rows total over those dashes', withoutDeduction.head);
}
function both(v) {
  const ctx = { data: { debts: [] }, recommendation: { payPeriodViews: [v] }, selectedPeriodKey: v.start };
  const card = { innerHTML: '', addEventListener() {}, querySelector() { return null; } };
  creditRender(card, ctx);
  const wf = c.StackWaterfall.html(ctx, { creditOpen: true });
  const cardHead = text((/data-stack-credit-total[^>]*>([\s\S]*?)<\/span><\/span>/.exec(card.innerHTML) || ['', ''])[1]);
  const line = text((/<li class="wf-line wf-credit[\s\S]*?<\/button>/.exec(wf) || [''])[0]);
  const drop = [...wf.matchAll(/data-debt-id="([^"]+)"/g)].map(m => m[1]);
  const stack = [...card.innerHTML.matchAll(/data-stack-sheet="card:([^"]+)"/g)].map(m => m[1]);
  return { cardHead, line, drop, stack };
}
console.log('6. Both headlines withhold a partial total when a visible unknown row is shown');
{
  const known = line('visa', { amount: 100 });
  const unknown = line('mc', { amount: 0, reasons: ['new-charges-unavailable'], minimum: 15 });
  const r = both(view({ surplus: withheld, target: fig(100), lines: [known, unknown],
    rows: [{ debtId: 'visa' }, { debtId: 'mc' }] }));
  ok(r.stack.join('|') === 'visa|mc' && r.drop.join('|') === 'visa|mc',
    'the stack and the dropdown list the same two cards', r.stack.join('|') + ' / ' + r.drop.join('|'));
  ok(r.cardHead === '$20 / —' && r.line === '− Credit $20 / —',
    'neither headline prints the partial $100 total', r.cardHead + ' | ' + r.line);
  ok(!/\$100/.test(r.cardHead + r.line), 'no headline shows the partial total');
}
console.log('7. A Bills-minimum card with no credit line is not an extra dropdown row');
{
  const r = both(view({ surplus: withheld, target: fig(100), lines: [line('visa', { amount: 100 })],
    minimums: [{ debtId: 'triangle', amount: 10 }],
    rows: [{ debtId: 'visa' }, { debtId: 'triangle' }] }));
  ok(r.stack.join('|') === 'visa' && r.drop.join('|') === 'visa',
    'the dropdown matches the stack and omits the minimum-only card', r.stack.join('|') + ' / ' + r.drop.join('|'));
  ok(r.cardHead === '$20 / $100' && r.line === '− Credit $20 / $100',
    'the known card\'s total still prints on both headlines', r.cardHead + ' | ' + r.line);
}
console.log('8. A completed period prints its rows total, not the historical cash deduction');
{
  const completed = view({
    surplus: { amount: null, terms: null, deductions: { credit: 25 }, trust: 'unavailable', projected: false },
    target: fig(40), lines: [line('visa', { amount: 40 }, 20)] });
  const r = both(completed);
  ok(completed.stackSummary.surplus.deductions.credit === 25, 'Forecast still publishes the 25 cash deduction');
  ok(r.cardHead === '$20 / $40' && r.line === '− Credit $20 / $40',
    'both headlines print the $40 rows total, not the $25 deduction', r.cardHead + ' | ' + r.line);
}
console.log(`\nPASS Credit header total matches the rows (${checks})`);
