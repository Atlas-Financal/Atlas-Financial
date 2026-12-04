'use strict';
/* GUARD: the Credit dropdown shows each card's NAME and "paid / total" and nothing else (owner, Dale, 2026-12-02: he has asked
 * "a couple dozen times"; "just the owed and total for every line item. That's it."). No header label, no "Minimum", no "Left",
 * no "Paid back" / "Target" / "Owed" word, no check mark, no date, no balance snapshot. This is what makes it stick: it renders both
 * surfaces from invented data and fails if any descriptor word, label, mark or date returns.
 *
 *   - the income stack's Credit dropdown (public/stack-waterfall.js), opened;
 *   - the Credit stack's open rows (public/stack-credit.js).
 *
 * The invented lines carry everything that used to print a descriptor: a covered minimum (the old check), dated minimum rows (the
 * old date), a known remainder (the old "Left"), a stale last-balance snapshot (the old balance and "as of" line). The expected
 * strings are literal; every card, amount and date is invented. Display only: the figures printed are the published ones.
 * `node test/test-credit-dropdown-name-and-paid-total.js`
 */
const { withTargets, standIn } = require('./lib/stack-credit-target');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };
const text = html => html.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

// Every word, label or mark a card row or the dropdown must never print again, and every date shape.
const WORDS = /Minimum|Left\b|Paid back|To pay back|Target|Owed|Still|\bDue\b|As of|Transferred|✓|✔/i;
const MARKUP = /wf-check|wf-due|wf-caption|paid-caption|wf-card-detail|stack-credit-tick|stack-credit-bal|data-stack-credit-balance|data-stack-credit-as-of|aria-label="[^"]*(?:Minimum|Left|covered)/i;
// What a household would see or hear: the printed words and any descriptor markup or accessible label.
const descriptor = html => (text(html).match(WORDS) || html.match(MARKUP) || [])[0];
const DATE = /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? \d{1,2}\b|\b\d{4}-\d{2}-\d{2}\b/;

function load(waterfallSource = read('public/stack-waterfall.js'), creditSource = read('public/stack-credit.js')) {
  const ctx = { console, URLSearchParams, Intl, Map, WeakMap, Number, String, Object, Array, JSON, Math, Date,
    location: { search: '' }, document: { addEventListener: () => {}, getElementById: () => null } };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  ctx.fmtDate = iso => 'Oct 13';
  vm.createContext(ctx);
  vm.runInContext(read('public/stack-shell.js'), ctx);
  const fns = {};
  const register = ctx.StackBlocks.register.bind(ctx.StackBlocks);
  ctx.StackBlocks.register = (name, fn) => { fns[name] = standIn(fn); register(name, fns[name]); };
  vm.runInContext(waterfallSource, ctx);
  vm.runInContext(creditSource, ctx);
  return { win: ctx, fns };
}

const fig = (amount, trust = 'calculated', reasons = []) => ({ amount, trust, reasons });
const cov = (value, trust = 'calculated') => ({ value, trust, reasons: [] });
// One invented published line: paid back, the minimum, the target, the coverage, and (optionally) a last balance snapshot.
const card = (id, label, { paid, minimum, target, covered, balance = null, activity = null }) => ({
  id, label, paid: fig(paid), spent: fig(paid == null ? null : 1), net: fig(0), minimum: fig(minimum), toGo: fig(0),
  paidBack: fig(paid, paid == null ? 'unavailable' : 'calculated'), target: fig(target),
  stillToPayBack: fig(paid == null ? null : Math.max(0, target - paid), paid == null ? 'unavailable' : 'calculated'),
  state: 'x', status: 'to-go', minimumCovered: cov(covered), balance: balance == null ? fig(null, 'unavailable')
    : { amount: balance, asOf: '2031-03-02', trust: 'estimated', reasons: [] },
  activityObservedAt: activity, transactions: [] });

// Invented lines: Alpha has paid beyond its minimum (the old check and "Left" case), Bravo has paid nothing, Charlie's paid
// back is withheld and shows only a stale balance (the old balance snapshot with its "as of" date).
const LINES = withTargets([
  card('invAlpha', 'Invented Alpha', { paid: 40, minimum: 25, target: 100, covered: true }),
  card('invBravo', 'Invented Bravo', { paid: 0, minimum: 30, target: 30, covered: false }),
  card('invCharlie', 'Invented Charlie', { paid: null, minimum: 20, target: 20, covered: 'unknown', balance: 812, activity: '2031-03-02T12:00:00Z' }),
]);
const EXPECT_DROPDOWN = ['Invented Alpha $40 / $100', 'Invented Bravo $0 / $30', 'Invented Charlie — / $20'];
const EXPECT_STACK = ['Invented Alpha +$40 / $100', 'Invented Bravo $0 / $30', 'Invented Charlie — / $20'];

