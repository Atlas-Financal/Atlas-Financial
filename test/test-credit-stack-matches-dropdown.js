'use strict';
/* Credit and the income waterfall consume one Forecast publication. OD-052
 * supplies Paid back and the target, which the Credit stack prints unchanged.
 * Since D3c (owner, Dale, 2026-12-03) the waterfall's Credit line and dropdown
 * print the planned repayments instead: each row is the line's published
 * minimumPaid (posted paying-side paid toward the minimum, capped at it) over
 * its minimum, and the tile line is those figures' published totals. A view
 * with no minimums total (a close saved before D3c) keeps its saved line.
 * #2281 (b): the Credit stack's rows and head no longer track the same figures as the dropdown by design (Dale, 2026-12-08): a
 * stack row is the card's published currentPurchaseRepayment over its published spent, the head is the published currentRepaid over
 * currentSpent, and the dropdown stays the planned repayments. This test therefore pins the stack to ITS published fields and the
 * dropdown to ITS own, and still checks that both list the same cards. The old paid-back / target readings stay asserted as the
 * published figures they are (controls); they just do not print on the stack any more.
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
  // The published planned-repayment figures the dropdown and the tile line must print (D3c), and their totals.
  out.lineFig = new Map(lines.map(l => [l.id, {
    paid: l.minimumPaid ? l.minimumPaid.amount : undefined,
    target: l.minimum ? l.minimum.amount : undefined,
    // The stack's own published fields (#2281 b) and the old published target that still decides the dropdown's membership.
    repaid: l.currentPurchaseRepayment ? l.currentPurchaseRepayment.amount : undefined,
    spent: l.spent ? l.spent.amount : undefined,
    oldTarget: l.target ? l.target.amount : undefined,
    spendCard: l.id !== 'heloc' && l.state !== 'not-a-spend-card', noFeed: l.noFeed === true }]));
  const totals = (view && view.stackSummary && view.stackSummary.credit && view.stackSummary.credit.totals) || {};
  out.totals = { capped: totals.minimumsPaidCapped?.trust === 'unavailable' ? null
    : totals.minimumsPaidCapped ? totals.minimumsPaidCapped.amount : undefined,
    due: totals.minimumsDue ? totals.minimumsDue.amount : undefined,
    currentRepaid: totals.currentRepaid ? totals.currentRepaid.amount : undefined,
    currentSpent: totals.currentSpent ? totals.currentSpent.amount : undefined };
  return out;
}
// What a reader sees: the head, each tile row (by debt id), each dropdown row (by debt id) and the Credit line.
function read2(card, wf) {
  const headHtml = (/data-stack-credit-total[^>]*>([\s\S]*?)<\/span><\/span><span class="stack-credit-go"/.exec(card) || [])[1] || '';
  const [headPaid, headTarget] = text(headHtml).split(' / ');
  const tiles = new Map();
  for (const m of card.matchAll(/data-stack-sheet="card:([^"]+)">([\s\S]*?)<\/li>/g)) {
    const fig = text((/<span class="stack-credit-fig stack-n">([\s\S]*?)<\/span><svg/.exec(m[2]) || [])[1] || '');
    // Owner, 2026-12-10: a no-feed or proved-zero-spending row has no pair; it prints "Minimum $X" or nothing, so it carries no
    // paid / spent for this comparison (its dropdown row is checked on its own below).
    const minimumOnly = fig === '' || fig === '$0 spent' || /^Minimum /.test(fig);
    const [paid, target] = minimumOnly ? [undefined, '—'] : fig.split(' / ');
    if (minimumOnly) { tiles.set(m[1], { paid: null, target: null, minimumOnly: true }); continue; }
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
  const linePaid = (/data-source="stackSummary\.credit\.totals\.minimumsPaidCapped\.amount">([^<]*)</.exec(line) || [])[1];
  const lineCredit = (/data-source="stackSummary\.credit\.totals\.minimumsDue\.amount">([^<]*)</.exec(line) || [])[1];
  return { card, wf, head: text(headHtml), headPaid: headPaid === '—' ? null : dollars(headPaid), headTarget: dollars(headTarget),
    headGreen: /data-stack-credit-total><span class="stack-credit-x is-good"/.test(card), tiles, drop, dropIds,
    descriptors: /Paid back|Target|Left|Minimum|Owed|✓/.test(text(wf)), line: text(line), linePaid: dollars(linePaid), lineCredit: dollars(lineCredit) };
}
// Section 4's agreement, read from the rendered page only (whole dollars, as printed).
function agree(p, label, expectedDropdownIds, targetCentsHiddenByTileRounding = 0) {
  // Expected membership is stated by each invented fixture, not inferred from
  // the tiles under test. Keep duplicates so an extra repeated row also fails.
  ok(Array.isArray(expectedDropdownIds), `${label}: the fixture states the expected dropdown membership`);
  const actualIds = [...(p.dropIds || p.drop.keys())].sort();
  ok(JSON.stringify(actualIds) === JSON.stringify([...expectedDropdownIds].sort()),
    `${label}: dropdown card membership matches the fixture`, JSON.stringify(actualIds));
  // A published bound of zero (new-charges-unavailable, amount 0, #1979) is a dash tile and keeps its dropdown row, a dash too
  // (never $0, never dropped). Every other dash tile stays open: it must have its dropdown row and stays in the head-target sum.
  const unknownZero = id => p.unknownZero && p.unknownZero.has(id);
  // Dropdown membership follows the card's published target (the old figure, still published), not the tile: since #2281 (b) a tile
  // prints spent. With no published line (the synthetic mutants below) the tile stands in, as it did.
  const targetOf = (id, t) => { const f = p.lineFig && p.lineFig.get(id); return f && f.oldTarget !== undefined ? f.oldTarget : t.target; };
  const open = [...p.tiles].filter(([id, t]) => targetOf(id, t) > 0 || (targetOf(id, t) === null && !unknownZero(id)));
  for (const [id] of open) ok(p.drop.has(id), `${label}: ${id} has its dropdown row`);
  // Since D3c a dropdown row prints the line's published planned repayment figures, not the tile's paid back / target:
  // minimumPaid over minimum, both dashes when the card has no minimum due.
  const plannedOf = fig => (fig && fig.target != null ? Math.round(fig.target) : null);
  for (const [id, d] of p.drop) {
    const fig = p.lineFig && p.lineFig.get(id);
    if (!fig) continue;
    const planned = plannedOf(fig);
    ok(d.paid === (planned === null || fig.paid == null ? null : Math.round(fig.paid)) && d.target === planned,
      `${label}: ${id}'s dropdown row is its published minimumPaid / minimum`, JSON.stringify([fig, d]));
  }
  for (const [id, t] of p.tiles) if (unknownZero(id)) ok(t.target === null, `${label}: ${id}'s target is the dash, not $0`);
  for (const [id] of p.tiles) if (unknownZero(id)) {
    const fig = p.lineFig && p.lineFig.get(id);
    if (!fig || fig.target == null || fig.target === 0) ok(p.drop.has(id) && p.drop.get(id).target === null, `${label}: ${id}'s dropdown row is a dash target, like its tile`);
  }
  for (const [id, t] of p.tiles) if (targetOf(id, t) === 0 && !unknownZero(id)) ok(!p.drop.has(id), `${label}: ${id} has nothing to pay back, so no dropdown row`);
  // The stack's own reading (#2281 b), whole dollars as printed: each spend-card tile is its published currentPurchaseRepayment over its published
  // spent (a dash for a withheld figure; no slash at all when nothing was spent), and the head is the two published current-spending totals.
  const whole = amount => (amount == null ? null : Math.round(amount));
  for (const [id, t] of p.tiles) {
    const fig = p.lineFig && p.lineFig.get(id);
    if (!fig || !fig.spendCard) continue;
    // A no-feed card, or a card whose published spending is proved zero, prints its minimum instead of the pair (owner, 2026-12-10).
    if (t.minimumOnly) { ok(fig.noFeed || fig.spent === 0, `${label}: ${id}'s row is minimum-only only for a no-feed card or proved-zero spending`, JSON.stringify([fig, t])); continue; }
    ok(!fig.noFeed && fig.spent !== 0, `${label}: ${id} (no-feed or zero spending) does not print a pair`, JSON.stringify([fig, t]));
    ok(t.paid === whole(fig.repaid) && t.target === (fig.spent === 0 ? 0 : whole(fig.spent)),
      `${label}: ${id}'s row is its published repaid over its published spent`, JSON.stringify([fig, t]));
  }
  if (p.totals && p.totals.currentRepaid !== undefined) {
    // A partial result prints Forecast's display-only subtotal pair with its note while both canonical head figures stay withheld.
    ok(/^Partial.* spent/.test(p.head) ? p.totals.currentRepaid == null && p.totals.currentSpent == null
      : /Subtotal for: /.test(p.head) ? p.totals.currentRepaid == null && p.totals.currentSpent == null && p.head.startsWith('$')
      : p.headPaid === whole(p.totals.currentRepaid) && (p.totals.currentSpent == null ? p.headTarget === null
      : Math.round(p.headTarget * 100) === Math.round(p.totals.currentSpent * 100)),
    `${label}: the head is the published current repaid over current spent (a dash when withheld)`, p.head);
  }
  if (p.totals) {
    ok(p.linePaid === (p.totals.capped == null ? null : Math.round(p.totals.capped)), `${label}: the waterfall Credit line's paid figure is the published capped total`, p.line);
    ok(p.lineCredit === (p.totals.due == null ? null : Math.round(p.totals.due)), `${label}: the waterfall Credit line's second figure is the published minimums due`, p.line);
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
  // #2281 (b): a completed period carries no proved repayment of current spending, and Forecast publishes no spent for it here, so the stack
// row reads a dash over a dash (it read +$20 / $25 before: paid back over the 25 target). The dropdown keeps its own $20 / $25 below.
ok(p.tiles.get('travelvisa').paid === null && p.tiles.get('travelvisa').target === null, 'the card row reads — / —', JSON.stringify(p.tiles.get('travelvisa')));
  ok(!p.descriptors && p.drop.get('travelvisa').paid === 20 && p.drop.get('travelvisa').target === 25, 'the dropdown prints the card\'s $20 / $25, with no caption, remainder or descriptor', JSON.stringify([...p.drop]));
  ok(p.line === '− Credit $20 / $25' && p.lineCredit === 25, 'the Credit line reads $20 / $25: paid toward the planned repayments over the minimums due (the deduction stays in the Surplus)', p.line);
  ok(/\$20 \/ \$25/.test(text(p.wf)) && !/Minimum|Left|≥/.test(text(p.wf)),
    'the completed dropdown shows paid over planned only, no descriptor and no left', text(p.wf));
  ok(p.head === '—' && !p.headGreen, 'the stack head reads a dash, plain (a completed period has no proved current-spending repayment; it read $20 / $25 before #2281 b)', p.head);
  ok(v.stackSummary.credit.totals.paidBack.amount === 20 && v.stackSummary.credit.totals.target.amount === 25,
    'control: Forecast still publishes paid back 20 over target 25 for the completed period (the old head figures); the stack just does not print them', JSON.stringify([v.stackSummary.credit.totals.paidBack, v.stackSummary.credit.totals.target]));
  ok(v.stackSummary.surplus.terms === null && v.stackSummary.surplus.deductions.credit === 25,
    'the unavailable surplus has no formula and preserves the independent 25.00 Credit deduction');
  agree(p, 'completed', ['travelvisa', 'cashback', 'tdcc', 'triangle', 'mbna']);
}

// 2. A current pay period (the invented card week, test/fixtures/stack-card-week, worked in test-credit-paid-back.js):
//   Travel target 236.00, paid back 100.00, 136.00 still; Cash Back target 114.20, paid back 250.00, 0 still (floored);
//   every other card target 0. Deduction (E) 6.25. Head Σ paid 350.00 over Σ target 350.20, printed $350 / $350.20.
const wk = week.fixture();
const wkArgs = [wk.plan, wk.asOf, { debts: wk.debts, currentPeriodActuals: wk.packet, cardPeriodBalanceEvidence: wk.balanceEvidence, cardLiveOverlay: wk.overlay }];
const wkWorld = { debts: wk.debts, asOf: wk.asOf, plan: wk.plan };
const current = (F = real, sources = read) => {
  const rec = F.recommend(...wkArgs);
  return page(sources, rec, wkWorld, rec.payPeriodViews.find(v => v.role === 'active').start);
};
console.log('2. A current pay period: the rows and head read repaid over spent (withheld here); the Credit line is the planned-repayment sum');
{
  const rec = real.recommend(...wkArgs);
  const v = rec.payPeriodViews.find(p => p.role === 'active');
  const t = v.stackSummary.credit.totals;
  ok(Math.round(t.paidBack.amount * 100) === 35000 && Math.round(t.target.amount * 100) === 35020 && t.targetCovered.value === false,
    'Forecast publishes paid back 350.00 over targets 350.20, not covered (Travel is short)', JSON.stringify([t.paidBack, t.target, t.targetCovered]));
  ok(v.stackSummary.creditBreakdown.basis === 'targets' && Math.round(v.stackSummary.creditBreakdown.stillToPayBack.amount * 100) === 13600,
    'the published remainder is 136.00 + 0, on the targets basis', JSON.stringify(v.stackSummary.creditBreakdown.stillToPayBack));
  const p = current();
  // #2281 (b): the week fixture carries no purchase allocation, so no card has a proved repayment and Forecast withholds both head totals whole.
// The head reads a dash (it read $350 / $350.20, plain). The rows read a dash over each card's published spent (they read +$100 / $236 and +$250 / $114).
// Nothing is green: Cash Back's 250 paid back (over a 114 target) was green before; it is not a proved repayment of what it spent.
ok(/^Partial/.test(p.head) && p.head.includes('Travel') && p.head.includes('Cash Back') && !p.headGreen
  && v.stackSummary.credit.totals.currentRepaid.amount === null && v.stackSummary.credit.totals.currentSpent.amount === null,
  'the partial head names the spending cards and withholds the incomplete total', p.head);
  ok(p.tiles.get('travelvisa').paid === null && p.tiles.get('travelvisa').target === 236 && p.tiles.get('cashback').paid === null && p.tiles.get('cashback').target === 114
    && !/is-good/.test(p.card),
  'the rows read — / $236 and — / $114, none green', JSON.stringify([...p.tiles]));
  // D3c: Travel's planned repayment is its 60.00 minimum, fully paid toward it (100.00 paid back, capped at 60);
  // Cash Back has no minimum due this period, so its dropdown row is two dashes though the stack still shows it.
  ok(!p.descriptors && p.drop.get('travelvisa').paid === 60 && p.drop.get('travelvisa').target === 60
    && p.drop.get('cashback').paid === null && p.drop.get('cashback').target === null,
    'the dropdown: no caption, Travel $60 / $60 (paid toward the minimum, capped) and Cash Back — / —', JSON.stringify([...p.drop]));
  ok(p.line === '− Credit $60 / $60' && p.lineCredit === 60, 'the Credit line reads $60 / $60: the capped paid total over the minimums due (the 6.25 deduction stays in the Surplus)', p.line);
  agree(p, 'current', ['travelvisa', 'cashback', 'triangle', 'mbna'], 20);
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
  // D3c: the dropdown prints the card's planned repayment (its 25.00 minimum, nothing posted toward it) and the
  // Credit line is the planned-repayment sum $0 / $25; the 165.00 deduction stays in the Surplus, and the stack
  // head's target is still the card's 200.00 target.
  ok(p.drop.get('mbna').target === 25 && p.drop.get('mbna').paid === 0 && p.line === '− Credit $0 / $25' && /^Partial.* spent/.test(p.head),
    'the dropdown prints the card\'s planned $0 / $25 and the Credit line $0 / $25; the stack head is the partial subtotal, never the 200 target (the 200 target above is published but no longer printed there, #2281 b)', JSON.stringify([[...p.drop], p.line, p.head]));
  agree(p, 'over limit', ['mbna', 'travelvisa', 'cashback', 'tdcc', 'triangle']);
}

console.log('4. A card with nothing to pay back and no payment evidence does not blank the head');
{
  const rec = real.recommend(...rolledArgs);
  const heloc = rec.payPeriodViews.find(p => p.start === COMPLETED).stackSummary.credit.lines.find(l => l.id === 'heloc');
  ok(heloc && heloc.target.amount === 0 && heloc.paidBack.amount === null,
    'control: the HELOC has a $0 target and a withheld paid back in the completed period', JSON.stringify([heloc.target, heloc.paidBack]));
  // #2281 (b): the published head totals still carry the $20 paid back (the HELOC's quiet withheld paid back does not blank them), as a control;
  // the stack head itself prints the current-spending totals, a dash here.
  ok(rec.payPeriodViews.find(p => p.start === COMPLETED).stackSummary.credit.totals.paidBack.amount === 20, 'the published paid-back total still reads $20');
  ok(completed().headPaid === null && completed().head === '—', 'the stack head prints a dash for the completed period');
}

console.log('5. Mutants: each must fail a check above');
{
  const csrc = read('public/stack-credit.js');
  const overMinimums = csrc.replace("const pb = t.currentRepaid && typeof t.currentRepaid === 'object' ? t.currentRepaid : null;", 'const pb = t.minimumsPaid;')
    .replace("const tg = t.currentSpent && typeof t.currentSpent === 'object' ? t.currentSpent : null;", 'const tg = t.minimumsDue;');
  const om = current(real, file => (file === 'public/stack-credit.js' ? overMinimums : read(file)));
  ok(overMinimums !== csrc && om.head !== current().head, 'MUTANT: the head restored to paid over the minimums due is caught', om.head);
  // The head restored to the old paid back over target (#2281 b's predecessor) prints $350 / $350.20 where Forecast withholds the new totals.
  const oldHead = csrc.replace("const pb = t.currentRepaid && typeof t.currentRepaid === 'object' ? t.currentRepaid : null;", 'const pb = t.paidBack;')
    .replace("const tg = t.currentSpent && typeof t.currentSpent === 'object' ? t.currentSpent : null;", 'const tg = t.target;');
  const oh = current(real, file => (file === 'public/stack-credit.js' ? oldHead : read(file)));
  ok(oldHead !== csrc && /^\$350 \/ \$350.20/.test(oh.head) && /^Partial/.test(current().head) && current().head !== oh.head, 'MUTANT: the head restored to the old paid back over target is caught (it prints $350 / $350.20)', oh.head);
  const msrc = read('public/forecast-card-period.js');
  const everyLine = msrc.replace('const unseenPaid = coverageLines.filter(line => line.paidBack.amount === null);',
    'const unseenPaid = lines.filter(line => line.paidBack.amount === null);');
  const mutantRec = engine(file => (file === 'public/forecast-card-period.js' ? everyLine : read(file))).recommend(...rolledArgs);
  const mutantPaid = mutantRec.payPeriodViews.find(p => p.start === COMPLETED).stackSummary.credit.totals.paidBack.amount;
  ok(everyLine !== msrc && mutantPaid === null, 'MUTANT: a published paid-back total summed over every card is blanked by the quiet HELOC, which section 4 rejects (it reads $20)', String(mutantPaid));
  const wsrc = read('public/stack-waterfall.js');
  const twice = wsrc.replace('const capped = readPath(view, PAID_SOURCE);', 'const capped = { amount: readPath(view, LINE_SOURCES.credit) };')
    .replace('const due = readPath(view, DUE_SOURCE);', 'const due = { amount: readPath(view, LINE_SOURCES.credit) };');
  const tw = current(real, file => (file === 'public/stack-waterfall.js' ? twice : read(file)));
  ok(twice !== wsrc && tw.line === '− Credit $6.25 / $6.25', 'MUTANT: a Credit line reading the deduction twice is caught', tw.line);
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
  ok(!/Left/.test(text(html)) && /— \/ —/.test(text(html)), 'a saved breakdown row without a card line prints two dashes for paid / total, never a remainder', text(html));
  // An unidentified return withholds the head's paid side even when no line has anything to pay back, as minimumsPaid does.
  const cp =(() => { const c2 = { console }; c2.window = c2; vm.createContext(c2); vm.runInContext(read('public/forecast-card-period.js'), c2); return c2.ForecastCardPeriod; })();
  const zero = { amount: 0, trust: 'calculated', reasons: [] };
  const quietLine = { id: 'travelvisa', target: zero, paidBack: zero, targetCovered: { value: false, trust: 'calculated', reasons: [] } };
  const t = cp.creditHeadTotals([quietLine], [{ date: '2031-03-05', amount: -25 }]);
  ok(t.paidBack.amount === null && t.paidBack.reasons.includes('payment-direction-unresolved') && t.target.amount === 0,
    'an unidentified return with nothing to pay back: the head\'s paid side is withheld (a dash), the target 0', JSON.stringify(t.paidBack));
}

console.log(`\nPASS Credit stack matches the Credit dropdown (${checks})`);
