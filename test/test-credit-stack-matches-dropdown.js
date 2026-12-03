'use strict';
/* Credit and the income waterfall consume one Forecast publication. OD-052
 * supplies Paid back and the target. The waterfall keeps its cash deduction
 * on the right and its dropdown names the known minimum and remainder.
 * Paid back includes displayed payments on cards with no current target.
 * All fixtures and expectations use invented figures.
 */
const { CORE_ENGINE_PATHS } = require('./lib/engine-scripts');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
// Invented data only: the household history file that the live overlay's operating answer would load is replaced with an
// empty one before any module reads it.
const periodsPath = path.resolve(__dirname, '../public/periods.json');
const readFileOriginal = fs.readFileSync;
fs.readFileSync = (file, ...args) => (file === periodsPath ? JSON.stringify({ monthly: [] }) : readFileOriginal(file, ...args));
const Live = require('../scripts/live-plan');
const agg = require('./fixtures/card-coverage-aggregate-world');
const week = require('./fixtures/stack-card-week');

let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };
const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const text = html => html.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const dollars = s => (s == null || s === '' ? null : Number(String(s).replace(/[^\d.-]/g, '')));

// The engine, loaded from given sources (the mutants swap one file).
function engine(sources) {
  const c = { console };
  c.window = c;
  vm.createContext(c);
  for (const file of ['public/display-name.js', ...CORE_ENGINE_PATHS]) vm.runInContext(sources(file), c);
  return c.Forecast;
}
// The real Stack shell, Credit card and waterfall, reading the selected view Forecast published.
function page(sources, rec, world, start) {
  const c = { console, URLSearchParams, Intl, Map, WeakMap, Number, String, Object, Array, JSON, Math, Date,
    document: { addEventListener: () => {}, getElementById: () => null } };
  c.window = c;
  vm.createContext(c);
  vm.runInContext(read('public/stack-shell.js'), c);
  const blocks = {};
  const register = c.StackBlocks.register.bind(c.StackBlocks);
  c.StackBlocks.register = (name, fn) => { blocks[name] = fn; register(name, fn); };
  vm.runInContext(sources('public/stack-credit.js'), c);
  vm.runInContext(sources('public/stack-waterfall.js'), c);
  const ctx = { data: { debts: world.debts, meta: { asOf: world.asOf } }, plan: world.plan, recommendation: rec, selectedPeriodKey: start };
  const el = () => ({ innerHTML: '', addEventListener: () => {}, querySelector: () => null });
  const card = el(); blocks.credit(card, ctx);
  const wf = c.StackWaterfall.html(ctx, { creditOpen: true });
  const out = read2(card.innerHTML, wf);
  // The cards whose target Forecast cannot establish and publishes as 0 (#1979), read from the PUBLISHED lines (the bound
  // reason with a zero amount), never from what the page rendered.
  const view = ((rec && rec.payPeriodViews) || []).find(v => v.start === start);
  const lines = (view && view.stackSummary && view.stackSummary.credit && view.stackSummary.credit.lines) || [];
  out.unknownZero = new Set(lines.filter(l => l && l.target && l.target.amount === 0
    && Array.isArray(l.target.reasons) && l.target.reasons.includes('new-charges-unavailable')).map(l => l.id));
  return out;
}
// What a reader sees: the head, each tile row (by debt id), each dropdown row (by debt id) and the Credit line.
function read2(card, wf) {
  const headHtml = (/data-stack-credit-total[^>]*>([\s\S]*?)<\/span><\/span><span class="stack-credit-go"/.exec(card) || [])[1] || '';
  const [headPaid, headTarget] = text(headHtml).split(' / ');
  const tiles = new Map();
  for (const m of card.matchAll(/data-stack-sheet="card:([^"]+)">([\s\S]*?)<\/li>/g)) {
    const fig = text((/<span class="stack-credit-fig stack-n">([\s\S]*?)<\/span><svg/.exec(m[2]) || [])[1] || '');
    const [paid, target] = fig.split(' / ');
    tiles.set(m[1], { paid: paid === '—' ? null : dollars(paid), target: target == null ? 0 : target === '—' ? null : dollars(target) });
  }
  const drop = new Map(), dropIds = [];
  for (const m of wf.matchAll(/<li class="wf-card" data-row="card" data-debt-id="([^"]+)">([\s\S]*?)<\/li>/g)) {
    // A dropdown row is the card's name and "paid / total" only (owner, Dale, 2026-12-02): read the figure text after the name.
    const [paid, target] = text(m[2].split('</b></span>')[1] || '').split(' / ');
    drop.set(m[1], { paid: paid === '—' ? null : dollars(paid), target: target == null ? undefined : target === '—' ? null : dollars(target) });
    dropIds.push(m[1]);
  }
  const line = (/<li class="wf-line wf-credit[\s\S]*?<\/button>/.exec(wf) || [''])[0];
  const linePaid = (/data-source="stackSummary\.credit\.totals\.paidBack\.amount">([^<]*)</.exec(line) || [])[1];
  const lineCredit = (/data-source="stackSummary\.surplus\.(?:terms|deductions)\.credit">([^<]*)</.exec(line) || [])[1];
  return { card, wf, head: text(headHtml), headPaid: headPaid === '—' ? null : dollars(headPaid), headTarget: dollars(headTarget),
    headGreen: /data-stack-credit-total><span class="stack-credit-x is-good"/.test(card), tiles, drop, dropIds,
    descriptors: /Paid back|Target|Left|Minimum|Owed|✓/.test(text(wf)), line: text(line), linePaid: dollars(linePaid), lineCredit: dollars(lineCredit) };
}
// Section 4's agreement, read from the rendered page only (whole dollars, as printed).
function agree(p, label, expectedDropdownIds) {
  // Expected membership is stated by each invented fixture, not inferred from
  // the tiles under test. Keep duplicates so an extra repeated row also fails.
  ok(Array.isArray(expectedDropdownIds), `${label}: the fixture states the expected dropdown membership`);
  const actualIds = [...(p.dropIds || p.drop.keys())].sort();
  ok(JSON.stringify(actualIds) === JSON.stringify([...expectedDropdownIds].sort()),
    `${label}: dropdown card membership matches the fixture`, JSON.stringify(actualIds));
  // A published bound of zero (new-charges-unavailable, amount 0, #1979) is a dash tile and keeps its dropdown row, a dash too
  // (never $0, never dropped). Every other dash tile stays open: it must have its dropdown row and stays in the head-target sum.
  const unknownZero = id => p.unknownZero && p.unknownZero.has(id);
  const open = [...p.tiles].filter(([id, t]) => t.target > 0 || (t.target === null && !unknownZero(id)));
  for (const [id, t] of open) {
    const d = p.drop.get(id);
    ok(!!d && d.paid === t.paid && d.target === t.target,
      `${label}: ${id}'s dropdown row is its tile's paid back / target`, JSON.stringify([t, d]));
  }
  for (const [id, t] of p.tiles) if (unknownZero(id)) ok(t.target === null, `${label}: ${id}'s target is the dash, not $0`);
  for (const [id] of p.tiles) if (unknownZero(id)) ok(p.drop.has(id) && p.drop.get(id).target === null, `${label}: ${id}'s dropdown row is a dash target, like its tile`);
  for (const [id, t] of p.tiles) if (t.target === 0 && !unknownZero(id)) ok(!p.drop.has(id), `${label}: ${id} has nothing to pay back, so no dropdown row`);
  ok(p.linePaid === p.headPaid, `${label}: the waterfall and Credit heading show the same repayment total`, p.line);
  ok(p.headPaid === [...p.tiles.values()].reduce((s, tile) => s + (tile.paid ?? 0), 0),
    `${label}: the head's paid side is the sum of displayed payments`, p.head);
  // A hand-built membership fixture has no rendered headlines. The hold check applies only to a rendered page.
  if (p.wf) {
    const held = [...p.tiles].some(([id]) => unknownZero(id) && p.drop.has(id));
    if (held) {
      ok(/\/ —$/.test(p.head) && /\/ —$/.test(p.line),
        `${label}: a visible unknown row holds both headlines, so neither prints a partial total`, p.head + ' | ' + p.line);
    } else {
      ok(p.headTarget === open.reduce((s, [, t]) => s + t.target, 0),
        `${label}: the head's target is the sum of displayed targets`, p.head);
    }
  }
}

