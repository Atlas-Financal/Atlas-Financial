'use strict';
// #2252 (reviewer finding): a retained earlier Spent (Forecast's displaySpend with retainedAsOf) is printed by the opened sheet as
// "<spent> · as of <date>". The Savings row must never show it as current: it keeps that date, is never counted toward the
// Funded badge, and a current Spent shows no date. Invented figures; the sheet and the card are the served scripts, Forecast
// is stubbed at displaySpend only so the retained reading is exact.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const ctx = { console: { log() {}, error() {}, warn() {} }, URLSearchParams, Intl, Map, WeakMap, Number, String, Object, Array, JSON, Math, Date,
  location: { search: '' }, module: { exports: {} },
  document: { addEventListener: () => {}, getElementById: () => null, documentElement: { classList: { add() {}, remove() {}, toggle() {} }, style: {} },
    body: { classList: { add() {}, remove() {}, toggle() {} }, style: {} }, querySelector: () => null, querySelectorAll: () => [] } };
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
for (const f of ['shell', 'waterfall', 'credit', 'sheet', 'cards']) vm.runInContext(read(`public/stack-${f}.js`), ctx);

const detail = { key: 'g', label: 'Invented loom', ownerPaid: false, itemFunding: { funded: { amount: 300, trust: 'calculated' }, remaining: { amount: 260.01 } } };
const world = spend => ({ data: { meta: {} }, Forecast: { budgetAsOf: () => '2026-12-01', savingsLinkTarget: { displaySpend: () => spend } } });
const retained = world({ status: 'known', amount: 39.99, retainedAsOf: '2026-11-12' });
const current = world({ status: 'known', amount: 39.99 });

// The sheet prints the date; the row line and facts carry the same words.
const line = ctx.StackSheet.savingsRowLine(retained, detail);
assert.match(line.text, /\$39\.99 spent · as of Nov 12$/, 'the row line names the retained Spent with its date: ' + line.text);
assert.doesNotMatch(ctx.StackSheet.savingsRowLine(current, detail).text, /as of/, 'a current Spent carries no date');
const facts = ctx.StackSheet.savingsRowFacts(retained, detail);
assert.equal(facts.retainedAsOf, '2026-11-12');
assert.equal(facts.spent, null, 'a retained Spent is never the current Spent (no badge, no "spent of" line)');
assert.equal(facts.retainedText, '$39.99 · as of Nov 12');
assert.equal(ctx.StackSheet.savingsRowFacts(current, detail).spent, 39.99);
assert.equal(ctx.StackSheet.savingsRowFacts(current, detail).retainedAsOf, null);

// The card: funding covers the whole cost (300 >= 260.01 + 39.99), yet the retained Spent gives no badge and the row reads with the date.
const summary = { start: 'k', stackSummary: { savings: { items: [{ id: 'g', label: 'Invented loom', saved: 300, needed: 260.01, trust: 'calculated' }],
  details: [{ key: 'g', ...detail }], totals: { saved: 300, needed: 260.01, balance: 300, trust: 'calculated', balanceHeadTrust: 'calculated' } } } };
const card = w => ctx.module.exports.buildCardsHTML({ ...w, plan: {}, recommendation: { payPeriodViews: [summary] }, selectedPeriodKey: 'k' })
  .split('data-stack-card="savings"')[1] || '';
const rowText = html => html.split('<li')[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const withheld = rowText(card(retained)), now = rowText(card(current));
assert.ok(!/Funded/.test(withheld), 'a retained Spent gives no Funded badge: ' + withheld);
assert.match(withheld, /\$39\.99 spent · as of Nov 12/, 'the card row names the retained Spent with its date: ' + withheld);
assert.match(now, /Funded .*\$39\.99 spent of \$300/, 'the same Spent as a current figure badges with no date: ' + now);
assert.ok(!/as of/.test(now));
process.stdout.write('PASS savings row keeps the date of a retained Spent (' + 9 + ' checks)\n');
