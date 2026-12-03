'use strict';
/* The Credit header line in the income waterfall reads "paid back / total". When the Surplus deduction is withheld (a period
 * whose income or bills are not confirmed), its right side must be the published total of the card rows listed under it
 * (stackSummary.credit.totals.target), never a dash beside rows that each show a total. A total of zero beside a card whose own
 * target is an unknown zero stays a dash, and a withheld total stays a dash. A published deduction still prints as before
 * (it is the Surplus equation's term). All cards and amounts are invented; the expected strings are literal.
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
vm.runInContext(read('public/stack-waterfall.js'), c);

const fig = (amount, reasons = []) => ({ amount, trust: 'calculated', reasons });
const line = (id, target, paid = 0) => ({ id, target: { ...fig(target.amount, target.reasons), newCharges: null, minimum: target.amount, overLimitBy: 0 },
  paidBack: fig(paid), minimum: fig(target.amount), targetCovered: { value: false, trust: 'calculated', reasons: [] } });
function view({ surplus, target, lines }) {
  return { start: '2031-03-01', end: '2031-03-14', role: 'active',
    stackSummary: { income: {}, bills: { other: 0, mortgage: 0, cardMinimums: [], trust: 'calculated' }, surplus,
      credit: { lines, totals: { paidBack: fig(20), ...(target ? { target } : {}) } },
      creditBreakdown: { basis: 'targets', rows: [], stillToPayBack: fig(0), total: 0, trust: 'estimated' } } };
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
console.log('2. A published deduction is still the equation term');
{
  const r = render(view({ surplus: { amount: 900, terms: { income: 1000, bills: 0, household: 0, mortgage: 0, credit: 9 }, trust: 'calculated', projected: false },
    target: fig(205.5), lines }));
  ok(r.head === '− Credit $20 / $9', 'the header keeps the published deduction', r.head);
}
console.log('3. No known total stays a dash');
{
  ok(render(view({ surplus: withheld, target: { amount: null, trust: 'unavailable', reasons: [] }, lines })).head === '− Credit $20 / —',
    'a withheld total is a dash');
  ok(render(view({ surplus: withheld, target: null, lines })).head === '− Credit $20 / —', 'no published total is a dash');
  const unknownZero = line('mc', { amount: 0, reasons: ['new-charges-unavailable'] });
  ok(render(view({ surplus: withheld, target: fig(0), lines: [line('visa', { amount: 0 }), unknownZero] })).head === '− Credit $20 / —',
    'a zero total beside a card whose target is an unknown zero is a dash, never $0');
}
console.log(`\nPASS Credit header total matches the rows (${checks})`);