// 1. A completed pay period (invented world: periods 09-18..10-01 and 10-02..10-15; a 25.00 minimum due 09-25; 20.00 left
// the Bills account for the card on 09-26 and landed on it the same day). Today is 10-05, so 09-18 is completed.
const pay = (amount, date) => [['bills', amount, date, 'cash'], ['card', -amount, date, 'credit']];
const rolled = agg.world(pay(20, '2026-09-26'), { asOf: '2026-10-05', minimumDate: '2026-09-25' });
const rolledObs = Live.fromObservation(rolled).data;
const rolledArgs = [rolledObs.plan, rolled.asOf, { debts: rolledObs.debts, currentPeriodActuals: rolledObs.liveOverlay.currentPeriodActuals }];
const rolledWorld = { debts: rolledObs.debts, asOf: rolled.asOf, plan: rolledObs.plan };
const real = engine(read);
const COMPLETED = '2026-09-18';
const completed = (F = real, sources = read) => page(sources, F.recommend(...rolledArgs), rolledWorld, COMPLETED);

console.log('1. A completed pay period: the dropdown prints the remainder Forecast published, the deduction stays the minimum');
{
  const rec = real.recommend(...rolledArgs);
  const v = rec.payPeriodViews.find(p => p.start === COMPLETED);
  ok(v && v.role === 'lookback' && v.stackSummary.creditBreakdown && v.stackSummary.creditBreakdown.basis === 'minimums',
    'the 09-18 period is completed and its Credit term is its minimums', JSON.stringify(v && v.stackSummary.creditBreakdown));
  const p = completed();
  ok(p.tiles.get('travelvisa').paid === 20 && p.tiles.get('travelvisa').target === 25, 'the card row reads +$20 / $25', JSON.stringify(p.tiles.get('travelvisa')));
  ok(!p.descriptors && p.drop.get('travelvisa').paid === 20 && p.drop.get('travelvisa').target === 25, 'the dropdown prints the card\'s $20 / $25, with no caption, remainder or descriptor', JSON.stringify([...p.drop]));
  ok(p.line === '− Credit $20 / —', 'a visible unknown row holds the rows total, so the line does not print the partial total or the $25 deduction', p.line);
  ok(/\$20 \/ \$25/.test(text(p.wf)) && !/Minimum|Left|≥/.test(text(p.wf)),
    'the completed dropdown shows paid over target only, no minimum and no left', text(p.wf));
  ok(p.head === '$20 / —' && !p.headGreen, 'the head withholds the partial total the same way the line does, and stays plain', p.head);
  ok(v.stackSummary.surplus.terms === null && v.stackSummary.surplus.deductions.credit === 25,
    'the unavailable surplus has no formula and preserves the independent 25.00 Credit deduction');
  agree(p, 'completed', ['travelvisa', 'cashback', 'tdcc', 'triangle', 'mbna']);
}

