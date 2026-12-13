'use strict';
/* Credit and Income consume the selected Forecast publication. The Income equation prints its
 * deduction once. Open spending uses current repayment over spending, and an open minimum can
 * stand alone. Keep the historical paid-back and target fields as separate engine controls.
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
const dollars = s => (s == null || s === '—' || s === '' ? null : Number(String(s).replace(/[^\d.-]/g, '')));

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
  out.deduction = view.stackSummary.surplus.deductions?.credit ?? view.stackSummary.surplus.terms?.credit ?? null;
  out.lineFig = new Map(lines.map(l => [l.id, {
    paid: l.minimumPaid ? l.minimumPaid.amount : undefined,
    target: l.minimum ? l.minimum.amount : undefined,
    covered: l.minimumCovered?.value, unpriced: l.minimum?.reasons?.includes('minimum-amount-unqualified'),
    remainder: l.currentPurchaseRemainder?.amount,
    repaid: l.currentPurchaseRepayment ? l.currentPurchaseRepayment.amount : undefined,
    spent: l.spent ? l.spent.amount : undefined,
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
    const [paid, target] = text(m[2].split('<span class="wf-card-ratio">')[1] || '').split(' / ');
    drop.set(m[1], { paid: dollars(paid), target: target == null ? undefined : dollars(target),
      minimumOnly: m[2].includes('<small>Minimum</small>') });
    dropIds.push(m[1]);
  }
  const line = (/<li class="wf-line wf-credit[^"]*" data-row="credit">[\s\S]*?<\/button>/.exec(wf) || [''])[0];
  const lineCredit = (/data-source="stackSummary\.surplus\.(?:terms|deductions)\.credit">([^<]*)</.exec(line) || [])[1];
  return { card, wf, head: text(headHtml), headPaid: headPaid === '—' ? null : dollars(headPaid), headTarget: dollars(headTarget),
    headGreen: /data-stack-credit-total><span class="stack-credit-x is-good"/.test(card), tiles, drop, dropIds,
    descriptors: /Paid back|Target|Left|Owed|✓/.test(text(wf)), line: text(line), lineCredit: dollars(lineCredit) };
}
function agree(p, label, expectedDropdownIds) {
  // Expected membership is stated by each invented fixture, not inferred from
  // the tiles under test. Keep duplicates so an extra repeated row also fails.
  ok(Array.isArray(expectedDropdownIds), `${label}: the fixture states the expected dropdown membership`);
  const actualIds = [...(p.dropIds || p.drop.keys())].sort();
  ok(JSON.stringify(actualIds) === JSON.stringify([...expectedDropdownIds].sort()),
    `${label}: dropdown card membership matches the fixture`, JSON.stringify(actualIds));
  for (const [id, d] of p.drop) {
    const fig = p.lineFig.get(id);
    ok(!!fig, label + ': ' + id + ' has a published line');
    const spending = fig.spendCard && fig.spent > 0 && fig.remainder !== 0;
    ok(spending || ((fig.target > 0 || fig.unpriced) && fig.covered !== true),
      label + ': ' + id + ' has outstanding spending or a minimum');
    ok(d.minimumOnly === !spending && d.paid === (spending ? fig.repaid : fig.paid)
      && d.target === (spending ? fig.spent : fig.target),
      label + ': ' + id + ' shows both published figures to the cent', JSON.stringify([fig, d]));
  }
  for (const [id, t] of p.tiles) if (p.unknownZero.has(id) && p.lineFig.get(id)?.spent == null) {
    ok(t.target === null, label + ': ' + id + ' keeps its unavailable target hidden');
  }
  // The stack's own reading (#2281 b), whole dollars as printed: each spend-card tile is its published currentPurchaseRepayment over its published
  // spent (a dash for a withheld figure; no slash at all when nothing was spent), and the head is the two published current-spending totals.
  const whole = amount => (amount == null ? null : Math.round(amount));
  for (const [id, t] of p.tiles) {
    const fig = p.lineFig && p.lineFig.get(id);
    if (!fig || !fig.spendCard) continue;
    // A no-feed card, or a card whose published spending is proved zero, prints its minimum instead of the pair (owner, 2026-12-10).
    if (t.minimumOnly) { ok(fig.noFeed || fig.spent === 0, `${label}: ${id}'s row is minimum-only only for a no-feed card or proved-zero spending`, JSON.stringify([fig, t])); continue; }
    ok(!fig.noFeed && fig.spent !== 0, `${label}: ${id} (no-feed or zero spending) does not print a pair`, JSON.stringify([fig, t]));
    ok(t.paid === whole(fig.repaid) && t.target === (fig.repaid == null ? fig.spent : whole(fig.spent)),
      `${label}: ${id}'s row is its published repaid over its published spent`, JSON.stringify([fig, t]));
  }
  if (p.totals && p.totals.currentRepaid !== undefined) {
    ok(p.headPaid === whole(p.totals.currentRepaid) && p.headTarget === whole(p.totals.currentSpent),
      label + ': the head uses the published current totals, withholding a quiet-only subtotal', p.head);
    ok(p.lineCredit === p.deduction && !/Deducted|wf-credit-deduction/.test(p.wf),
      label + ': the equation prints the selected deduction once', p.line);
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
  ok(p.tiles.get('travelvisa').paid === null && p.tiles.get('travelvisa').target === null,
    'the completed spending row reads — / —');
  ok(!p.descriptors && p.drop.get('travelvisa').paid === 20 && p.drop.get('travelvisa').target === 25
    && text(p.wf).includes('Travel Minimum $20 / $25'), 'the completed minimum retains its exact paid and due amounts');
  ok(p.line === '− Credit $25' && p.lineCredit === 25, 'the completed Credit deduction is 25', p.line);
  ok(p.totals.capped === 20 && p.totals.due === 25, 'Forecast retains the two planned figures');
  ok(p.head === '— / —' && !p.headGreen, 'the completed period has no supported spending pair', p.head);
  ok(v.stackSummary.credit.totals.paidBack.amount === 20 && v.stackSummary.credit.totals.target.amount === 25,
    'control: Forecast still publishes paid back 20 over target 25 for the completed period (the old head figures); the stack just does not print them', JSON.stringify([v.stackSummary.credit.totals.paidBack, v.stackSummary.credit.totals.target]));
  ok(v.stackSummary.surplus.terms === null && v.stackSummary.surplus.deductions.credit === 25,
    'the unavailable surplus has no formula and preserves the independent 25.00 Credit deduction');
  agree(p, 'completed', ['travelvisa']);
}

// 2. A current pay period (the invented card week, test/fixtures/stack-card-week, worked in test-credit-paid-back.js):
//   Travel target 236.00, paid back 100.00, 136.00 still; Cash Back target 114.20, paid back 250.00, 0 still (floored);
//   Every other target is zero. The deduction is 6.25.
const wk = week.fixture();
const wkArgs = [wk.plan, wk.asOf, { debts: wk.debts, currentPeriodActuals: wk.packet, cardPeriodBalanceEvidence: wk.balanceEvidence, cardLiveOverlay: wk.overlay }];
const wkWorld = { debts: wk.debts, asOf: wk.asOf, plan: wk.plan };
const current = (F = real, sources = read) => {
  const rec = F.recommend(...wkArgs);
  return page(sources, rec, wkWorld, rec.payPeriodViews.find(v => v.role === 'active').start);
};
console.log('2. The current period keeps supported spending beside unknown repayment');
{
  const rec = real.recommend(...wkArgs);
  const v = rec.payPeriodViews.find(p => p.role === 'active');
  const t = v.stackSummary.credit.totals;
  ok(Math.round(t.paidBack.amount * 100) === 35000 && Math.round(t.target.amount * 100) === 35020 && t.targetCovered.value === false,
    'Forecast publishes paid back 350.00 over targets 350.20, not covered (Travel is short)', JSON.stringify([t.paidBack, t.target, t.targetCovered]));
  ok(v.stackSummary.creditBreakdown.basis === 'targets' && Math.round(v.stackSummary.creditBreakdown.stillToPayBack.amount * 100) === 13600,
    'the published remainder is 136.00 + 0, on the targets basis', JSON.stringify(v.stackSummary.creditBreakdown.stillToPayBack));
  const p = current();
  ok(p.head === '— / —' && !p.headGreen && t.currentRepaid.amount === null && t.currentSpent.amount === null
    && t.currentSubtotal.spent.amount === 0 && t.currentSubtotal.repaid.amount === 0
    && /data-stack-credit-subtotal>Some repayments are unknown</.test(p.card),
    'a quiet card alone cannot supply the aggregate spending pair', p.head);
  ok(p.tiles.get('travelvisa').paid === null && p.tiles.get('travelvisa').target === 236
    && p.tiles.get('cashback').paid === null && p.tiles.get('cashback').target === 114.2 && !/is-good/.test(p.card),
    'unsupported repayment stays unknown and plain in both Credit rows', JSON.stringify([...p.tiles]));
  ok(!p.descriptors && text(p.wf).includes('Travel — / $236 Cash Back — / $114.20'),
    'the dropdown preserves precise spending while repayment is unavailable', JSON.stringify([...p.drop]));
  ok(p.totals.capped === 60 && p.totals.due === 60, 'the separate minimum totals remain 60 paid of 60');
  ok(p.line === '− Credit $6.25' && p.lineCredit === 6.25, 'the equation prints the actual deduction', p.line);
  agree(p, 'current', ['travelvisa', 'cashback']);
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
  ok(p.drop.get('mbna').target === 25 && p.drop.get('mbna').paid === 0 && p.line === '− Credit $165'
    && p.head === '— / —' && p.totals.capped === 0 && p.totals.due === 25,
    'the open minimum is 0 of 25, the independent deduction is 165, and no spend total is supported',
    JSON.stringify([[...p.drop], p.line, p.head]));
  agree(p, 'over limit', ['mbna']);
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
  ok(completed().headPaid === null && completed().head === '— / —', 'the stack head prints a dash for the completed period');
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
  ok(oldHead !== csrc && /^\$350 \/ \$350.20/.test(oh.head) && current().head === '— / —' && current().head !== oh.head, 'MUTANT: the head restored to the old paid back over target is caught (it prints $350 / $350.20)', oh.head);
  const msrc = read('public/forecast-card-period.js');
  const everyLine = msrc.replace('const unseenPaid = coverageLines.filter(line => line.paidBack.amount === null);',
    'const unseenPaid = lines.filter(line => line.paidBack.amount === null);');
  const mutantRec = engine(file => (file === 'public/forecast-card-period.js' ? everyLine : read(file))).recommend(...rolledArgs);
  const mutantPaid = mutantRec.payPeriodViews.find(p => p.start === COMPLETED).stackSummary.credit.totals.paidBack.amount;
  ok(everyLine !== msrc && mutantPaid === null, 'MUTANT: a published paid-back total summed over every card is blanked by the quiet HELOC, which section 4 rejects (it reads $20)', String(mutantPaid));
  const wsrc = read('public/stack-waterfall.js');
  const twice = wsrc.replace("const lineAmount = cell('credit')", "const lineAmount = cell('credit') + ' / ' + cell('credit')");
  const tw = current(real, file => (file === 'public/stack-waterfall.js' ? twice : read(file)));
  ok(twice !== wsrc && tw.line === '− Credit $6.25 / $6.25', 'MUTANT: a Credit line reading the deduction twice is caught', tw.line);
}

{
  // A scheduled but unpriced minimum still needs a row. A held zero cannot replace either withheld figure.
  const tiles = new Map([['travelvisa', { paid: null, target: null }]]);
  const lineFig = new Map([['travelvisa', { target: null, paid: null, spent: null, repaid: null, unpriced: true,
    spendCard: true, covered: 'unknown' }]]);
  const base = { tiles, lineFig, drop: new Map(), unknownZero: new Set() };
  const check = p => agree(p, 'unpriced minimum', ['travelvisa']);
  assert.throws(() => check(base), /dropdown card membership/, 'MUTANT: the unpriced minimum is omitted');
  const bound = { ...base, unknownZero: new Set(['travelvisa']) };
  assert.throws(() => check(bound), /dropdown card membership/, 'MUTANT: an unknown zero bound hides the unpriced minimum');
  const substitute = (paid, target) => ({ ...bound, drop: new Map([['travelvisa', { paid, target, minimumOnly: true }]]) });
  assert.throws(() => check(substitute(0, 0)), /shows both published figures/, 'MUTANT: invented zero figures');
  check(substitute(null, null));
}
{
  // Add a real extra parsed dropdown row to the rendered completed-period
  // control. The existing tile remains correct; only membership is wrong.
  const control = completed();
  const extra = '<li class="wf-card" data-row="card" data-debt-id="invented-extra"><span class="wf-name"><b>Invented extra</b></span><span class="wf-amt wf-card-figures"><span class="wf-card-ratio">$0 / $90</span></span></li>';
  const inserted = { ...control, ...read2(control.card, control.wf + extra) };
  assert.equal(inserted.drop.get('invented-extra').target, 90, 'the added row is actually parsed');
  let caught = false;
  const expected = ['travelvisa'];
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
  // A withheld deduction prints one dash. No payment alone establishes an Income dropdown row.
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
  ok(line === '− Credit —', 'a withheld deduction reads one dash', line);
  ok(!/Left/.test(text(html)) && !/data-debt-id=/.test(html),
    'a saved breakdown without any Credit line or minimum establishes no open item', text(html));
  // An unidentified return withholds the head's paid side even when no line has anything to pay back, as minimumsPaid does.
  const cp =(() => { const c2 = { console }; c2.window = c2; vm.createContext(c2); vm.runInContext(read('public/forecast-card-period.js'), c2); return c2.ForecastCardPeriod; })();
  const zero = { amount: 0, trust: 'calculated', reasons: [] };
  const quietLine = { id: 'travelvisa', target: zero, paidBack: zero, targetCovered: { value: false, trust: 'calculated', reasons: [] } };
  const t = cp.creditHeadTotals([quietLine], [{ date: '2031-03-05', amount: -25 }]);
  ok(t.paidBack.amount === null && t.paidBack.reasons.includes('payment-direction-unresolved') && t.target.amount === 0,
    'an unidentified return with nothing to pay back: the head\'s paid side is withheld (a dash), the target 0', JSON.stringify(t.paidBack));
}

console.log(`\nPASS Credit stack matches the Credit dropdown (${checks})`);