function view() {
  const mark = (id, debt, date) => ({ id, date, label: id, amount: 10, stackBillPart: 'cardMinimum', stackBillDebtId: debt });
  return { start: '2031-03-01', end: '2031-03-14', timelineRole: 'current', role: 'active',
    bills: [mark('a', 'invAlpha', '2031-03-05'), mark('b', 'invBravo', '2031-03-09'), mark('c', 'invCharlie', '2031-03-12')],
    stackSummary: { bills: { mortgage: 0, other: 0, trust: 'calculated',
      cardMinimums: [{ debtId: 'invAlpha', amount: 25 }, { debtId: 'invBravo', amount: 30 }, { debtId: 'invCharlie', amount: 20 }] },
      creditBreakdown: { basis: 'targets', rows: [{ debtId: 'invAlpha', amount: 60, trust: 'calculated' }, { debtId: 'invBravo', amount: 30, trust: 'calculated' },
        { debtId: 'invCharlie', amount: 20, trust: 'calculated' }], stillToPayBack: { amount: 110, trust: 'calculated' }, total: 110, trust: 'calculated' },
      surplus: { amount: 1, terms: { income: 1, bills: 0, household: 0, mortgage: 0, credit: 75 }, trust: 'calculated' } } };
}
const TOTALS = { paid: 40, spent: 1, trust: 'calculated', completeness: 'complete', excluded: [], reasons: [],
  paidBack: fig(40), target: fig(150), targetCovered: cov(false) };
function context(lines) {
  const v = view();
  return { data: { debts: [{ id: 'invAlpha', label: 'Invented Alpha' }, { id: 'invBravo', label: 'Invented Bravo' }, { id: 'invCharlie', label: 'Invented Charlie' }],
      meta: { asOf: '2031-03-10' }, liveOverlay: null }, plan: {}, recommendation: { payPeriodViews: [v] }, selectedPeriodKey: v.start,
    Forecast: { cardPeriodMovements: () => ({}), stackCreditLines: () => ({ lines, totals: TOTALS }),
      financialDate: value => (typeof value === 'string' ? value.slice(0, 10) : null) } };
}
const el = () => ({ innerHTML: '', addEventListener: () => {}, querySelector: () => null });

function stackRows(creditSource) {
  const { fns } = load(undefined, creditSource);
  const e = el();
  fns.credit(e, context(LINES));
  return { html: e.innerHTML, rows: e.innerHTML.split('<li>').slice(1).map(text) };
}

console.log('1. The Credit dropdown: each card is its name and "paid / total", nothing else');
{
  const { fns, win } = load();
  const ctx = context(LINES);
  fns.credit(el(), ctx); // places the stubbed publication on the view
  const opened = win.StackWaterfall.html(ctx, { creditOpen: true });
  const rows = [...opened.matchAll(/<li class="wf-card"[^>]*>([\s\S]*?)<\/li>/g)].map(m => text(m[1]));
  ok(JSON.stringify(rows) === JSON.stringify(EXPECT_DROPDOWN), 'the three invented cards read exactly "name paid / total"', JSON.stringify(rows));
  const dropdown = opened.slice(opened.indexOf('<ul class="wf-cards"'), opened.indexOf('</ul>', opened.indexOf('<ul class="wf-cards"')));
  ok(!descriptor(dropdown), 'no descriptor word, label, check mark or caption anywhere in the dropdown', descriptor(dropdown));
  ok(!DATE.test(text(dropdown)), 'no date anywhere in the dropdown, though each card has a dated minimum', (text(dropdown).match(DATE) || [])[0]);
  ok(!/<small/.test(dropdown), 'no second line under a card figure');
  ok(!/Paid back \/ Target/.test(opened) && !/data-row="paid-caption"/.test(opened), 'no header label above the cards');
}

console.log('2. The Credit stack\'s open rows: the same, plus no check, balance snapshot or reading date');
{
  const { html, rows } = stackRows();
  ok(JSON.stringify(rows) === JSON.stringify(EXPECT_STACK), 'the three invented rows read exactly "name paid / total"', JSON.stringify(rows));
  const list = html.slice(html.indexOf('<ul class="stack-credit-list"'));
  ok(!descriptor(list), 'no descriptor word, check mark or balance snapshot in any row', descriptor(list));
  ok(!DATE.test(text(list)), 'no date in any row');
  ok(!/<small/.test(list), 'no second line under a card name');
}

