'use strict';
// #2252 (reviewer finding): a retained earlier Spent (Forecast's displaySpend with retainedAsOf) is printed by the opened sheet as
// "<spent> · as of <date>". The Savings row must never show it as current: it keeps that date and never reads as "spent of"; the
// Funded badge is Forecast's published fundingBasis flag. A current Spent shows no date. Invented figures; the sheets and cards are the served scripts, Forecast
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

const detail = { key: 'g', label: 'Invented loom', ownerPaid: false, itemFunding: { funded: { amount: 300, trust: 'calculated' }, remaining: { amount: 260.01 } },
  fundingBasis: { plannedCost: 300, funded: true } };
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
// Forecast's published fundingBasis (funded: true) is the badge, spent or not; a retained Spent is never shown as current.
assert.match(withheld, /Funded/, 'the published funded flag badges the item even when the Spent is a retained one: ' + withheld);
assert.match(withheld, /\$300 funded \u00b7 \$39\.99 spent \u00b7 as of Nov 12/, 'the card row names the retained Spent with its date: ' + withheld);
assert.doesNotMatch(withheld, /spent of/, 'a retained Spent never reads as the current "spent of" line: ' + withheld);
assert.match(now, /Funded .*\$39\.99 spent of \$300/, 'the same Spent as a current figure reads "spent of" the Goal with no date: ' + now);
assert.ok(!/as of/.test(now));
// No published basis is unknown, never unfunded: no badge, and no invented "of" figure.
const noBasis = { ...summary, stackSummary: { savings: { ...summary.stackSummary.savings, details: [{ key: 'g', ...detail, fundingBasis: undefined }] } } };
const unknown = rowText(ctx.module.exports.buildCardsHTML({ ...current, plan: {}, recommendation: { payPeriodViews: [noBasis] }, selectedPeriodKey: 'k' })
  .split('data-stack-card="savings"')[1] || '');
assert.ok(!/Funded/.test(unknown) && /\$300 of \u2014/.test(unknown) && !/ of \$/.test(unknown), 'an item with no published basis keeps funded of goal with the goal dashed, no badge, no invented figure: ' + unknown);
// A published unfunded flag reads "$funded of $planned" with no badge.
const unfundedView = { ...summary, stackSummary: { savings: { ...summary.stackSummary.savings,
  details: [{ key: 'g', ...detail, fundingBasis: { plannedCost: 351.5, funded: false } }] } } };
const unfunded = rowText(ctx.module.exports.buildCardsHTML({ ...current, plan: {}, recommendation: { payPeriodViews: [unfundedView] }, selectedPeriodKey: 'k' })
  .split('data-stack-card="savings"')[1] || '');
assert.ok(!/Funded/.test(unfunded) && /\$300 of \$351\.50/.test(unfunded), 'a published unfunded flag reads funded of the planned cost: ' + unfunded);
// An already-published Funded amount is independent of missing Spent, Remaining and funding basis.
const noSpend = world({ status: 'withheld' });
for (const [amount, printed] of [[123.45, '$123.45'], [0, '$0'], [null, '—']]) {
  const published = { ...detail, fundingBasis: undefined, commitmentCost: {}, memberDetails: [],
    itemFunding: { funded: { amount }, remaining: { amount: null } } };
  const selected = { ...summary, stackSummary: { savings: {
    ...summary.stackSummary.savings, details: [published]
  } } };
  const renderCtx = { ...noSpend, plan: {}, recommendation: { payPeriodViews: [selected] }, selectedPeriodKey: 'k' };
  const sheet = ctx.StackSheet.html(renderCtx, 'savings:g');
  assert.ok(sheet.includes('<dt>Funded</dt><dd class="stack-n">' + printed + '</dd>'));
  assert.match(sheet, /<dt>Spent<\/dt><dd class="stack-n"><span[^>]+>—<\/span>/);
  assert.match(sheet, /<dt>Remaining<\/dt><dd class="stack-n">—<\/dd>/);
  const html = ctx.module.exports.buildCardsHTML(renderCtx).split('data-stack-card="savings"')[1];
  const row = html.split('<li')[1];
  assert.ok(!/sc-badge| spent/.test(row) && !/ of \$/.test(row), 'the fallback adds no badge, Spent or invented goal');
  assert.ok(amount == null ? row.includes('<span class="sc-a">—</span>')
    : row.includes('<span class="sc-a">' + printed + '<i> of —</i></span>'), 'the row preserves the sheet Funded field, goal dashed: ' + printed);
}
process.stdout.write('PASS savings row keeps the date of a retained Spent\n');
