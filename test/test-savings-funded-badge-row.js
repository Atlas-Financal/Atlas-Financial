'use strict';
// Savings row restore (Dot, #2307 7565006251): a goal funded to what it still needs shows the dark Funded badge with Spent of the GOAL
// beneath it; a goal not fully funded reads "$funded of $goal"; the badge is Forecast's published flag read as published, never sticky.
// Invented figures. The cards and sheet are the served scripts; Forecast is stubbed at displaySpend only so each Spent is exact.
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
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const f of ['shell', 'waterfall', 'credit', 'sheet', 'cards']) {
    let src = read(`public/stack-${f}.js`);
    if (mutate && f === 'cards') src = mutate(src);
    vm.runInContext(src, ctx);
  }
  return ctx;
}
const world = spend => ({ data: { meta: {} }, Forecast: { budgetAsOf: () => '2026-12-01', savingsLinkTarget: { displaySpend: () => spend } } });
const known = amount => world({ status: 'known', amount });
// One goal of $251.85 with $39.99 spent: its claim is $211.86.
function row(ctx, w, over = {}, extra = {}) {
  const detail = { key: 'g', label: 'Invented loom', ownerPaid: false,
    itemFunding: { funded: { amount: 211.86, trust: 'calculated' }, remaining: { amount: 0 } },
    fundingBasis: { plannedCost: 251.85, funded: true }, ...over };
  const view = { start: 'k', stackSummary: { savings: { items: [{ id: 'g', label: 'Invented loom', saved: 211.86, needed: 211.86, trust: 'calculated' }],
    details: [detail], totals: { saved: 211.86, needed: 211.86, balance: 300, trust: 'calculated', balanceHeadTrust: 'calculated' }, ...extra } } };
  const html = ctx.module.exports.buildCardsHTML({ ...w, plan: {}, recommendation: { payPeriodViews: [view] }, selectedPeriodKey: 'k' })
    .split('data-stack-card="savings"')[1] || '';
  const li = '<li' + (html.split('<li')[1] || '');
  return { html: li, text: li.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').replace(/\s*<?\/?li>?$/, '').trim() };
}
const ctx = load();

// 1. Funded to its claim on the published flag: the badge, Spent of the Goal (never of Funded).
const funded = row(ctx, known(39.99));
assert.match(funded.text, /Invented loom ✓ Funded \$39\.99 spent of \$251\.85/, 'badge row: ' + funded.text);
assert.ok(/sc-badge/.test(funded.html) && !/width:/.test(funded.html), 'the dark badge, no bar');
assert.ok(!/\$211\.86/.test(funded.text), 'never "spent of Funded" and no funded figure beside the badge: ' + funded.text);
// no extra words, labels or descriptors beyond the badge and its one line (#2005)
assert.equal(funded.text, 'Invented loom ✓ Funded $39.99 spent of $251.85');

// 2. Never sticky: the next reading carries the published flag false (balance dropped), and the row is "$funded of $goal" with no badge.
const dropped = row(ctx, known(39.99), { itemFunding: { funded: { amount: 200, trust: 'calculated' }, remaining: { amount: 11.86 } },
  fundingBasis: { plannedCost: 251.85, funded: false } });
assert.equal(dropped.text, 'Invented loom $200 of $251.85');
assert.ok(!/sc-badge/.test(dropped.html), 'a lower balance on the next reading removes the badge');
// and a flag that is present only as a stale funded figure (funded: false, the share still equal to the old claim) is not badged: the flag decides.
const stale = row(ctx, known(39.99), { fundingBasis: { plannedCost: 251.85, funded: false } });
assert.ok(!/sc-badge/.test(stale.html) && stale.text === 'Invented loom $211.86 of $251.85', 'the renderer never recomputes coverage: ' + stale.text);

// 3. No published Spent: no invented $0 under the badge.
const noTally = row(ctx, world({ status: 'withheld' }));
assert.equal(noTally.text, 'Invented loom ✓ Funded', 'no Spent reading omits the amount line entirely: ' + noTally.text);
assert.ok(!/spent|funded|\$/.test(noTally.text.replace('Funded', '')) && !/sc-fd-under/.test(noTally.html), 'no word, figure or zero under the badge');
// A published zero is a figure.
assert.equal(row(ctx, known(0)).text, 'Invented loom ✓ Funded $0 spent of $251.85');

// 4. No published flag is unknown, never unfunded: no badge.
const noFlag = row(ctx, known(39.99), { fundingBasis: undefined });
assert.ok(!/sc-badge/.test(noFlag.html), 'no published basis, no badge: ' + noFlag.text);
// A Goal that is not published cannot sit beside "spent of": no badge row.
const noGoal = row(ctx, known(39.99), { fundingBasis: { plannedCost: undefined, funded: true } });
assert.ok(!/sc-badge/.test(noGoal.html) && !/spent of/.test(noGoal.text), 'no published goal, no "spent of" line: ' + noGoal.text);

// 5. A paid (owner-closed) row keeps its Paid line, and the badge is never drawn on it.
const paid = ctx.module.exports.buildCardsHTML({ ...known(0), plan: {}, selectedPeriodKey: 'k', recommendation: { payPeriodViews: [{ start: 'k',
  stackSummary: { savings: { items: [], details: [{ key: 'p', label: 'Invented trip', ownerPaid: true,
    commitmentCost: { paid: { status: 'known', amount: 120 } }, fundingBasis: { plannedCost: 120, funded: true } }],
  totals: { saved: 0, needed: 0, balance: 0, trust: 'calculated', balanceHeadTrust: 'calculated' } } } }] } });
assert.ok(/Paid \$120/.test(paid.replace(/<[^>]+>/g, ' ')) && !/sc-badge/.test(paid), 'an owner-closed row keeps its Paid line and no badge');

// 6. A goal name is escaped on the badge row.
const hostile = row(ctx, known(39.99), { label: 'x' }, {});
const escaped = ctx.module.exports.buildCardsHTML({ ...known(39.99), plan: {}, selectedPeriodKey: 'k', recommendation: { payPeriodViews: [{ start: 'k',
  stackSummary: { savings: { items: [{ id: 'g', label: '<b>Club</b>', saved: 211.86, needed: 211.86, trust: 'calculated' }],
    details: [{ key: 'g', label: '<b>Club</b>', ownerPaid: false, itemFunding: { funded: { amount: 211.86, trust: 'calculated' }, remaining: { amount: 0 } },
      fundingBasis: { plannedCost: 251.85, funded: true } }],
    totals: { saved: 211.86, needed: 211.86, balance: 300, trust: 'calculated', balanceHeadTrust: 'calculated' } } } }] } });
assert.ok(/sc-badge/.test(escaped) && escaped.includes('&lt;b&gt;Club') && !escaped.includes('<b>Club</b>'), 'the badge row escapes the goal name');

// Mutants: each must fail the checks above.
function killed(name, mutate) {
  // The mutation must really change the served source: a replace that finds no anchor would leave an unmutated copy to be judged.
  mutate(read('public/stack-cards.js')) !== read('public/stack-cards.js') || assert.fail('mutant anchor not found: ' + name);
  const m = load(mutate);
  let alive = true;
  try {
    assert.equal(row(m, known(39.99)).text, 'Invented loom ✓ Funded $39.99 spent of $251.85');
    assert.equal(row(m, known(39.99), { itemFunding: { funded: { amount: 200, trust: 'calculated' }, remaining: { amount: 11.86 } },
      fundingBasis: { plannedCost: 251.85, funded: false } }).text, 'Invented loom $200 of $251.85');
    assert.equal(row(m, world({ status: 'withheld' })).text, 'Invented loom ✓ Funded');
    assert.ok(!/sc-badge/.test(row(m, known(39.99), { fundingBasis: undefined }).html));
  } catch { alive = false; }
  assert.ok(!alive, 'mutant survived: ' + name);
}
// Re-anchored to the moved source (public/stack-cards.js): the badge condition is now the published flag alone, with the dated-row guard in front.
const BADGE = '(!dated || detail?.fundedEitherOrder === true) && facts && facts.basisFunded === true && goal != null';
killed('badge forced on', s => s.replace(BADGE, 'goal != null'));
killed('badge never drawn', s => s.replace(BADGE, 'false'));
killed('spent of funded, not of goal', s => s.replace("' spent of ' + goal\n", "' spent of ' + funded\n"));
killed('invented zero when no tally', s => s.replace("facts.retainedLine ? funded + ' funded \\u00b7 ' + facts.retainedLine : null;", "facts.retainedLine ? funded + ' funded \\u00b7 ' + facts.retainedLine : '$0 spent of ' + goal;"));
killed('new word when no tally', s => s.replace("facts.retainedLine ? funded + ' funded \\u00b7 ' + facts.retainedLine : null;", "facts.retainedLine ? funded + ' funded \\u00b7 ' + facts.retainedLine : funded + ' funded';"));
// The badge row escapes the goal name: unescaping it must be caught by the hostile-label check above.
{
  const m = load(src => { const t = src.replace("esc(label) +\n        '</b>' + (due || '') + '</span>' + right", "String(label) +\n        '</b>' + (due || '') + '</span>' + right"); assert.notEqual(t, src); return t; });
  const html = m.module.exports.buildCardsHTML({ ...known(39.99), plan: {}, selectedPeriodKey: 'k', recommendation: { payPeriodViews: [{ start: 'k',
    stackSummary: { savings: { items: [{ id: 'g', label: '<b>Club</b>', saved: 211.86, needed: 211.86, trust: 'calculated' }],
      details: [{ key: 'g', label: '<b>Club</b>', ownerPaid: false, itemFunding: { funded: { amount: 211.86, trust: 'calculated' }, remaining: { amount: 0 } },
        fundingBasis: { plannedCost: 251.85, funded: true } }],
      totals: { saved: 211.86, needed: 211.86, balance: 300, trust: 'calculated', balanceHeadTrust: 'calculated' } } } }] } });
  assert.ok(html.includes('<b>Club</b>'), 'the unescaped-label mutant is caught');
}
process.stdout.write('PASS savings funded badge row\n');
