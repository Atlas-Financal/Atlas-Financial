'use strict';
// Completed Savings row (owner, Dot #2307 7572227547): a goal Forecast publishes as completed this pay period shows the dark
// Completed badge with "$X spent of $Y" (Y = the published Goal) beneath. Missing Spent: badge alone, no zero. Y falls back to the
// planned goal when what funded it is not published, and is a dash only when neither is known (TL ruling, 2026-12-22). Retained Spent keeps its date.
// Invented figures; the served card script, Forecast stubbed at displaySpend only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
function load(mutate) {
  const ctx = { console: { log() {}, error() {}, warn() {} }, URLSearchParams, Intl, Map, WeakMap, Number, String, Object, Array, JSON, Math, Date,
    location: { search: '' }, module: { exports: {} },
    document: { addEventListener: () => {}, getElementById: () => null, documentElement: { classList: { add() {}, remove() {}, toggle() {} }, style: {} },
      body: { classList: { add() {}, remove() {}, toggle() {} }, style: {} }, querySelector: () => null, querySelectorAll: () => [] } };
  ctx.window = ctx; ctx.globalThis = ctx; vm.createContext(ctx);
  for (const f of ['shell', 'waterfall', 'credit', 'sheet', 'cards']) { let src = read(`public/stack-${f}.js`); if (mutate && f === 'cards') src = mutate(src); vm.runInContext(src, ctx); }
  return ctx;
}
const world = spend => ({ data: { meta: {} }, Forecast: { budgetAsOf: () => '2026-12-01', savingsLinkTarget: { displaySpend: () => spend } } });
const known = amount => world({ status: 'known', amount });
function row(ctx, w, over = {}) {
  const detail = { key: 'g', label: 'Invented kite', ownerPaid: false, tallyOnly: true,
    itemFunding: { funded: { amount: null }, remaining: { amount: null } }, completed: { plannedCost: 251.85, trust: 'calculated' }, ...over };
  const view = { start: 'k', stackSummary: { savings: { items: [{ id: 'g', label: 'Invented kite', saved: null, needed: null, trust: 'unavailable' }],
    details: [detail], totals: { saved: 0, needed: 0, balance: 300, trust: 'calculated', balanceHeadTrust: 'calculated' } } } };
  const html = ctx.module.exports.buildCardsHTML({ ...w, plan: {}, recommendation: { payPeriodViews: [view] }, selectedPeriodKey: 'k' }).split('data-stack-card="savings"')[1] || '';
  const li = goalLi(html, 'g');
  return { html: li, text: li.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').replace(/^<li[^>]*> ?/, '').trim() };
}
// The goal's own row: Completed rows sit inside the collapsed COMPLETED group (#2451), so the first <li> may be the group itself.
function goalLi(html, key) {
  const parts = html.split('<li').slice(1).map(part => '<li' + part);
  return parts.find(part => part.includes('data-stack-sheet="savings:' + key + '"')) || parts[0] || '<li';
}
const ctx = load();
const txt = r => r.text.replace(/^.*?> /, '');
// under budget, exact, and OVER the goal amount (no clamping)
for (const [spent, line] of [[100, '$100 spent of $251.85'], [251.85, '$251.85 spent of $251.85'], [300, '$300 spent of $251.85']]) {
  const r = row(ctx, known(spent));
  assert.ok(/sc-badge/.test(r.html) && /Completed/.test(r.html) && !/Funded/.test(r.html), 'badge reads Completed: ' + r.text);
  assert.ok(r.text.endsWith('✓ Completed ' + line), r.text);
}
// no published Spent: badge alone, no zero, no amount line
const none = row(ctx, world({ status: 'withheld' }));
assert.ok(/sc-badge/.test(none.html) && !/sc-fd-under|spent|\$/.test(none.html.replace(/data-[^ >]*/g, '')), 'badge alone: ' + none.text);
// retained Spent: never the current "spent of" line
const ret = row(ctx, world({ status: 'known', amount: 39.99, retainedAsOf: '2026-11-12' }));
assert.ok(/Completed/.test(ret.html) && !/spent of/.test(ret.text) && /as of/.test(ret.text), 'retained keeps its date: ' + ret.text);
// owner-closed goal (ownerPaid + completed): Completed badge replaces Paid; withheld Spent = badge alone; missing goal = badge alone
function paidRow(w, completed) {
  const detail = { key: 'p', label: 'Invented closed goal', ownerPaid: true, completed, commitmentCost: { paid: { status: 'known', amount: 120 }, taggedSpend: { status: 'known', amount: 100 } } };
  const view = { start: 'k', stackSummary: { savings: { items: [], details: [detail], totals: { saved: 0, needed: 0, balance: 300, trust: 'calculated', balanceHeadTrust: 'calculated' } } } };
  const html = ctx.module.exports.buildCardsHTML({ ...w, plan: {}, recommendation: { payPeriodViews: [view] }, selectedPeriodKey: 'k' }).split('data-stack-card="savings"')[1] || '';
  return { html, text: html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ') };
}
assert.ok(/Completed/.test(paidRow(known(100), { plannedCost: 120, trust: 'calculated' }).text) && !/Paid/.test(paidRow(known(100), { plannedCost: 120, trust: 'calculated' }).text), 'Completed replaces Paid');
assert.ok(/\$100 spent of \$120/.test(paidRow(known(100), { plannedCost: 120, trust: 'calculated' }).text));
const pw = paidRow(world({ status: 'withheld' }), { plannedCost: 120, trust: 'calculated' });
const pli = goalLi(pw.html, 'p');
assert.ok(/Completed/.test(pli) && !/sc-fd-under|spent|\$/.test(pli.replace(/<[^>]+>/g, ' ')), 'withheld Spent: badge alone: ' + pli);
const neither = paidRow(known(100), { plannedCost: null, trust: 'calculated' }).text;
assert.ok(/Completed \$100 spent of —/.test(neither), 'neither the funding nor the goal is known: a dash, never a number: ' + neither);
// What funded it, when known, wins over the plan; a kept Spent keeps its date, and the plan beside it is called Goal, never Funded.
assert.ok(/\$100 spent of \$90(?!\d)/.test(paidRow(known(100), { plannedCost: 120, funded: 90, trust: 'calculated' }).text), 'known funding is printed');
const kept = world({ status: 'known', amount: 39.99, retainedAsOf: '2026-11-12' });
assert.ok(/as of [^·]* · Goal \$120/.test(paidRow(kept, { plannedCost: 120, trust: 'calculated' }).text), paidRow(kept, { plannedCost: 120, trust: 'calculated' }).text);
assert.ok(/as of [^·]* · Funded \$90/.test(paidRow(kept, { plannedCost: 120, funded: 90, trust: 'calculated' }).text));
assert.ok(/Paid \$120/.test(paidRow(known(100), undefined).text) && !/Completed/.test(paidRow(known(100), undefined).text), 'no completed fact: the Paid row stays');
// no completed fact: no Completed badge. A completed fact without a goal amount keeps the badge, with a dash for the unknown amount.
assert.ok(!/Completed/.test(row(ctx, known(100), { completed: undefined }).html), 'no fact, no badge');
assert.ok(row(ctx, known(100), { completed: { plannedCost: null, trust: 'calculated' } }).text.endsWith('✓ Completed $100 spent of —'), 'no amount known: a dash');
// a name is escaped
const esc = ctx.module.exports.buildCardsHTML({ ...known(100), plan: {}, selectedPeriodKey: 'k', recommendation: { payPeriodViews: [{ start: 'k', stackSummary: { savings: {
  items: [{ id: 'g', label: '<b>Club</b>', saved: null, needed: null, trust: 'unavailable' }], details: [{ key: 'g', label: '<b>Club</b>', ownerPaid: false, tallyOnly: true,
  itemFunding: { funded: { amount: null }, remaining: { amount: null } }, completed: { plannedCost: 251.85, trust: 'calculated' } }],
  totals: { saved: 0, needed: 0, balance: 300, trust: 'calculated', balanceHeadTrust: 'calculated' } } } }] } });
assert.ok(esc.includes('&lt;b&gt;Club') && !esc.includes('<b>Club</b>'));
// mutants
const expect = m => { assert.ok(/Completed/.test(row(m, known(300)).html) && row(m, known(300)).text.endsWith('$300 spent of $251.85')); assert.ok(!/Completed/.test(row(m, known(100), { completed: undefined }).html)); };
for (const [name, fn] of [['badge word Funded', s => s.replace("(word || 'Funded')", "'Funded'")], ['badge always off', s => s.replace('if (detail && detail.completed) {', 'if (false) {')],
  ['clamp spent to goal', s => s.replace("(facts?.spentText ?? DASH) + ' spent of '", "'$251.85 spent of '")], ['badge without fact', s => s.replace('if (detail && detail.completed) {', 'detail.completed = detail.completed || { plannedCost: 251.85 }; if (detail) {')],
  ['planned goal not used', s => s.replace('var goalOnly = ', 'var goalOnly = false && ')], ['dash instead of the amount', s => s.replace('isNum(shown) ?', 'false ?')]]) {
  let ok = false; try { expect(load(src => { const t = fn(src); assert.notEqual(t, src); return t; })); } catch { ok = true; }
  assert.ok(ok, 'mutant survived: ' + name);
}
process.stdout.write('PASS savings completed row\n');
