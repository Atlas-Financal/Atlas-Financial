'use strict';
/* A finished Savings goal with no published Funded prints its plan, as its opened sheet does, never "spent of" a dash.
 * `node test/test-savings-completed-prints-plan.js`
 * A dash stays only when neither Funded nor the plan is known. Invented figures; the real card and sheet scripts, Forecast stubbed
 * at displaySpend only (as in test-savings-completed-row.js).
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const none = { add() {}, remove() {}, toggle() {} };
const ctx = { console: { log() {}, error() {}, warn() {} }, URLSearchParams, Intl, Map, WeakMap, Number, String, Object, Array, JSON, Math, Date, location: { search: '' }, module: { exports: {} },
  document: { addEventListener() {}, getElementById: () => null, documentElement: { classList: none, style: {} }, body: { classList: none, style: {} },
    querySelector: () => null, querySelectorAll: () => [] } };
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
for (const f of ['shell', 'waterfall', 'credit', 'sheet', 'cards']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/stack-' + f + '.js'), 'utf8'), ctx);
}

function row(spend, completed, ownerPaid) {
  const detail = { key: 'g', label: 'Invented kite', ownerPaid, ...(ownerPaid ? {} : { tallyOnly: true,
    itemFunding: { funded: { amount: null }, remaining: { amount: null } } }), completed: { trust: 'calculated', ...completed },
  commitmentCost: { taggedSpend: spend } };
  const view = { start: 'k', stackSummary: { savings: { items: ownerPaid ? [] : [{ id: 'g', label: 'Invented kite', saved: null, needed: null, trust: 'unavailable' }],
    details: [detail], totals: { saved: 0, needed: 0, balance: 300, trust: 'calculated', balanceHeadTrust: 'calculated' } } } };
  const html = ctx.module.exports.buildCardsHTML({ data: { meta: {} }, plan: {}, selectedPeriodKey: 'k', recommendation: { payPeriodViews: [view] },
    Forecast: { budgetAsOf: () => '2026-12-01', savingsLinkTarget: { displaySpend: () => spend } } });
  const li = html.split('<li').find(part => part.includes('data-stack-sheet="savings:g"')).split('</li>')[0];
  assert.match(li, /Completed/, 'the Completed badge stays');
  return (li.match(/<small class="sc-fd-under">([^<]*)<\/small>/) || [])[1] ?? null;
}
const known = amount => ({ status: 'known', amount });
let failed = 0;
for (const ownerPaid of [false, true]) for (const [name, spend, completed, line] of [
  ['plan known, Funded not', known(100), { plannedCost: 251.85, funded: null }, '$100 spent of $251.85'],
  ['plan known, Funded absent', known(300), { plannedCost: 251.85 }, '$300 spent of $251.85'],
  ['both known: Funded, as before', known(100), { plannedCost: 251.85, funded: 180.5 }, '$100 spent of $180.50'],
  ['Funded is a real zero', known(100), { plannedCost: 251.85, funded: 0 }, '$100 spent of $0'],
  ['neither known', known(100), { plannedCost: null, funded: null }, '$100 spent of \u2014'],
  ['earlier Spent, plan only', { ...known(39.99), retainedAsOf: '2026-11-12' }, { plannedCost: 251.85, funded: null }, '$39.99 spent \u00b7 as of Nov 12 \u00b7 Goal $251.85'],
  ['Spent withheld, plan only: badge alone', { status: 'withheld' }, { plannedCost: 251.85, funded: null }, null],
]) {
  const got = row(spend, completed, ownerPaid);
  if (got !== line) { failed++; console.log('  FAIL  ' + (ownerPaid ? 'owner-closed, ' : 'finished, ') + name + ': ' + got + ', expected ' + line); }
}
if (failed) process.exit(1);
console.log('PASS a finished goal prints its plan where Funded is not published');
