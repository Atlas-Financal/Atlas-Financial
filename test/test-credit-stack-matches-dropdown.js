'use strict';
/* Credit and the income waterfall consume one Forecast publication, and every surface prints the one row model
 * (forecast-card-period.js creditRowOf): a card reads "paid / total", total = the larger of its spending and its minimum,
 * $0 where nothing is known. The Credit stack, its head, the waterfall's Credit line and the dropdown therefore agree card
 * by card, and both totals are the sum of the rows, for the current period and for a finished one (ruling of 2026-12-21).
 * Each world states every card's pair by hand, and the paid side is also tied to the paid back figure Forecast publishes.
 * All fixtures and expectations use invented figures.
 */
const { CORE_ENGINE_PATHS } = require('./lib/engine-scripts');
const { whole } = require('./lib/whole-dollars');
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
const { inventedZeroCards } = require('./lib/invented-card-evidence');
const agg = require('./fixtures/card-coverage-aggregate-world');
const week = require('./fixtures/stack-card-week');
const { taken } = require('./lib/credit-line');

let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };
const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const text = html => html.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const dollars = s => (s == null || s === '' ? null : Number(String(s).replace(/[^\d.-]/g, '')));

const cardPeriodOf = new Map(); // engine -> its card-period module, a page global on the served site
// The engine, loaded from given sources (the mutants swap one file).
function engine(sources) {
  const c = { console };
  c.window = c;
  vm.createContext(c);
  for (const file of ['public/display-name.js', ...CORE_ENGINE_PATHS]) vm.runInContext(sources(file), c);
  cardPeriodOf.set(c.Forecast, c.ForecastCardPeriod);
  return c.Forecast;
}
// The real Stack shell, Credit card and waterfall, reading the selected view Forecast published.
function page(sources, rec, world, start, F = real) {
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
  c.ForecastCardPeriod = cardPeriodOf.get(F); // as on the served page: Forecast completes a finished period's pair when it is drawn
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
  out.taken = taken(view); // what Surplus takes off for Credit, the one amount of the Credit line
  // The published planned-repayment figures the dropdown and the Credit card's heading must print (D3c), and their totals.
  out.lineFig = new Map(lines.map(l => [l.id, {
    paid: l.minimumPaid ? l.minimumPaid.amount : undefined,
    paidBack: l.paidBack ? l.paidBack.amount : undefined,
    byAmount: !!(l.paidBack && l.paidBack.reasons && l.paidBack.reasons.includes('card-payment-by-amount')),
    target: l.minimum ? l.minimum.amount : undefined,
    // The stack's own published fields (#2281 b) and the old published target that still decides the dropdown's membership.
    repaid: l.currentPurchaseRepayment ? l.currentPurchaseRepayment.amount : undefined,
    spent: l.spent ? l.spent.amount : undefined,
    oldTarget: l.target ? l.target.amount : undefined,
    spendCard: l.id !== 'heloc' && l.state !== 'not-a-spend-card', noFeed: l.noFeed === true }]));
  const totals = (view && view.stackSummary && view.stackSummary.credit && view.stackSummary.credit.totals) || {};
  out.totals = { capped: totals.minimumsPaidCapped ? totals.minimumsPaidCapped.amount : undefined,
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
    const minimumOnly = fig === '' || /^Minimum /.test(fig);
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
  const [, lineAmount] = /^\u2212 Credit (\$[\d,.]+|\u2014)$/.exec(text(line)) || []; // one amount or a dash; anything else is undefined
  return { card, wf, head: text(headHtml), headPaid: headPaid === '—' ? null : dollars(headPaid), headTarget: dollars(headTarget),
    headGreen: /data-stack-credit-total><span class="stack-credit-x is-good"/.test(card), tiles, drop, dropIds,
    descriptors: /Paid back|Target|Left|Minimum|Owed|✓/.test(text(wf)), line: text(line), lineCredit: lineAmount === '\u2014' ? null : lineAmount && dollars(lineAmount) };
}
// The agreement, read from the rendered page only, in cents.
const cents = amount => (amount == null || Number.isNaN(amount) ? NaN : Math.round(amount * 100));
// hand: every card's pair [paid, total], worked by hand for the world; the cards of the table are the expected membership.
function agree(p, label, hand, expectedDropdownIds = Object.keys(hand), unnamed = 0) {
  // Expected membership is stated by each invented fixture, not inferred from
  // the tiles under test. Keep duplicates so an extra repeated row also fails.
  ok(Array.isArray(expectedDropdownIds), `${label}: the fixture states the expected dropdown membership`);
  const actualIds = [...(p.dropIds || p.drop.keys())].sort();
  ok(JSON.stringify(actualIds) === JSON.stringify([...expectedDropdownIds].sort()),
    `${label}: dropdown card membership matches the fixture`, JSON.stringify(actualIds));
  ok(JSON.stringify([...p.tiles.keys()].sort()) === JSON.stringify(actualIds), `${label}: the stack lists the same cards`, JSON.stringify([...p.tiles.keys()]));
  for (const [id, t] of p.tiles) {
    const d = p.drop.get(id);
    ok(!t.minimumOnly && Number.isFinite(cents(t.paid)) && Number.isFinite(cents(t.target)), `${label}: ${id}'s row is a pair of amounts, $0 when nothing is known`, JSON.stringify(t));
    // The dropdown, the head and the Credit line print whole dollars (Dale, 2026-12-29); the card's own row keeps the cents.
    const same = (tile, row) => cents(whole(tile)) === cents(row);
    ok(d && same(t.paid, d.paid) && same(t.target, d.target), `${label}: ${id} reads the same in the stack and the dropdown`, JSON.stringify([t, d]));
    const [paid, total] = hand[id] || [];
    ok(cents(t.paid) === cents(paid) && cents(t.target) === cents(total), `${label}: ${id} reads its hand figures`, JSON.stringify([t, hand[id]]));
    // The published facts behind it. Paid is what Forecast publishes as paid back, $0 where it publishes none (amendment 3.6); a payment given
    // to the card by its amount counts up to the card's total. The total is never below the card's minimum, nor below its spending (3.8).
    const fig = p.lineFig && p.lineFig.get(id);
    if (fig) ok(cents(t.paid) === (fig.byAmount ? Math.min(cents(fig.paidBack), cents(t.target)) : cents(fig.paidBack || 0)),
      `${label}: ${id}'s paid side is the published paid back`, JSON.stringify([fig, d]));
    if (fig) ok(cents(t.target) === Math.max(cents(fig.target || 0), cents(fig.spent || 0)), `${label}: ${id}'s total is the larger of its spending and its minimum`, JSON.stringify([fig, t]));
  }
  // `unnamed`: what no card is known for stands once in the paid side of the head, on no row (Amendment 3.1-3).
  for (const [side, at, head] of [['paid', 0, p.headPaid], ['target', 1, p.headTarget]]) {
    const sum = Object.values(hand).reduce((total, pair) => total + cents(pair[at]), 0);
    ok(sum === [...p.tiles.values()].reduce((total, t) => total + cents(t[side]), 0) && cents(head) === cents(whole((sum + (side === 'paid' ? cents(unnamed) : 0)) / 100)), `${label}: the rows' ${side} figures add up to the head`, JSON.stringify([sum, head]));
  }
  // The Credit line is not that pair but the one amount Surplus takes off (2026-12-29).
  ok(p.lineCredit === (typeof p.taken === 'number' ? whole(p.taken) : p.taken), `${label}: the Credit line prints what Surplus takes off for Credit`, JSON.stringify([p.line, p.taken]));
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
// Every card and the HELOC keep a row on both surfaces; a side with nothing known is $0 (amendment 3.6).
const QUIET = { travelvisa: [0, 0], cashback: [0, 0], tdcc: [0, 0], triangle: [0, 0], mbna: [0, 0], heloc: [0, 0] };
const COMPLETED_HAND = { ...QUIET, travelvisa: [20, 25] };               // 20.00 sent, minimum 25.00, no spending read
const CURRENT_HAND = { ...QUIET, travelvisa: [100, 236], cashback: [114.2, 114.2] }; // 250.00 by amount on 114.20 spent: up to its total
const OVER_HAND = { ...QUIET, mbna: [60, 25] };                            // the bank's text names this card for the 60.00 (3.3(2)); minimum 25.00 (3.8)
const completed = (F = real, sources = read) => page(sources, F.recommend(...rolledArgs), rolledWorld, COMPLETED, F);

console.log('1. A completed pay period: the dropdown prints the remainder Forecast published, the deduction stays the minimum');
{
  const rec = real.recommend(...rolledArgs);
  const v = rec.payPeriodViews.find(p => p.start === COMPLETED);
  ok(v && v.role === 'lookback' && v.stackSummary.creditBreakdown && v.stackSummary.creditBreakdown.basis === 'minimums',
    'the 09-18 period is completed and its Credit term is its minimums', JSON.stringify(v && v.stackSummary.creditBreakdown));
  const p = completed();
  // By hand: 20.00 went to the card, no spending is known, its minimum is 25.00. So 20 / max(0, 25) = $20 / $25; every other card has
  // nothing known, $0 / $0; the head is the sum, $20 / $25, and the line the 25.00 that is taken off.
  ok(p.tiles.get('travelvisa').paid === 20 && p.tiles.get('travelvisa').target === 25, 'the card row reads $20 / $25', JSON.stringify(p.tiles.get('travelvisa')));
  ok(!p.descriptors && p.drop.get('travelvisa').paid === 20 && p.drop.get('travelvisa').target === 25, 'the dropdown prints the card\'s $20 / $25, with no caption, remainder or descriptor', JSON.stringify([...p.drop]));
  ok(p.line === '− Credit $25' && p.lineCredit === 25, 'the Credit line reads $25, the deduction', p.line);
  ok(/\$20 \/ \$25/.test(text(p.wf)) && !/Minimum|Left|≥/.test(text(p.wf)),
    'the completed dropdown shows paid over planned only, no descriptor and no left', text(p.wf));
  ok(p.head === '$20 / $25' && !p.headGreen, 'the stack head reads the same $20 / $25, plain', p.head);
  ok(v.stackSummary.surplus.terms === null && v.stackSummary.surplus.deductions.credit === 25,
    'the unavailable surplus has no formula and preserves the independent 25.00 Credit deduction');
  agree(p, 'completed', COMPLETED_HAND);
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
console.log('2. A current pay period: the rows, the head, the dropdown and the Credit line agree');
{
  const rec = real.recommend(...wkArgs);
  const v = rec.payPeriodViews.find(p => p.role === 'active');
  const t = v.stackSummary.credit.totals;
  ok(Math.round(t.paidBack.amount * 100) === 35000 && Math.round(t.target.amount * 100) === 35020 && t.targetCovered.value === false,
    'Forecast publishes paid back 350.00 over targets 350.20, not covered (Travel is short)', JSON.stringify([t.paidBack, t.target, t.targetCovered]));
  const p = current();
  // By hand: Travel was paid 100.00 and spent 236.00 (minimum 60.00), so $100 / $236. Cash Back was paid 250.00, given to it by the amount,
  // on 114.20 spent with no minimum due, so 114.20 of it counts: $114.20 / $114.20. Together 214.20 / 350.20.
  ok(p.tiles.get('travelvisa').paid === 100 && p.tiles.get('travelvisa').target === 236 && p.drop.get('cashback').paid === 114 && p.drop.get('cashback').target === 114 && p.tiles.get('cashback').paid === 114.2 && p.tiles.get('cashback').target === 114.2 && !/is-good/.test(p.card),
    'the rows read $100 / $236 and $114.20 / $114.20 (in the dropdown $114 / $114), none green', JSON.stringify([...p.tiles]));
  ok(!p.descriptors && p.headPaid === 214 && p.headTarget === 350,
    'no caption in the dropdown; the head reads $214 / $350', JSON.stringify([p.line, p.head]));
  agree(p, 'current', CURRENT_HAND);
  // What is left, by hand: Travel 236 - 100 = 136.00, Cash Back 0. Two cards of this week have no feed, so Forecast publishes no breakdown for
  // the whole; once both answer with a zero balance dated today it does: 136.00.
  const left = id => v.stackSummary.credit.lines.find(l => l.id === id).stillToPayBack.amount;
  ok(cents(left('travelvisa')) === 13600 && left('cashback') === 0, 'Forecast publishes 136.00 left on Travel and 0 on Cash Back', JSON.stringify([left('travelvisa'), left('cashback')]));
  const others = wk.debts.filter(d => !['triangle', 'mbna'].includes(d.id)), debts = [...others, ...inventedZeroCards(wk.asOf, others)];
  const answered = real.recommend(wk.plan, wk.asOf, { ...wkArgs[2], debts }).payPeriodViews.find(p => p.role === 'active').stackSummary.creditBreakdown;
  ok(answered && answered.basis === 'targets' && cents(answered.stillToPayBack.amount) === 13600,
    'the published remainder is 136.00 + 0, on the targets basis', JSON.stringify(answered && answered.stillToPayBack));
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
  // By hand: the bank's text names this card, so the 60.00 is posted to it, once (Amendment 3.3(2)); its spending is unknown and its minimum is 25.00, so $60 / $25. The 200.00 over the
  // limit is on the card's sheet, not in the pair, and the deduction is on the Credit line alone. The heading is the rows, 60, and no payment is left without a
  // card (Amendment 3.1-3): $60 / $25.
  ok(p.drop.get('mbna').paid === 60 && p.drop.get('mbna').target === 25 && p.head === '$60 / $25',
    'the over-limit card reads $60 / $25, the 60 stands in the heading once, and the head does not print the 200 or the 165', JSON.stringify([[...p.drop], p.line, p.head]));
  agree(p, 'over limit', OVER_HAND);
}

console.log('4. A card with nothing to pay back and no payment evidence does not blank the head');
{
  const rec = real.recommend(...rolledArgs);
  const heloc = rec.payPeriodViews.find(p => p.start === COMPLETED).stackSummary.credit.lines.find(l => l.id === 'heloc');
  ok(heloc && heloc.target.amount === 0 && heloc.paidBack.amount === null,
    'control: the HELOC has a $0 target and a withheld paid back in the completed period', JSON.stringify([heloc.target, heloc.paidBack]));
  // The HELOC's quiet withheld paid back blanks neither the published total nor the printed head.
  ok(rec.payPeriodViews.find(p => p.start === COMPLETED).stackSummary.credit.totals.paidBack.amount === 20, 'the published paid-back total still reads $20');
  ok(completed().head === '$20 / $25', 'the stack head keeps its $20 / $25');
}

console.log('5. Mutants: each must fail a check above');
{
  const rejects = (p, hand = COMPLETED_HAND) => { try { agree(p, 'mutant', hand); return false; } catch (e) { return e instanceof assert.AssertionError; } };
  const swap = (file, from, to) => { const src = read(file); assert.ok(src.includes(from), 'the mutant targets live source: ' + from);
    return rel => (rel === file ? src.replace(from, to) : read(rel)); };
  const head = completed(real, swap('public/stack-credit.js', 't.rowTotals ? rowTotalsHtml(t.rowTotals)', 't.rowTotals ? rowTotalsHtml({ paid: 77, total: 66 })'));
  ok(rejects(head), 'MUTANT: a head that is not the sum of the rows is caught', head.head);
  const line = completed(real, swap('public/stack-waterfall.js', "credit: 'stackSummary.surplus.deductions.credit'", "credit: 'stackSummary.credit.totals.minimumsPaidCapped.amount'"));
  ok(rejects(line), 'MUTANT: a Credit line that prints what was paid is caught', line.line);
  const past = completed(real, swap('public/stack-waterfall.js', "&& !isAmount(readPath(view, lineSource(view, 'credit')))\n      ? view", '? view'));
  ok(rejects(past), 'MUTANT: a pair on the Credit line of a finished period that has its amount is caught', past.line);
  const row = completed(real, swap('public/stack-credit.js', 'x: row.paid, target: row.total', 'x: row.total, target: row.total'));
  ok(rejects(row), 'MUTANT: a card row that prints its total as paid is caught', JSON.stringify([...row.tiles]));
  // Two breaks that move every surface together, so the surfaces still agree with each other: only the hand figures and the published paid back see them.
  const everywhere = (from, to) => { const sources = swap('public/forecast-card-period.js', from, to); return current(engine(sources), sources); };
  const short = everywhere('byAmount !== null ? Math.min(byAmount, total) : byCategory ?? orZero(paid), total, held: false', 'byAmount !== null ? Math.min(byAmount, minimumDue || total) : byCategory ?? orZero(paid), total, held: false');
  ok(short.drop.get('travelvisa').paid === 60 && short.tiles.get('travelvisa').paid === 60 && rejects(short, CURRENT_HAND),
    'MUTANT: a paid side that stops at the minimum (60 for 100) on every surface at once is caught', JSON.stringify([short.head, short.line]));
  const uncapped = everywhere('byAmount !== null ? Math.min(byAmount, total) : byCategory ?? orZero(paid), total, held: false', 'byAmount !== null ? byAmount : byCategory ?? orZero(paid), total, held: false');
  ok(uncapped.drop.get('cashback').paid === 250 && rejects(uncapped, CURRENT_HAND),
    'MUTANT: a payment given by its amount that counts above the card\'s total on every surface at once is caught', JSON.stringify([uncapped.head, uncapped.line]));
  // The published paid-back total summed over every card would be blanked by the quiet HELOC, which section 4 rejects (it reads $20).
  const mutantRec = engine(swap('public/forecast-card-period.js', 'const payments = coverageLines.map(line =>', 'const payments = lines.map(line =>')).recommend(...rolledArgs);
  const mutantPaid = mutantRec.payPeriodViews.find(p => p.start === COMPLETED).stackSummary.credit.totals.paidBack.amount;
  ok(mutantPaid === null, 'MUTANT: a published paid-back total summed over every card is blanked by the quiet HELOC', String(mutantPaid));
}

{
  // Add a real extra parsed dropdown row to the rendered completed-period
  // control. The existing tile remains correct; only membership is wrong.
  const control = completed();
  const extra = '<li class="wf-card" data-row="card" data-debt-id="invented-extra"><span class="wf-name"><b>Invented extra</b></span><span class="wf-amt wf-card-figures"><span class="wf-card-ratio">$0 / $90</span></span></li>';
  const inserted = { ...control, ...read2(control.card, control.wf + extra) };
  assert.equal(inserted.drop.get('invented-extra').target, 90, 'the added row is actually parsed');
  let caught = false;
  try { agree(inserted, 'extra-card mutant', COMPLETED_HAND); }
  catch (e) { caught = e instanceof assert.AssertionError && /dropdown card membership/.test(e.message); }
  ok(caught, 'MUTANT: an extra dropdown-only card fails the membership check');
  // Duplicate IDs must not disappear behind the Map used for amount lookup.
  const duplicate = { ...control, ...read2(control.card, control.wf + extra + extra) };
  caught = false;
  try { agree(duplicate, 'duplicate-card mutant', { ...COMPLETED_HAND, 'invented-extra': [0, 90] }); }
  catch (e) { caught = e instanceof assert.AssertionError && /dropdown card membership/.test(e.message); }
  ok(caught, 'MUTANT: a duplicate dropdown card fails the membership check');
}
console.log('6. Review observations on 8125066b: a withheld deduction, and a reversal with nothing to pay back');
{
  // A running period whose deduction is withheld has one dash on its Credit line, never a dangling slash.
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
  const draw = v => c.StackWaterfall.html({ data: { debts: [] }, recommendation: { payPeriodViews: [v] }, selectedPeriodKey: v.start }, { creditOpen: true });
  const lineOf = page => text((/<li class="wf-line wf-credit[\s\S]*?<\/button>/.exec(page) || [''])[0]);
  const html = draw(view);
  ok(lineOf(html) === '− Credit —', 'a withheld deduction and no rows: one dash, not a dangling slash', lineOf(html));
  // By hand: rows adding to 20 paid of 92. A running period still has its dash; a finished one without the amount has the sum of its rows.
  const summed = { ...view, stackSummary: { ...view.stackSummary, credit: { totals: { ...view.stackSummary.credit.totals, rowTotals: { paid: 20, total: 92 } } } } };
  ok(lineOf(draw(summed)) === '− Credit —', 'a withheld deduction in the running period is a dash, not the pair', lineOf(draw(summed)));
  const finished = draw({ ...summed, role: 'lookback' });
  ok(lineOf(finished) === '− Credit $20 / $92', 'a finished period without the amount keeps the sum of the rows: $20 / $92', lineOf(finished));
  ok(!/data-row="card"/.test(html) && !/92|Left/.test(text(html)), 'a breakdown row without a card line or a minimum is no card row, and its remainder (92) is never printed', text(html));
  // An unidentified return withholds the head's paid side even when no line has anything to pay back, as minimumsPaid does.
  const cp =(() => { const c2 = { console }; c2.window = c2; vm.createContext(c2); vm.runInContext(read('public/forecast-card-period.js'), c2); return c2.ForecastCardPeriod; })();
  const zero = { amount: 0, trust: 'calculated', reasons: [] };
  const quietLine = { id: 'travelvisa', target: zero, paidBack: zero, targetCovered: { value: false, trust: 'calculated', reasons: [] } };
  const t = cp.creditHeadTotals([quietLine], [{ date: '2031-03-05', amount: -25 }]);
  ok(t.paidBack.amount === null && t.paidBack.reasons.includes('payment-direction-unresolved') && t.target.amount === 0,
    'an unidentified return with nothing to pay back: the head\'s paid side is withheld (a dash), the target 0', JSON.stringify(t.paidBack));
}

console.log(`\nPASS Credit stack matches the Credit dropdown (${checks})`);