console.log('3. Mutants: each returned descriptor is caught');
{
  const wf = read('public/stack-waterfall.js');
  const withLeft = wf.replace("figure = `<span class=\"wf-card-ratio\">${cell('paidBack')} <i aria-hidden=\"true\"> / </i> ${cell('target')}</span>`;",
    "figure = `<span class=\"wf-card-ratio\">${cell('paidBack')} <i aria-hidden=\"true\"> / </i> ${cell('target')}</span><small class=\"wf-card-detail\"><span>Minimum ${cell('minimum')}</span><span>Left ${cell('stillToPayBack')}</span></small>`;");
  assert.notEqual(withLeft, wf, 'the Minimum / Left mutant applies');
  const caption = wf.replace('    return rows.map(row => {', "    return '<li class=\"wf-card wf-caption\" data-row=\"paid-caption\"><span class=\"wf-name\">Paid back / Target</span></li>' + rows.map(row => {");
  assert.notEqual(caption, wf, 'the caption mutant applies');
  // The row now also carries the held-card line (`${hold}`, shown only for a card whose purchases are to confirm); the
  // mutant keeps the same date and check insertions, anchored after it.
  const dated = wf.replace("<b>${escape(cardLabel(ctx, row && row.debtId))}</b>${hold}</span>`\n        + `<span class=\"wf-amt wf-card-figures\">${figure}</span></li>`;",
    "<b>${escape(cardLabel(ctx, row && row.debtId))}</b>${hold}<span class=\"wf-due\">Mar 5</span></span>`\n        + `<span class=\"wf-amt wf-card-figures\">${figure}<span class=\"wf-check\" role=\"img\" aria-label=\"Minimum paid\">\\u2713</span></span></li>`;");
  assert.notEqual(dated, wf, 'the date and check mutant applies');
  for (const [label, source] of [['Minimum / Left', withLeft], ['caption', caption], ['date and check', dated]]) {
    const { fns, win } = load(source);
    const ctx = context(LINES);
    fns.credit(el(), ctx);
    const opened = win.StackWaterfall.html(ctx, { creditOpen: true });
    const dropdown = opened.slice(opened.indexOf('<ul class="wf-cards"'));
    ok(descriptor(dropdown) || DATE.test(text(dropdown)), `MUTANT: a restored ${label} is caught by the descriptor checks`);
  }
  const cr = read('public/stack-credit.js');
  const tick = cr.replace("return `<li><button class=\"stack-credit-line\" type=\"button\" data-stack-sheet=\"card:${esc(line.id)}\">`",
    "return `<li><button class=\"stack-credit-line\" type=\"button\" data-stack-sheet=\"card:${esc(line.id)}\"><span class=\"stack-credit-tick is-on\" role=\"img\" aria-label=\"Minimum covered\">\\u2713</span>`");
  assert.notEqual(tick, cr, 'the tick mutant applies');
  const balance = cr.replace("+ `<span class=\"stack-credit-name\"><span class=\"stack-credit-top\"><b>${esc(line.label)}</b></span>`",
    "+ `<span class=\"stack-credit-name\"><span class=\"stack-credit-top\"><b>${esc(line.label)}</b></span><small class=\"stack-credit-bal\" data-stack-credit-balance>${esc(money(amountOf(line.balance)))}</small><small>as of Oct 13</small>`");
  assert.notEqual(balance, cr, 'the balance mutant applies');
  for (const [label, source] of [['check mark', tick], ['balance snapshot and date', balance]]) {
    const { html } = stackRows(source);
    const list = html.slice(html.indexOf('<ul class="stack-credit-list"'));
    ok(descriptor(list) || DATE.test(text(list)), `MUTANT: a restored ${label} on the Credit rows is caught`);
  }
}

console.log('4. Only the Bills minimum is published (no Credit line): every row keeps paid / total, never the minimum');
{
  // Invented period: no creditBreakdown rows and no Credit lines, so the dropdown falls back to the card minimums.
  const { fns, win } = load();
  const v = view();
  delete v.stackSummary.creditBreakdown;
  const ctx = { ...context([]), recommendation: { payPeriodViews: [v] } };
  fns.credit(el(), ctx);
  const opened = win.StackWaterfall.html(ctx, { creditOpen: true });
  const rows = [...opened.matchAll(/<li class="wf-card"[^>]*>([\s\S]*?)<\/li>/g)].map(m => text(m[1]));
  ok(JSON.stringify(rows) === JSON.stringify(['Invented Alpha — / —', 'Invented Bravo — / —', 'Invented Charlie — / —']),
    'each fallback row reads "name — / —" with explicit unavailable paid and total cells', JSON.stringify(rows));
  const dropdown = opened.slice(opened.indexOf('<ul class="wf-cards"'), opened.indexOf('</ul>', opened.indexOf('<ul class="wf-cards"')));
  ok(!/\$25|\$30|\$20|25|30/.test(text(dropdown)), 'no card minimum amount appears in the fallback dropdown', (text(dropdown).match(/\$?\d+/) || [])[0]);
  ok(!descriptor(dropdown) && !DATE.test(text(dropdown)), 'the fallback adds no descriptor word, check, caption or date');
}

console.log(`\nAll ${checks} Credit dropdown name and paid / total checks passed`);