// 2. A current pay period (the invented card week, test/fixtures/stack-card-week, worked in test-credit-paid-back.js):
//   Travel target 236.00, paid back 100.00, 136.00 still; Cash Back target 114.20, paid back 250.00, 0 still (floored);
//   every other card target 0. Deduction (E) 6.25. A shown unknown row holds both headlines, so neither prints the 350.20 total.
const wk = week.fixture();
const wkArgs = [wk.plan, wk.asOf, { debts: wk.debts, currentPeriodActuals: wk.packet, cardPeriodBalanceEvidence: wk.balanceEvidence, cardLiveOverlay: wk.overlay }];
const wkWorld = { debts: wk.debts, asOf: wk.asOf, plan: wk.plan };
const current = (F = real, sources = read) => {
  const rec = F.recommend(...wkArgs);
  return page(sources, rec, wkWorld, rec.payPeriodViews.find(v => v.role === 'active').start);
};
console.log('2. A current pay period: shown unknown rows hold both headlines; the published deduction stays the cash figure');
{
  const rec = real.recommend(...wkArgs);
  const v = rec.payPeriodViews.find(p => p.role === 'active');
  const t = v.stackSummary.credit.totals;
  ok(Math.round(t.paidBack.amount * 100) === 35000 && Math.round(t.target.amount * 100) === 35020 && t.targetCovered.value === false,
    'Forecast publishes paid back 350.00 over targets 350.20, not covered (Travel is short)', JSON.stringify([t.paidBack, t.target, t.targetCovered]));
  ok(v.stackSummary.creditBreakdown.basis === 'targets' && Math.round(v.stackSummary.creditBreakdown.stillToPayBack.amount * 100) === 13600,
    'the published remainder is 136.00 + 0, on the targets basis', JSON.stringify(v.stackSummary.creditBreakdown.stillToPayBack));
  const p = current();
  ok(p.head === '$350 / —' && !p.headGreen, 'the head withholds the partial total and stays plain: Cash Back\'s overpayment never covers Travel', p.head);
  ok(p.tiles.get('travelvisa').paid === 100 && p.tiles.get('travelvisa').target === 236 && p.tiles.get('cashback').paid === 250 && p.tiles.get('cashback').target === 114,
    'the rows read +$100 / $236 and +$250 / $114', JSON.stringify([...p.tiles]));
  ok(!p.descriptors && p.drop.get('travelvisa').paid === 100 && p.drop.get('travelvisa').target === 236 && p.drop.get('cashback').paid === 250 && p.drop.get('cashback').target === 114,
    'the dropdown: no caption, Travel $100 / $236 and Cash Back $250 / $114', JSON.stringify([...p.drop]));
  ok(p.line === '− Credit $350 / —' && Math.round(v.stackSummary.surplus.terms.credit * 100) === 625,
    'shown unknown rows hold the rows total; the published deduction stays 6.25 and is not the headline', p.line);
  agree(p, 'current', ['travelvisa', 'cashback', 'triangle', 'mbna']);
}

// 3. A card over its limit (the invented card-coverage world, as in test-credit-paid-back.js 2a): a manual pay-down card 200.00
// over its 1,000 limit, 25.00 minimum, 60.00 paid from the Bills account. Target max(25, withheld charges, 200) = 200.00;
// the deduction nets the 35.00 paid beyond the minimum: 165.00. Its Still to pay back is 200.00.
console.log('3. A card over its limit');
{
  const w = agg.world([['bills', 60, null, 'cash', { payee: 'MBNA M/C', category_name: 'DEBT&PAYMENTS' }]], { card: 'mbna', payDownOnly: ['mbna', 'triangle'],
    edit: y => { y.payload.accounts[3].last_fetch = y.asOf + 'T17:00:00Z'; y.payload.accounts[3].plaid_last_successful_update = y.asOf + 'T17:00:00Z';
      const debt = y.data.debts.find(d => d.id === 'mbna'); debt.balance = (debt.limit || 1000) + 200; y.payload.accounts[3].balance = debt.balance; } });
  const o = Live.fromObservation(w).data, ov = o.liveOverlay;
  const rec = real.recommend(o.plan, w.asOf, { debts: o.debts, currentPeriodActuals: ov.currentPeriodActuals,
    cardPeriodBalanceEvidence: ov.cardPeriodBalanceEvidence, cardLiveOverlay: { applied: true, overlays: ov.overlays } });
  const v = rec.payPeriodViews.find(p => p.role === 'active');
  const m = v.stackSummary.credit.lines.find(l => l.id === 'mbna');
  ok(Math.round(m.target.amount * 100) === 20000 && m.target.overLimitBy === 200, 'the over-limit card\'s target is its 200.00 over the limit', JSON.stringify(m.target));
  const p = page(read, rec, { debts: o.debts, asOf: w.asOf, plan: o.plan }, v.start);
  ok(p.drop.get('mbna').target === 200 && p.drop.get('mbna').paid === p.tiles.get('mbna').paid && p.line === '− Credit $0 / —'
    && /\/ —$/.test(p.head) && Math.round(m.deduction.amount * 100) === 16500,
    'the dropdown prints the card\'s target 200, both headlines withhold the partial total, and the deduction stays 165', JSON.stringify([[...p.drop], p.line, p.head]));
  agree(p, 'over limit', ['mbna', 'travelvisa', 'cashback', 'tdcc', 'triangle']);
}

console.log('4. A card with nothing to pay back and no payment evidence does not blank the head');
{
  const rec = real.recommend(...rolledArgs);
  const heloc = rec.payPeriodViews.find(p => p.start === COMPLETED).stackSummary.credit.lines.find(l => l.id === 'heloc');
  ok(heloc && heloc.target.amount === 0 && heloc.paidBack.amount === null,
    'control: the HELOC has a $0 target and a withheld paid back in the completed period', JSON.stringify([heloc.target, heloc.paidBack]));
  ok(completed().headPaid === 20, 'the head still reads its $20 paid back');
}

console.log('5. Mutants: each must fail a check above');
{
  const csrc = read('public/stack-credit.js');
  const overMinimums = csrc.replace("const pb = t.paidBack && typeof t.paidBack === 'object' ? t.paidBack : null;", 'const pb = t.minimumsPaid;')
    .replace("const tg = t.target && typeof t.target === 'object' ? t.target : null;", 'const tg = t.minimumsDue;');
  const om = current(real, file => (file === 'public/stack-credit.js' ? overMinimums : read(file)));
  ok(overMinimums !== csrc && om.head !== '$350 / —', 'MUTANT: the head restored to paid over the minimums due is caught', om.head);
  const msrc = read('public/forecast-card-period.js');
  const everyLine = msrc.replace('const unseenPaid = coverageLines.filter(line => line.paidBack.amount === null);',
    'const unseenPaid = lines.filter(line => line.paidBack.amount === null);');
  const el = completed(engine(file => (file === 'public/forecast-card-period.js' ? everyLine : read(file))));
  ok(everyLine !== msrc && el.headPaid === null, 'MUTANT: a head summed over every card is blanked by the quiet HELOC, which section 4 rejects', el.head);
  const wsrc = read('public/stack-waterfall.js');
  const twice = wsrc.replace("const paid = readPath(view, PAID_SOURCE);", "const paid = { amount: readPath(view, LINE_SOURCES.credit) };");
  const tw = current(real, file => (file === 'public/stack-waterfall.js' ? twice : read(file)));
  ok(twice !== wsrc && tw.line === '− Credit $6 / —', 'MUTANT: a Credit line reading the deduction on the paid side is caught', tw.line);
}

{
  // MUTANT (#1979 pre-review): a dash-target card that is not a published zero bound and loses its dropdown row must fail.
  const tiles = new Map([['travelvisa', { paid: 0, target: null }]]);
  const base = { tiles, drop: new Map(), unknownZero: new Set(), linePaid: 0, headPaid: 0, headTarget: 0, line: '' };
  let caught = false;
  try { agree(base, 'mutant', ['travelvisa']); } catch (e) { caught = e instanceof assert.AssertionError; }
  ok(caught, 'MUTANT: a dash-target card with no published bound that loses its dropdown row is caught');
  // A published zero bound keeps a dash row; losing it, or printing a number there, is caught.
  const bound = { ...base, unknownZero: new Set(['travelvisa']) };
  caught = false;
  try { agree(bound, 'mutant', ['travelvisa']); } catch (e) { caught = e instanceof assert.AssertionError; }
  ok(caught, 'MUTANT: an unknown-target card dropped from the dropdown is caught');
  caught = false;
  try { agree({ ...bound, drop: new Map([['travelvisa', { paid: 0, target: 0 }]]) }, 'mutant', ['travelvisa']); } catch (e) { caught = e instanceof assert.AssertionError; }
  ok(caught, 'MUTANT: an unknown-target card printed as a $0 row is caught');
  agree({ ...bound, drop: new Map([['travelvisa', { paid: 0, target: null }]]) }, 'bound', ['travelvisa']);
}
{
  // Add a real extra parsed dropdown row to the rendered completed-period
  // control. The existing tile remains correct; only membership is wrong.
  const control = completed();
  const extra = '<li class="wf-card" data-row="card" data-debt-id="invented-extra"><span class="wf-name"><b>Invented extra</b></span><span class="wf-amt wf-card-figures"><span class="wf-card-ratio">$0 / $90</span></span></li>';
  const inserted = { ...control, ...read2(control.card, control.wf + extra) };
  assert.equal(inserted.drop.get('invented-extra').target, 90, 'the added row is actually parsed');
  let caught = false;
  const expected = ['travelvisa', 'cashback', 'tdcc', 'triangle', 'mbna'];
  try { agree(inserted, 'extra-card mutant', expected); }
  catch (e) { caught = e instanceof assert.AssertionError && /dropdown card membership/.test(e.message); }
  ok(caught, 'MUTANT: an extra dropdown-only card fails the membership check');
  // Duplicate IDs must not disappear behind the Map used for amount lookup.
  const duplicate = { ...control, ...read2(control.card, control.wf + extra + extra) };
  caught = false;
  try { agree(duplicate, 'duplicate-card mutant', [...expected, 'invented-extra']); }
  catch (e) { caught = e instanceof assert.AssertionError && /dropdown card membership/.test(e.message); }
  ok(caught, 'MUTANT: a duplicate dropdown card fails the membership check');
}
console.log('6. Review observations on 8125066b: a withheld deduction, and a reversal with nothing to pay back');
{
  // A Credit line whose Surplus (and so its deduction) is withheld prints a dash after the slash, never a dangling slash.
  const c = { console, URLSearchParams, Intl, Map, WeakMap, Number, String, Object, Array, JSON, Math, Date,
    document: { addEventListener: () => {}, getElementById: () => null } };
  c.window = c;
  vm.createContext(c);
  vm.runInContext(read('public/stack-shell.js'), c);
  vm.runInContext(read('public/stack-waterfall.js'), c);
  const view = { start: '2031-03-01', end: '2031-03-14', role: 'active',
    stackSummary: { income: {}, bills: { other: 0, mortgage: 0, cardMinimums: [], trust: 'calculated' },
      surplus: { amount: null, terms: null, trust: 'unavailable', projected: false, reason: 'invented' },
      credit: { totals: { paidBack: { amount: 20, trust: 'calculated' } } },
      creditBreakdown: { basis: 'targets', rows: [{ debtId: 'travelvisa', amount: 92, trust: 'estimated' }],
        stillToPayBack: { amount: 92, trust: 'estimated' }, total: 0, trust: 'estimated' } } };
  const html = c.StackWaterfall.html({ data: { debts: [] }, recommendation: { payPeriodViews: [view] }, selectedPeriodKey: view.start }, { creditOpen: true });
  const line = (/<li class="wf-line wf-credit[\s\S]*?<\/button>/.exec(html) || [''])[0].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  ok(line === '− Credit $20 / —', 'a withheld deduction reads $20 / —, not a dangling slash', line);
  ok(!/Left/.test(text(html)) && !/— \/ —/.test(text(html)), 'a saved breakdown row with no credit line is omitted, the same way the stack omits it, and never prints a remainder', text(html));
  // An unidentified return withholds the head's paid side even when no line has anything to pay back, as minimumsPaid does.
  const cp =(() => { const c2 = { console }; c2.window = c2; vm.createContext(c2); vm.runInContext(read('public/forecast-card-period.js'), c2); return c2.ForecastCardPeriod; })();
  const zero = { amount: 0, trust: 'calculated', reasons: [] };
  const quietLine = { id: 'travelvisa', target: zero, paidBack: zero, targetCovered: { value: false, trust: 'calculated', reasons: [] } };
  const t = cp.creditHeadTotals([quietLine], [{ date: '2031-03-05', amount: -25 }]);
  ok(t.paidBack.amount === null && t.paidBack.reasons.includes('payment-direction-unresolved') && t.target.amount === 0,
    'an unidentified return with nothing to pay back: the head\'s paid side is withheld (a dash), the target 0', JSON.stringify(t.paidBack));
}

console.log(`\nPASS Credit stack matches the Credit dropdown (${checks})`);
