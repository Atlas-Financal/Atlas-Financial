'use strict';
/* B4, the Stack Wallet Credit card and bottom sheet: render-only guarantees, checked in CI without a browser.
 * Invented data only: Forecast.cardPeriodMovements and Forecast.stackCreditLines are stubbed with hand-written
 * publications in A6b's shape, so every expected string below is written by hand, not computed by the code under test.
 *
 *   1. StackBlocks.barWidth: null unless both figures are published numbers and the whole is above zero; clamped 0–1.
 *   2. The closed head reads Forecast's published paid/spent pair. A subtotal names its members in the expansion.
 *   3. Each spend-card sheet shows Spent, Paid back, Still owing and its transactions. Minimum-only cards and HELOC
 *      retain their own figures. Unknowns and zeros remain distinct across rows, sheets and totals.
 *   4. No ratio or percent text reaches the page: a bar's width appears only inside a style attribute.
 *   5. The sheet, for a card line, a bill, a mortgage row and a budget row: published fields only.
 *   6. L-001: the two block files do no arithmetic on money (a payment's "+" replaces the printed minus sign).
 * `node test/test-stack-credit.js`
 */
const assert = require('node:assert/strict');
const { withTargets } = require('./lib/stack-credit-target');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };

function load(creditSrc) {
  const ctx = { console, URLSearchParams, Intl, Map, WeakMap, Number, String, Object, Array, JSON, Math, Date,
    document: { addEventListener: () => {}, getElementById: () => null } };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('public/stack-shell.js'), ctx);
  const fns = {}, raw = {};
  const register = ctx.StackBlocks.register.bind(ctx.StackBlocks);
  // Desk ruling (E) (#1573): Forecast publishes the Credit lines on the view (stackSummary.credit) and the page reads them
  // there. This stand-in plays Forecast: it places the stubbed publication (ctx.Forecast.stackCreditLines, called as Forecast
  // calls it) on the selected view before the card reads it; with no stub, the view carries none.
  ctx.StackBlocks.register = (name, fn) => {
    raw[name] = fn;
    fns[name] = (el, c) => { publishCredit(c); return fn(el, c); };
    register(name, fns[name]);
  };
  vm.runInContext(creditSrc || read('public/stack-credit.js'), ctx);
  vm.runInContext(read('public/stack-sheet.js'), ctx);
  // A sheet opened directly reads the same view publication: the stand-in places it first, as for the card.
  if (ctx.StackSheet && typeof ctx.StackSheet.html === 'function') {
    const sheetHtml = ctx.StackSheet.html;
    ctx.StackSheet.html = (c, ...rest) => { publishCredit(c); return sheetHtml(c, ...rest); };
  }
  return { win: ctx, fns, raw };
}
function publishCredit(c) {
  const views = c && c.recommendation && Array.isArray(c.recommendation.payPeriodViews) ? c.recommendation.payPeriodViews : [];
  const view = views.find(v => v && v.start === c.selectedPeriodKey);
  if (!view) return;
  const F = c.Forecast || {};
  const pub = typeof F.cardPeriodMovements === 'function'
    ? F.cardPeriodMovements(c.plan, c.data && c.data.debts, c.data && c.data.meta && c.data.meta.asOf, { start: view.start, end: view.end },
      { liveOverlay: null }) : null;
  const credit = typeof F.stackCreditLines === 'function' ? F.stackCreditLines(pub, view.stackSummary ? view.stackSummary.bills : null) : null;
  view.stackSummary = { ...(view.stackSummary || {}), credit: credit || null };
}
const container = () => ({ innerHTML: '', addEventListener: () => {}, querySelector: () => null });
const text = html => html.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const fig = (amount, trust = 'calculated') => ({ amount, trust, reasons: [] });

// Invented lines: three spend cards and a HELOC, names and amounts made up for this test.
const LINES = [
  { id: 'travelvisa', label: 'Blue Visa', paid: fig(400), spent: fig(400), currentPurchaseRepayment: fig(300), net: fig(0), minimum: fig(25), minimumPaid: fig(25), postedPaymentSent: fig(400), toGo: fig(0),
    state: 'x', status: 'paid-back', minimumCovered: { value: true, trust: 'calculated', reasons: [] },
    transactions: [{ date: '2031-03-03', name: 'Corner Grocer', amount: 150, kind: 'purchase', payment: false, pending: false },
      { date: '2031-03-09', name: 'Payment thank you', amount: -400, kind: 'payment', payment: true, pending: false },
      { date: '2031-03-10', name: 'Pending Cafe', amount: 12.5, kind: 'purchase', payment: false, pending: true }] },
  { id: 'cashback', label: 'Green Card', paid: fig(100), spent: fig(260), currentPurchaseRepayment: fig(90), net: fig(160), minimum: fig(30), minimumPaid: fig(20), postedPaymentSent: fig(100), toGo: fig(160),
    state: 'x', status: 'to-go', minimumCovered: { value: false, trust: 'calculated', reasons: [] }, transactions: [] },
  { id: 'tdcc', label: 'Red Card', paid: fig(0), spent: fig(0), net: fig(0), minimum: fig(15), toGo: fig(null),
    state: 'x', status: 'upcoming', minimumCovered: { value: 'unknown', trust: 'unknown', reasons: ['x'] }, transactions: [] },
  { id: 'heloc', label: 'Line of credit', paid: null, spent: null, net: null, minimum: fig(210), toGo: fig(null),
    state: 'not-a-spend-card', status: null, minimumCovered: { value: 'unknown', trust: 'unavailable', reasons: [] }, transactions: [] },
];
const VIEW = {
  start: '2031-03-01', end: '2031-03-14',
  // The head's minimums come from the Credit totals, never from the waterfall's surplus.terms.credit (a different figure: it includes the HELOC's minimum).
  stackSummary: { bills: { amount: 1, trust: 'calculated' }, surplus: { amount: 10, terms: { credit: 999 }, trust: 'calculated' } },
  // A paid bill whose payment posted on another day, from another account, than planned (invented extra fields the
  // sheet must not read: Forecast publishes neither on the row).
  bills: [{ id: 'water', date: '2031-03-05', postedOn: '2031-03-07', paidFromLabel: 'Savings', label: 'Water', amount: 64, paidState: 'paid', payerLabel: 'Chequing' },
    { id: 'mort', date: '2031-03-12', label: 'Mortgage', amount: 1850, paidState: 'not-paid', payerLabel: 'Joint' }],
  householdBudget: [{ id: 'groceries', label: 'Groceries', spent: 310, planned: 500, remaining: 190, overspend: 0 },
    { id: 'fun', label: 'Fun', spent: 130, planned: 100, remaining: 0, overspend: 30 }],
};
// Forecast's billHistory (#1446) for the invented bills, newest first. Water's headline entry carries the paid actual
// (64), a different figure from nothing else on the row; an older one is unpublished; a future one is not history.
const HISTORY = {
  water: [
    { date: '2031-04-05', amount: 64, amountBasis: 'schedule', trust: 'calculated', paidState: 'not-paid' },
    { date: '2031-03-05', amount: 64, amountBasis: 'posted-actual', trust: 'calculated', paidState: 'paid', paidConfirmed: true },
    { date: '2031-02-05', amount: 61.5, amountBasis: 'posted-actual', trust: 'calculated', paidState: 'paid', paidConfirmed: true },
    { date: '2031-01-05', amount: null, amountBasis: 'schedule', trust: 'unavailable', paidState: 'not-paid' }],
  mort: [{ date: '2031-03-12', amount: 1850, amountBasis: 'schedule', trust: 'calculated', paidState: 'not-paid' }],
};
function context(totals, calls = []) {
  return {
    data: { debts: [], meta: { asOf: '2031-03-10' }, liveOverlay: null }, plan: {}, selectedPeriodKey: VIEW.start,
    recommendation: { payPeriodViews: [VIEW], billHistory: HISTORY },
    Forecast: {
      cardPeriodMovements: (...args) => { calls.push(args); return { invented: true }; },
      stackCreditLines: (pub, bills) => { calls.push(['lines', pub, bills]); return { lines: withTargets(LINES), totals }; },
    },
  };
}
// Forecast's published minimums over the same spend cards as paid: a sum, and how many are due and how many are covered.
const MINS = { currentSpent: { amount: 660, trust: 'calculated', reasons: [] }, currentRepaid: { amount: 390, trust: 'calculated', reasons: [] }, minimumsPaid: { amount: 77, trust: 'calculated', reasons: [] }, minimumsDue: { amount: 66, trust: 'calculated', reasons: [] }, minimumsDueCount: 4, minimumsCoveredCount: 3, minimumsCoveredTrust: 'calculated',
  // OD-052: the head reads these, Forecast's total paid back over its total target (the minimums above are not the head).
  paidBack: { amount: 120, trust: 'calculated', reasons: [] }, target: { amount: 345, trust: 'calculated', reasons: [] },
  targetCovered: { value: false, trust: 'calculated', reasons: [] } };
const TOTALS = {
  complete: { paid: 500, spent: 660, trust: 'calculated', completeness: 'complete', excluded: [], reasons: [], ...MINS },
  partial: { paid: 500, spent: 660, trust: 'calculated', completeness: 'partial', excluded: ['tdcc'], reasons: ['x'], ...MINS },
  partialNone: { paid: 500, spent: 660, trust: 'calculated', completeness: 'partial', excluded: [], reasons: ['x'], ...MINS },
  none: { paid: null, spent: null, trust: 'unknown', completeness: 'none', excluded: ['travelvisa', 'cashback', 'tdcc'], reasons: ['x'], ...MINS },
};
function card(totals) {
  const { fns } = load();
  const el = container();
  const calls = [];
  fns.credit(el, context(totals, calls));
  return { html: el.innerHTML, calls };
}

console.log('1. StackBlocks.barWidth');
{
  const { win } = load();
  const bw = win.StackBlocks.barWidth;
  ok([[null, 5], [5, null], [undefined, 5], ['3', 5], [NaN, 5], [5, Infinity], [3, 0], [3, -2], [0, 0]].every(([a, b]) => bw(a, b) === null),
    'null for an unpublished, non-numeric, zero or negative whole');
  ok(bw(1, 4) === 0.25 && bw(9, 4) === 1 && bw(-3, 4) === 0 && bw(0, 4) === 0, 'a ratio clamped to 0–1');
}

console.log('2. closed card: "paid back / spent this pay period" (OD-052)');
{
  const complete = card(TOTALS.complete);
  ok(/data-stack-credit-total/.test(complete.html) && text(complete.html).startsWith('Credit paid back / spent this pay period $390 / $660 Blue Visa'),
    'complete: the head reads "Credit", its subtitle and the published total paid back over the total target (not totals.paid, 500, nor the old paid-back / target, 120 / 345, nor the minimums, 77 / 66)', text(complete.html).slice(0, 60));
  ok(/stack-credit-bar/.test(complete.html), 'complete: the total bar is drawn');
  // The head is totals.paidBack / totals.target, whatever the spent total's completeness; when both are withheld, both sides show dashes.
  const partial = card(TOTALS.partial), none = card(TOTALS.none);
  for (const [label, c] of [['partial', partial], ["'none'", none]]) {
    ok(/data-stack-credit-total>/.test(c.html) && /stack-credit-bar" aria-hidden="true"><i style="width:59.1%">/.test(c.html) && !/\$500|\$120|\$345|\$77|\$66(?!0)/.test(c.html)
      && text(c.html).startsWith('Credit paid back / spent this pay period $390 / $660 Blue Visa'), `${label}: the total paid back over the total target, not a dash; the bar is the same ratio (390 of 660)`, text(c.html).slice(0, 70));
  }
  {
    const { fns } = load();
    const el = container();
    const ctx = context(TOTALS.none);
    ctx.recommendation = { payPeriodViews: [VIEW] };
    ctx.Forecast = { ...ctx.Forecast, stackCreditLines: () => ({ lines: withTargets(LINES), totals: { ...TOTALS.none, currentSpent: { amount: null, trust: 'unavailable', reasons: ['spent-unavailable'] }, currentRepaid: { amount: null, trust: 'unavailable', reasons: ['paid-unavailable'] }, paidBack: { amount: null, trust: 'unavailable', reasons: ['paid-unavailable'] }, target: { amount: null, trust: 'unavailable', reasons: ['minimum-unavailable'] }, targetCovered: { value: 'unknown', trust: 'unavailable', reasons: [] } } }) };
    fns.credit(el, ctx);
    ok(/data-stack-credit-total data-unpublished>— \/ —</.test(el.innerHTML) && text(el.innerHTML).startsWith('Credit paid back / spent this pay period — / — Blue Visa'),
      'both sides withheld: one unavailable paid/spent pair');
  }
  {
    const { fns } = load();
    const el = container();
    fns.credit(el, { ...context(TOTALS.complete), Forecast: { cardPeriodMovements: () => ({}) } });
    ok(el.innerHTML === '', 'with no Credit publication on the view (stackSummary.credit) the card renders nothing');
  }
  // Desk ruling (E): the real renderer (no stand-in) prints the selected view's published Credit lines and needs no
  // Forecast function: Forecast here has none.
  {
    const { raw } = load();
    const el = container();
    const c = context(TOTALS.complete);
    const view = { ...VIEW, stackSummary: { ...VIEW.stackSummary, credit: { lines: withTargets(LINES), totals: TOTALS.complete } } };
    raw.credit(el, { ...c, recommendation: { ...c.recommendation, payPeriodViews: [view] }, Forecast: {} });
    ok(text(el.innerHTML).startsWith('Credit paid back / spent this pay period $390 / $660 Blue Visa'),
      'the card prints the view\'s published Credit lines, calling no Forecast function', text(el.innerHTML).slice(0, 60));
  }
}

// The six states of a row's "X / minimum", as one function so the mutants below can run it against altered source.
// Invented lines: paid, spent, minimum and the published to-go and coverage; the page only picks and prints.
const fig6 = (id, label, paid, spent, min, toGo, status, cv, trusts = {}) => ({ id, label,
  paid: paid == null ? null : fig(paid, trusts.paid), spent: spent == null ? null : fig(spent, trusts.spent), net: fig(0),
  minimum: min == null ? { amount: null, trust: 'unavailable', reasons: [trusts.minReason || 'no-minimum-due-in-period'] } : fig(min, trusts.min),
  minimumPaid: min == null || cv === 'unknown' ? { amount: null, trust: 'unavailable', reasons: [trusts.minReason || 'minimum-paid-unavailable'] } : fig(min, trusts.min), toGo: fig(toGo, trusts.toGo), state: 'x', status,
  minimumCovered: { value: cv, trust: cv === 'unknown' ? 'unknown' : (trusts.cv || 'calculated'), reasons: [] }, transactions: [] });
const STATES = [
  fig6('over', 'Overpaid Card', 250, 90, 50, 0, 'paid-back', true),                  // 1 paid the minimum or more: green, ✓
  fig6('short', 'Short Card', 100, 100, 170, 0, 'paid-back', false),                  // 2 paid, below the minimum: plain
  { ...fig6('red', 'Red Card', 100, 260, 25, 175, 'to-go', false), target: { amount: 260, trust: 'calculated', reasons: [], newCharges: 260, minimum: 25, overLimitBy: 0 } }, // 3 behind its target: Paid back / target, plain (OD-033: never a red net)
  fig6('nothing', 'Quiet Card', 0, 0, 100, 0, 'paid-back', false),                     // 4 nothing spent or paid: $0 / $min, plain, no ✓ (the check is not covered)
  fig6('nomin', 'Free Card', 5, 5, null, 0, 'paid-back', 'unknown'),                  // 5 no minimum due: X alone, no ✓
  fig6('nopub', 'Dark Card', null, null, 50, null, null, 'unknown'),                      // 6 paid / spent unpublished: "— / $min"
  fig6('unk', 'Unknown Card', 100, 100, 50, 0, 'paid-back', 'unknown'),               // unknown coverage: no green, no ✓
  fig6('soonest', 'Upcoming Card', 20, 20, 40, 0, 'upcoming', true),                  // a future period: no colour, no ✓
  fig6('weak1', 'Weak Card', 100, 100, 50, 0, 'paid-back', true, { cv: 'unavailable' }),  // covered true on trust 'unavailable': no green, no ✓
  fig6('weak2', 'Odd Card', 100, 100, 50, 0, 'paid-back', true, { cv: 'unknown' }),       // covered true on an unrecognised trust word: no green, no ✓
  fig6('minoff', 'Hidden Card', 100, 100, null, 0, 'paid-back', 'unknown', { minReason: 'bills-split-unavailable' }), // the minimum is withheld, not "not due": "$100 / —", never reassurance
  { ...fig6('redcov', 'Covered Red Card', 100, 260, 25, 175, 'to-go', true), target: { amount: 260, trust: 'calculated', reasons: [], newCharges: 260, minimum: 25, overLimitBy: 0 } }, // the minimum covered, the target not: the ✓, plain ink (Neon REPORT 4)
  fig6('nothingcov', 'Odd Quiet Card', 0, 0, 100, 0, 'paid-back', true),               // a published covered check with nothing spent or paid: the ✓ shows (it is the check), the ink stays plain
  fig6('zero', 'Zero Card', 100, 100, 0, 0, 'paid-back', true),                         // a published $0 minimum is nothing owed: X alone, no ✓, like "not due"
  { ...fig6('weaktgt', 'Weak Target Card', 100, 100, 50, 0, 'paid-back', false), targetCovered: { value: true, trust: 'unavailable', reasons: [] },
    currentPurchaseRepayment: fig(100, 'unavailable') }, // targetCovered true and repaid 100 of spent 100, but the repayment is on trust unavailable: no green (#2281 b)
  { ...fig6('pend', 'Pending Pay Card', 150, 120, 25, 0, 'paid-back', true), target: { amount: 120, trust: 'calculated', reasons: [], newCharges: 120, minimum: 25, overLimitBy: 0 },
    paidToward: { amount: 100, trust: 'calculated', reasons: [] } }, // 50 of the 150 paid is pending: Paid back is the posted 100, plain (100 < 120)
  // The defect Dale's live screenshot showed on e4c7b1a3 (lead, 2026-11-24): charges equal to the target and nothing paid yet
  // read a red "−$X / $X" (the screenshot's figure is not recorded here; the 80 below is invented). Under OD-033 the left
  // side is paid back only: "$0 / $80", plain, no minus.
  { ...fig6('charged', 'Charged Card', 0, 80, 25, 80, 'to-go', false), target: { amount: 80, trust: 'calculated', reasons: [], newCharges: 80, minimum: 25, overLimitBy: 0 } },
];
function states(creditSrc) {
  const { fns, win } = load(creditSrc);
  const ctx = context(TOTALS.complete);
  ctx.Forecast = { ...ctx.Forecast, stackCreditLines: () => ({ lines: withTargets(STATES), totals: TOTALS.complete }) };
  const el = container();
  fns.credit(el, ctx);
  const rows = el.innerHTML.split('<li>').slice(1);
  const fig = r => (/<span class="stack-credit-fig stack-n">([\s\S]*?)<\/span><svg/.exec(r) || [])[1] || '';
  const out = {};
  out.over = text(rows[0]) === 'Overpaid Card $250 / $90' && /stack-credit-x is-good"[^>]*>\$250</.test(rows[0]) && !/stack-credit-tick/.test(rows[0]);
  out.short = text(rows[1]) === 'Short Card $100 / $100' && /stack-credit-x is-good"/.test(rows[1]) && !/is-bad|is-on/.test(rows[1]);
  out.red = text(rows[2]) === 'Red Card $100 / $260' && !/is-good|is-bad|is-on/.test(rows[2]);
  out.nothing = text(rows[3]) === 'Quiet Card Minimum $100' && !/is-good|is-bad|is-on/.test(rows[3]);
  out.nomin = text(rows[4]) === 'Free Card $5 / $5' && /stack-credit-x is-good"/.test(rows[4]) && !/is-on/.test(rows[4]);
  out.nopub = text(rows[5]) === 'Dark Card — / —' && !/is-good|is-bad|is-on/.test(rows[5]);
  out.unk = text(rows[6]) === 'Unknown Card $100 / $100' && /stack-credit-x is-good"/.test(rows[6]) && !/is-on/.test(rows[6]);
  out.soonest = text(rows[7]) === 'Upcoming Card $20 / $20' && !/is-good|is-bad/.test(rows[7]) && !/stack-credit-tick/.test(rows[7]);
  out.weak = text(rows[8]) === 'Weak Card $100 / $100' && text(rows[9]) === 'Odd Card $100 / $100' && !/is-on/.test(rows[8] + rows[9]);
  out.weakTarget = text(rows[14]) === 'Weak Target Card $100 / $100' && !/is-good|is-on/.test(rows[14]);
  out.pend = text(rows[15]) === 'Pending Pay Card $100 / $120' && !/is-good/.test(rows[15]);
  out.charged = text(rows[16]) === 'Charged Card $0 / $80' && !/is-good|is-bad|is-on|−|\u2212/.test(rows[16])
    && /aria-label="Paid back \$0"/.test(rows[16]);
  out.redcov = text(rows[11]) === 'Covered Red Card $100 / $260' && !/is-good|is-bad/.test(rows[11]) && !/stack-credit-tick/.test(rows[11]);
  out.nothingcov = text(rows[12]) === 'Odd Quiet Card Minimum $100' && !/is-good|is-bad/.test(rows[12]) && !/stack-credit-tick/.test(rows[12]);
  out.zero = text(rows[13]) === 'Zero Card $100 / $100' && !/is-on/.test(rows[13]) && !/Minimum|✓/.test(text(win.StackSheet.html(ctx, 'card:zero')));
  out.minoff = text(rows[10]) === 'Hidden Card $100 / $100' && /stack-credit-x is-good"/.test(rows[10]) && !/is-on/.test(rows[10]); // the row no longer reads the minimum, so a withheld minimum leaves it unchanged (the sheet's Minimum dash is checked below)
  const details = id => text(win.StackSheet.html(ctx, 'card:' + id));
  out.sheetChecks = STATES.every(line => !details(line.id).includes('✓'));
  out.sheetMinoff = details('minoff').includes('Spent $100 Paid back $100 Still owing $0');
  out.sheetOver = details('over').includes('Spent $90 Paid back $250 Still owing —');
  out.sheetRed = details('red').includes('Spent $260 Paid back $100 Still owing $160');
  return out;
}

console.log('2b. the head: total paid back / total target from Forecast\'s totals, a bar of the same ratio (OD-052, BUILD 7)');
{
  // A probe as Forecast would publish it: three cards and the HELOC paid back 300 in all against targets of 470 in all,
  // with minimums (77 paid / 66 due) that are a different measure and must not reach the head.
  const fig2 = (amount, trust = 'calculated', reasons = []) => ({ amount, trust, reasons });
  // #2281 (b): the head reads the current-spending totals (repaid 210 of spent 350, worked by hand). The old paidBack / target
  // (300 / 470) stay on the probe as controls: the head must not print them.
  const probe = { ...TOTALS.complete, paid: 500, paidBack: fig2(300), target: fig2(470), currentRepaid: fig2(210), currentSpent: fig2(350),
    targetCovered: { value: false, trust: 'calculated', reasons: [] } };
  // Lines with no upcoming status (a current period), for the green checks.
  const CURRENT = LINES.map(line => (line.status === 'upcoming' ? { ...line, status: 'to-go' } : line));
  const headOf = (creditSrc, totals, lines) => {
    const { fns } = load(creditSrc);
    const el = container();
    const ctx = context(totals);
    if (lines) ctx.Forecast = { ...ctx.Forecast, stackCreditLines: () => ({ lines: withTargets(lines), totals }) };
    fns.credit(el, ctx);
    return el.innerHTML;
  };
  const head = html => html.split('<div class="stack-credit-exp"')[0];
  const html = headOf(undefined, probe);
  ok(text(html).startsWith('Credit paid back / spent this pay period $210 / $350 Blue Visa') && /stack-credit-bar" aria-hidden="true"><i style="width:60\.0%">/.test(html),
    'repaid $210 over spent $350: the head prints both and the bar is the same ratio', text(html).slice(0, 60) + ' ' + (html.match(/width:[\d.]+%/) || [])[0]);
  ok(!/stack-credit-sub/.test(html) && /<span class="stack-credit-sr">paid back \/ spent this pay period<\/span>/.test(html)
    && /\.stack-credit-sr \{ position: absolute; width: 1px; height: 1px;[^}]*clip: rect\(0 0 0 0\)/.test(fs.readFileSync(path.join(__dirname, '..', 'public', 'stack-credit.css'), 'utf8')),
    'no visible grey subtitle under Credit (Dale, 2026-11-20); the words stay as screen-reader-only text, really hidden');
  ok(!/999|\$77|\$66|\$300|\$470/.test(head(html)), 'the head reads neither the waterfall\'s Credit line, the minimums, nor the old paid back / target (different measures)');
  ok(!/is-good/.test(head(html)), 'not all current spending repaid: plain ink');
  const covered = { ...probe, currentRepaid: fig2(350) };
  const green = headOf(undefined, covered, CURRENT);
  ok(/data-stack-credit-total><span class="stack-credit-x is-good">\$350<\/span>/.test(green) && /width:100\.0%/.test(head(green)),
    'repaid has reached the spent total on current trust: the paid side is green and the bar full');
  ok(!/is-good/.test(head(headOf(undefined, covered))), 'the same totals in an upcoming period: no green');
  ok(!/is-good/.test(head(headOf(undefined, { ...covered, currentRepaid: fig2(350, 'unavailable') }, CURRENT))),
    'covered on trust unavailable: no green');
  // The partial head's subtotal (Dot's FINISH #2307 7636657465): printed only when both head sides are withheld, as a pair with the visible
  // note naming the included cards by their listed labels; never green, never a bar fill; the complete head ignores a stray subtotal.
  const sub = { ids: ['travelvisa'], spent: fig2(100), repaid: fig2(100) };
  const none = { ...probe, currentRepaid: fig2(null, 'unavailable'), currentSpent: fig2(null, 'unavailable') };
  const partialHtml = headOf(undefined, { ...none, currentSubtotal: sub }, CURRENT);
  ok(!head(partialHtml).includes('Blue Visa') && head(partialHtml).includes('<small>Subtotal</small>')
    && /\$100<\/span><i> \/ \$100/.test(head(partialHtml))
    && partialHtml.split('<div class="stack-credit-exp"')[1].includes('Subtotal for Blue Visa'),
    'the subtotal pair is marked on the closed head; its membership is inside the expansion');
  ok(!/is-good/.test(head(partialHtml)) && /width:0%/.test(head(partialHtml)), 'a fully repaid subtotal is never green and draws no bar');
  ok(!/data-stack-credit-subtotal/.test(head(headOf(undefined, { ...probe, currentSubtotal: sub }, CURRENT))), 'a complete head ignores a stray subtotal');
  ok(!/data-stack-credit-subtotal/.test(head(headOf(undefined, { ...none, currentSubtotal: { ...sub, ids: ['gone'] } }, CURRENT))) && /—/.test(head(headOf(undefined, { ...none, currentSubtotal: { ...sub, ids: ['gone'] } }, CURRENT))),
    'a subtotal naming a card that is not listed prints the dash and no note');
  // One card overpaid, another short: the sum reaches the target but Forecast does not publish it covered, so no green.
  // CONTROL (the old assertion's inputs, kept): the old paid back / target / covered flag no longer reach the head at all.
  const oldOnly = headOf(undefined, { ...probe, paidBack: fig2(900), targetCovered: { value: true, trust: 'calculated', reasons: [] } }, CURRENT);
  ok(text(oldOnly).startsWith('Credit paid back / spent this pay period $210 / $350') && !/is-good|\$900/.test(head(oldOnly)),
    'a published old paid back of 900 with targetCovered true moves nothing on the head: no $900, no green');
  // Forecast caps repaid at spent, so a larger repaid is not published; if one arrived, the head still prints it uncapped and clamps the bar.
  const overpaid = headOf(undefined, { ...probe, currentRepaid: fig2(900) }, CURRENT);
  ok(text(overpaid).startsWith('Credit paid back / spent this pay period $900 / $350') && /width:100\.0%/.test(head(overpaid)),
    'a repaid total above spent prints in full (uncapped) and the bar clamps full');
  const nothing = headOf(undefined, { ...probe, currentRepaid: fig2(0), currentSpent: fig2(0) });
  ok(/\/ \$0/.test(text(head(nothing))) && /stack-credit-bar" aria-hidden="true"><i style="width:0%">/.test(nothing),
    'nothing to pay back: "$0 / $0" and an empty track (no ratio of zero)');
  const off = headOf(undefined, { ...probe, currentSpent: fig2(null, 'unavailable', ['spent-unavailable']) });
  ok(text(off).startsWith('Credit paid back / spent this pay period $210 / — Blue Visa') && /stack-credit-bar" aria-hidden="true"><i style="width:0%">/.test(off),
    'a withheld spent total: "$210 / —" and an empty track, never a guessed figure');
  const zero = headOf(undefined, { ...probe, currentRepaid: fig2(0) });
  ok(text(zero).startsWith('Credit paid back / spent this pay period $0 / $350 Blue Visa'), 'nothing repaid: "$0 / $350", never a dash');
  const soft = headOf(undefined, { ...probe, currentRepaid: fig2(210, 'estimated') });
  ok(/data-stack-credit-total><span class="stack-credit-x">\$210<\/span>/.test(soft) && !/stack-est/.test(head(soft)),
    'an estimated paid back prints in normal type (OD-034)');
  const cannotSee = headOf(undefined, { ...probe, currentRepaid: fig2(null, 'unavailable', ['paid-unavailable']) });
  ok(text(cannotSee).startsWith('Credit paid back / spent this pay period — / $350 Blue Visa') && !/\$0/.test(text(head(cannotSee))),
    'a withheld paid back total: a dash over the published target, never a $0');
  const legacy = headOf(undefined, (({ currentRepaid, ...rest }) => rest)(probe));
  ok(text(legacy).startsWith('Credit paid back / spent this pay period — / $350'), 'no published currentRepaid: a dash on the paid side, never a guess');
  // Mutants: restoring the old head (paid toward the minimums over the minimums due), and a page-side sum of the rows.
  const src = read('public/stack-credit.js');
  const overMinimums = src.replace("const pb = t.currentRepaid && typeof t.currentRepaid === 'object' ? t.currentRepaid : null;", "const pb = t.minimumsPaid;")
    .replace("const tg = t.currentSpent && typeof t.currentSpent === 'object' ? t.currentSpent : null;", 'const tg = t.minimumsDue;');
  // MUTANT (the part (a)-era head, kept as a control): a head read from the old paid back over target is caught.
  const oldHead = src.replace("const pb = t.currentRepaid && typeof t.currentRepaid === 'object' ? t.currentRepaid : null;", "const pb = t.paidBack;")
    .replace("const tg = t.currentSpent && typeof t.currentSpent === 'object' ? t.currentSpent : null;", 'const tg = t.target;');
  ok(oldHead !== src && text(headOf(oldHead, probe)).startsWith('Credit paid back / spent this pay period $300 / $470') && !text(html).startsWith('Credit paid back / spent this pay period $300'),
    'MUTANT: a head restored to the old paid back over target is caught');
  ok(overMinimums !== src && text(headOf(overMinimums, probe)).startsWith('Credit paid back / spent this pay period $77 / $66') && !text(html).startsWith('Credit paid back / spent this pay period $77'),
    'MUTANT: a head restored to paid over the minimums due is caught');
  const pageSum = src.replace("const paid = pb && num(pb.amount) ? pb.amount : null;",
    'const paid = reading.lines.reduce((s, l) => s + (l.currentPurchaseRepayment && num(l.currentPurchaseRepayment.amount) ? l.currentPurchaseRepayment.amount : 0), 0);');
  const withheld = { ...probe, currentRepaid: fig2(null, 'unavailable', ['paid-unavailable']) };
  ok(pageSum !== src && !/— \//.test(text(head(headOf(pageSum, withheld)))) && /— \//.test(text(head(headOf(undefined, withheld)))),
    'MUTANT: a head that sums the rows on the page prints a partial sum where Forecast withholds the total (the real head prints a dash)');
}

// The activity pair and the unpaid obligation may differ for an old-debt payment.
{
  const { fns, win } = load();
  const el = container();
  const totals = { ...TOTALS.complete, currentRepaid: fig(150), currentSpent: fig(200) };
  for (const owing of [50, 200]) {
    const ctx = context(totals);
    const line = { ...LINES[0], spent: fig(200), currentPurchaseRepayment: fig(150), currentPurchaseRemainder: fig(owing),
      minimum: fig(25), minimumPaid: fig(25), minimumCovered: { value: true, trust: 'calculated', reasons: [] } };
    ctx.Forecast.stackCreditLines = () => ({ lines: [line], totals });
    fns.credit(el, ctx);
    const head = el.innerHTML.split('<div class="stack-credit-exp"')[0];
    ok(text(head).includes('$150 / $200') && !text(head).includes('Blue Visa'),
      'the closed head prints the dated payment once, independently of the satisfied minimum');
    ok(text(win.StackSheet.html(ctx, 'card:travelvisa')).includes('Spent $200 Paid back $150 Still owing $' + owing + ' Transactions'),
      'the sheet reads the published amount still owed, including an allocation entirely to prior debt');
  }
}

// A known zero subtotal from only quiet cards cannot represent a missing card.
{
  const { fns, win } = load();
  const el = container();
  const ctx = context(TOTALS.none);
  const totals = { ...TOTALS.none, currentRepaid: fig(null, 'unavailable'), currentSpent: fig(null, 'unavailable'),
    currentSubtotal: { ids: ['tdcc'], spent: fig(0), repaid: fig(0) } };
  const issues = [
    { date: '2031-03-08', amount: 31, reason: 'card-payment-destination-conflict' },
    { date: '2031-03-09', amount: -15 },
    { date: '2031-03-10', amount: 99, silentDestination: true },
  ];
  ctx.Forecast.stackCreditLines = () => ({ lines: withTargets(LINES), totals, unconfirmedPayments: issues });
  fns.credit(el, ctx);
  const [head, expansion] = el.innerHTML.split('<div class="stack-credit-exp"');
  ok(head.includes('aria-expanded="false"') && head.includes('— / —') && !/\$0|Blue Visa|Unconfirmed payments/.test(text(head)),
    'quiet subtotal never masquerades as an all-card zero or exposes the open details on the head');
  ok(expansion.startsWith(' inert') && expansion.includes('Some repayments are unknown'),
    'the closed expansion retains the scope of the unknowns');
  ok((expansion.match(/data-stack-unconfirmed-payments/g) || []).length === 1
    && text(expansion).includes('Mar 8 · Conflicting card destinations $31')
    && text(expansion).includes('Mar 9 · Reversal, card unidentified −$15') && !text(expansion).includes('$99'),
    'one disclosure retains dated conflicting charges and reversals, excluding a silent unassigned debit');
  ok(!win.StackSheet.html(ctx, 'card:travelvisa').includes('Unconfirmed payments'),
    'a shared conflict is never attributed to an individual card');
}

console.log('3a. X has an accessible name, so colour is not the only signal (in-house reviewer on #1481)');
{
  const { fns, win } = load();
  const ctx = context(TOTALS.complete);
  ctx.Forecast = { ...ctx.Forecast, stackCreditLines: () => ({ lines: withTargets(STATES.concat([fig6('softred', 'Soft Owed', 100, 260, 25, 160, 'to-go', false, { toGo: 'estimated' })])), totals: TOTALS.complete }) };
  const el = container();
  fns.credit(el, ctx);
  const rows = el.innerHTML.split('<li>').slice(1);
  const name = r => (/stack-credit-x[^"]*"( role="img" aria-label="([^"]*)")?/.exec(r) || [])[2];
  ok(name(rows[0]) === 'Paid back $250' && name(rows[1]) === 'Paid back $100', 'X is named "Paid back $X" (OD-033)', [rows[0], rows[1]].map(name).join(' | '));
  // Owner, 2026-12-10: a card whose period spending is proved zero has no pair; its right side is its published minimum.
  ok(name(rows[3]) === undefined && /stack-credit-mn[^>]*>Minimum \$100</.test(rows[3]) && !/stack-credit-x/.test(rows[3]),
    'a proved-zero card (Quiet Card) names no paid back figure: it shows "Minimum $100"', rows[3]);
  ok(name(rows[2]) === 'Paid back $100', 'a card behind its target is named the same way: no "Owes" (the left side is never a net)', name(rows[2]));
  ok(name(rows[17]) === 'Paid back $100', 'an estimated X is named exactly as a calculated one (no ", estimated")', name(rows[17]));
  ok(name(rows[5]) === undefined && /aria-label="not available"/.test(rows[5]), 'an unpublished X has no amount name; its dash is named "not available"');
  const sheet = win.StackSheet.html(ctx, 'card:red');
  ok(text(sheet).includes('Paid back $100 Still owing $160'), 'the sheet gives the payment and outstanding amount explicit text labels');
}

console.log('3. paid/spent row states and compact sheets');
{
  const r = states();
  const names = {
    over: 'a published overpayment prints against spending; no minimum check appears',
    short: 'matched paid and spent qualify independently of a larger minimum',
    red: 'behind its target: "$100 / $260", the posted paid back (never the red net), plain ink, no ✓',
    nothing: 'proved-zero spending (owner, 2026-12-10): no pair; the right side is "Minimum $100", no ✓ (its check is not covered)',
    nomin: 'with no minimum due the published paid/spent pair remains',
    nopub: 'with neither figure published both sides stay unknown',
    unk: 'unknown minimum coverage never supplies a check',
    soonest: 'upcoming progress never shows as covered',
    redcov: 'meeting the minimum does not make all purchases repaid',
    nothingcov: 'a quiet card shows the minimum without declaring the spending paid',
    sheetChecks: 'the sheet never turns a minimum check into a period repayment mark',
    zero: 'a zero minimum does not replace observed activity on the sheet',
    weak: 'an untrusted minimum check grants no visible coverage mark',
    weakTarget: 'targetCovered on trust unavailable is no check: no green',
    pend: 'a pending payment is not paid back (Grok Bot condition 1): "$100 / $120" from the posted paidToward, plain',
    charged: 'charges equal to the target and nothing paid yet (the defect on Dale\'s live screenshot; invented 80): "$0 / $80", plain, no minus, no red, named "Paid back $0"',
    minoff: 'a withheld minimum leaves independently supported activity visible',
    sheetMinoff: 'a spend-card sheet keeps its own known figures when its minimum is unknown',
    sheetOver: 'a missing published remainder stays unknown even when payment exceeds spending',
    sheetRed: 'the sheet names the three published figures directly',
  };
  for (const key of Object.keys(names)) ok(r[key] === true, names[key], key);
  const html = card(TOTALS.complete).html;
  const rows = html.split('<li>').slice(1).map(text);
  ok(rows.length === 4, 'one row per published line', String(rows.length));
  ok(rows[0] === 'Blue Visa $300 / $400' && rows[1] === 'Green Card $90 / $260'
    && rows[2] === 'Red Card Minimum $15' && rows[3] === 'Line of credit — / $210', 'the four invented lines read as designed', rows.join(' | '));
  ok(/data-stack-sheet="card:cashback"/.test(html) && (html.match(/data-stack-sheet="card:/g) || []).length === 4, 'every row opens the sheet');
  ok(!/stack-credit-tick|aria-label="Minimum|✓/.test(html), 'no check mark, filled or empty, on any row (owner, Dale, 2026-12-02: each row is the name and paid / total only)');
  ok(!/Paid back|to go|not yet|covered ✓|Owes/.test(text(html)), 'no printed words on the rows but the existing "Minimum" (B5 ruling, 2026-12-10): no "Paid back", "$X to go", "Owes" or "covered ✓ / not yet"');
  ok(!/stack-credit-status|stack-credit-pill/.test(html), 'the old status column and pill are gone');
}

console.log('3b. an estimated field draws plain (owner decision, Dale, 2026-11-23: no estimate styling)');
{
  const { fns } = load();
  const MORE = [
    fig6('softx', 'Soft Paid', 100, 100, 50, 0, 'paid-back', true, { paid: 'estimated' }),
    fig6('softmin', 'Soft Minimum', 100, 100, 50, 0, 'paid-back', true, { min: 'estimated' }),
    fig6('softcv', 'Soft Check', 100, 100, 50, 0, 'paid-back', true, { cv: 'estimated' }),
    fig6('softred', 'Soft Owed', 100, 260, 25, 160, 'to-go', false, { toGo: 'estimated' }),
  ];
  const ctx = context(TOTALS.complete);
  ctx.Forecast = { ...ctx.Forecast, stackCreditLines: () => ({ lines: withTargets(MORE), totals: TOTALS.complete }) };
  const el = container();
  fns.credit(el, ctx);
  const rows = el.innerHTML.split('<li>').slice(1);
  ok(/stack-credit-x is-good"[^>]*>\$100</.test(rows[0]) && /<i class="stack-credit-of"[^>]*> \/ \$100<\/i>/.test(rows[0]), 'an estimated paid: X and "/ spent" plain');
  ok(/stack-credit-x is-good"[^>]*>\$100</.test(rows[1]) && /<i class="stack-credit-of"[^>]*> \/ \$100<\/i>/.test(rows[1]), 'an estimated minimum: the row does not read it; "/ spent" plain');
  ok(!/stack-credit-tick/.test(rows[2]) && /stack-credit-x is-good"[^>]*>\$100</.test(rows[2]), 'an estimated coverage check draws no check mark on the row');
  ok(/stack-credit-x[^"]*"[^>]*>\$100</.test(rows[3]) && !/is-bad|−/.test(rows[3]), 'an estimated toGo moves nothing: the row reads Paid back, plain, never a red net');
  ok(!/stack-est/.test(el.innerHTML), 'no estimate class on any row');
  const { win } = load();
  const sheet = win.StackSheet.html(ctx, 'card:softmin');
  const sheetCv = win.StackSheet.html(ctx, 'card:softcv');
  for (const html of [sheet, sheetCv]) {
    ok(text(html).includes('Spent $100 Paid back $100 Still owing $0') && !/✓|stack-est/.test(html),
      'a soft minimum or check does not change the posted progress on the sheet');
  }
}

console.log('4. no ratio text');
{
  const html = card(TOTALS.complete).html;
  ok(!/%|\b0\.\d|ratio/i.test(text(html)), 'no percent, decimal ratio or ratio word in the text');
  const widths = [...html.matchAll(/width:([\d.]+)%/g)].map(m => m[1]);
  ok(widths.join() === '59.1', 'bar widths appear only as style widths (the head bar: Forecast\'s total repaid over its total spent, 390 of 660)', widths.join());
  ok((html.match(/%/g) || []).length === widths.length, 'every % in the markup is a bar width');
}

console.log('5. the sheet');
{
  const { win } = load();
  const ctx = context(TOTALS.complete);
  const visa = text(win.StackSheet.html(ctx, 'card:travelvisa'));
  ok(visa === 'Credit · Mar 1 – 14 Blue Visa Spent $400 Paid back $300 Still owing $100'
    + ' Transactions Mar 3 Corner Grocer $150 Mar 9 Payment thank you Card-side receipt +$400'
    + ' Mar 10 Pending Cafe $12.50', 'card sheet', visa);
  const tx = win.StackSheet.html(ctx, 'card:travelvisa');
  ok(/class="is-pay"><span class="stack-sheet-txd">Mar 9/.test(tx) && /class=" is-pending"/.test(tx), 'a payment row is marked bold and a pending row dimmed');
  // A pending row also carries a hollow dot named "pending" (no printed word, rule B5); a posted row never does
  // (lead ruling, ATLAS LEAD 12, 2026-11-22, on Dale's walk: four pending rows dimmed alike read as plain grey text).
  const DOT = '<span class="stack-sheet-txp" role="img" aria-label="pending"></span>';
  const rowsOf = html => (html.match(/<li class="[^"]*">.*?<\/li>/g) || []);
  const issuerOnly = context(TOTALS.complete);
  const issuerPayment = { date: '2031-03-09', name: 'PAYMENT – THANK YOU', amount: -43, kind: 'payment', payment: true, pending: false };
  const issuerLine = { ...LINES[0], paidToward: fig(0), currentPurchaseRepayment: fig(0), minimumCovered: { value: false, trust: 'estimated' },
    transactions: [issuerPayment, { ...issuerPayment, name: 'Debit adjustment', amount: 11 },
      { ...issuerPayment, name: 'Processing', pending: true },
      { ...issuerPayment, name: 'Shop return', kind: 'refund', payment: false }] };
  issuerOnly.Forecast.stackCreditLines = () => ({ lines: withTargets([issuerLine]), totals: TOTALS.complete });
  const issuerSheet = win.StackSheet.html(issuerOnly, 'card:travelvisa');
  ok(text(issuerSheet).includes('Paid back $0') && rowsOf(issuerSheet).map(text).join('\n') === [
    'Mar 9 PAYMENT – THANK YOU Card-side receipt +$43',
    'Mar 9 Debit adjustment Card-side entry $11',
    'Mar 9 Processing Card-side entry +$43',
    'Mar 9 Shop return −$43',
  ].join('\n'), 'the card-side receipt is identified beside zero Paid back; a debit, pending payment and refund keep their own meanings');
  const pendingRows = rows => rows.filter(r => /^<li class="[^"]*is-pending/.test(r));
  const txRows = rowsOf(tx.slice(tx.indexOf('stack-sheet-tx"')));
  ok(txRows.length === 3 && pendingRows(txRows).length === 1 && pendingRows(txRows).every(r => r.includes(DOT))
    && txRows.filter(r => !/is-pending/.test(r)).every(r => !r.includes('stack-sheet-txp') && !/aria-label="pending"/.test(r)),
  'the pending row carries the hollow dot named "pending"; the posted rows carry none', JSON.stringify(txRows));
  ok(!/pending/i.test(text(tx).replace('Pending Cafe', '')),
    'no word "pending" is printed: the name is only the dot\'s accessible name');
  // All pending: nothing posted to compare against, so each row must carry the marker on its own.
  const saved = LINES[0].transactions;
  LINES[0].transactions = [{ date: '2031-03-10', name: 'Shop A', amount: 22.5, kind: 'purchase', payment: false, pending: true },
    { date: '2031-03-10', name: 'Shop B', amount: 230, kind: 'purchase', payment: false, pending: true },
    { date: '2031-03-10', name: 'Card transaction', amount: -230, kind: 'refund', payment: false, pending: true },
    { date: '2031-03-10', name: 'Shop B', amount: 230, kind: 'purchase', payment: false, pending: true }];
  try {
    const all = win.StackSheet.html(context(TOTALS.complete), 'card:travelvisa');
    const rows = rowsOf(all.slice(all.indexOf('stack-sheet-tx"')));
    ok(rows.length === 4 && rows.every(r => /^<li class="[^"]*is-pending/.test(r) && r.split(DOT).length === 2),
      'every row pending: every row is dimmed and carries exactly one dot named "pending"', JSON.stringify(rows));
    ok(text(all).includes('Spent $400 Paid back $300 Still owing $100'), 'the marker moves no figure: Paid back and Spent this pay period print as before');
  } finally { LINES[0].transactions = saved; }
  // MUTANT: a sheet that drops the dot leaves an all-pending list unmarked, which the checks above reject.
  const src = read('public/stack-credit.js');
  ok(src.includes('${t.pending ? PENDING_DOT : \'\'}'), 'the mutant targets the pending-dot rule');
  const { win: mwin } = load(src.replace('${t.pending ? PENDING_DOT : \'\'}', ''));
  ok(!mwin.StackSheet.html(ctx, 'card:travelvisa').includes(DOT), 'MUTANT: without the dot rule no pending row is marked (the checks above fail on it)');
  ok(!/estimated|calculated|verified|≈|stack-sheet-bar|stack-credit-pill/.test(visa + tx.replace(/class="[^"]*"/g, '')), 'no tag printed, no bar or pill in the sheet');
  const heloc = text(win.StackSheet.html(ctx, 'card:heloc'));
  ok(heloc === 'Credit · Mar 1 – 14 Line of credit Minimum $210 Paid back — Still owing —', 'HELOC shows the published minimum; unknown payment and remainder stay unknown', heloc);
  const green = text(win.StackSheet.html(ctx, 'card:cashback'));
  ok(green === 'Credit · Mar 1 – 14 Green Card Spent $260 Paid back $90 Still owing $170 Transactions', 'ordinary card retains its three distinct amounts and the dated list', green);
  const red = text(win.StackSheet.html(ctx, 'card:tdcc'));
  ok(red === 'Credit · Mar 1 – 14 Red Card Minimum $15 Paid back — Still owing — Transactions', 'quiet card retains its minimum without inventing a payment', red);
  const water = text(win.StackSheet.html(ctx, 'bill:water@2031-03-05'));
  // Water is paid on a different date (Mar 7) from a different account (Savings) than scheduled (Mar 5, Chequing).
  ok(water === 'Bill · Mar 1 – 14 Water $64 ✓ Feb 5 $62 ✓ Jan 5 —' && !/Mar 5|Chequing|Mar 7|Savings|Due|Comes out|Apr 5/.test(water),
    'paid bill sheet: the amount and the check, then its earlier occurrences (date, amount or a dash, ✓ when paid); no planned or observed date and account, no future occurrence', water);
  const waterHtml = win.StackSheet.html(ctx, 'bill:water@2031-03-05'), mortHtml = win.StackSheet.html(ctx, 'mortgage:mort@2031-03-12');
  ok(waterHtml.includes('<span class="stack-sheet-check" role="img" aria-label="Paid">✓</span>') && !/Paid|Not paid/.test(text(waterHtml)),
    'a paid bill sheet shows the check (accessible name Paid) and no status word');
  ok(!mortHtml.includes('stack-sheet-check') && !mortHtml.includes('stack-sheet-togo') && !/Paid/.test(text(mortHtml)), 'an unpaid bill sheet shows no mark and no word');
  ok(text(win.StackSheet.html(ctx, 'mortgage:mort@2031-03-12')) === 'Mortgage · Mar 1 – 14 Mortgage $1,850 Mar 12 Joint', 'mortgage sheet');
  ok(text(win.StackSheet.html(ctx, 'budget:groceries')) === 'Budget · Mar 1 – 14 Groceries $310 / $500 Left $190', 'budget sheet');
  ok(text(win.StackSheet.html(ctx, 'budget:fun')) === 'Budget · Mar 1 – 14 Fun $130 / $100 Over $30', 'overspent budget sheet');
  ok(win.StackSheet.html(ctx, 'bill:water@2031-03-06') === null && win.StackSheet.html(ctx, 'card:nope') === null, 'an unknown key opens nothing');
  const bare = { ...ctx, Forecast: { cardPeriodMovements: () => ({}) } };
  ok(win.StackSheet.html(bare, 'card:travelvisa') === null, 'without Forecast.stackCreditLines nothing is read');
  const { win: w2 } = load();
  const states2 = context(TOTALS.complete);
  states2.Forecast = { ...states2.Forecast, stackCreditLines: () => ({ lines: withTargets(STATES), totals: TOTALS.complete }) };
  ok(text(w2.StackSheet.html(states2, 'card:nomin')) === 'Credit · Mar 1 – 14 Free Card Spent $5 Paid back $5 Still owing $0 Transactions',
    'a known pair remains visible with no minimum due');
  ok(text(w2.StackSheet.html(states2, 'card:unk')).includes('Spent $100 Paid back $100 Still owing $0') && !text(w2.StackSheet.html(states2, 'card:unk')).includes('✓'),
    'unknown minimum coverage never earns a check');
}

console.log('5a. the one Transactions list escapes every name (hostile household text), and the sheet lists no card-side evidence');
{
  const HOSTILE = '"><img src=x onerror=alert(1)>', ESCAPED = '&quot;&gt;&lt;img src=x onerror=alert(1)&gt;';
  const sheetOf = (creditSrc, activity) => {
    const { win } = load(creditSrc);
    const totals = TOTALS.complete;
    const ctx = context(totals);
    const line = { ...LINES[0], activity };
    ctx.Forecast.stackCreditLines = () => ({ lines: withTargets([line]), totals });
    return win.StackSheet.html(ctx, 'card:travelvisa');
  };
  const activity = { asOf: '2031-03-10',
    charges: [{ date: '2031-03-03', name: HOSTILE, amount: 5, kind: 'charge', payment: false, pending: false }],
    payments: [{ date: '2031-03-04', amount: 20 }], pendingPayments: [],
    cardSide: [{ date: '2031-03-05', name: 'Card-side only evidence', amount: -3, kind: 'payment', payment: true, pending: false }] };
  const real = sheetOf(undefined, activity);
  ok(real.includes(ESCAPED) && !real.includes('<img src=x'), 'a hostile charge name prints escaped in the one list');
  ok(!/Card-side only evidence|Card-side evidence|Charges out|Payments in/.test(real), 'card-side evidence and the two old sections are not on the sheet');
  ok((real.match(/<ul class="stack-sheet-tx">/g) || []).length === 1, 'one list');
  const raw = sheetOf(read('public/stack-credit.js').replace("${escape(payer ? 'Payment sent'", "${String(payer ? 'Payment sent'"), activity);
  ok(text(real).includes('Mar 4 Payment sent +$20'), 'a posted payer transaction keeps its positive sign');
  ok(raw.includes('<img src=x'), 'MUTANT: a transaction name printed without escaping reaches the markup raw, which the check above rejects');
}

console.log('5b. mutants: the checks above must catch each of these (a failing mutant proves the check is not vacuous)');
{
  const src = read('public/stack-credit.js');
  const run = mutant => { try { return Object.values(states(mutant)).every(Boolean); } catch (e) { return false; } };
  ok(run(src) === true, 'control: the real source passes every state check');
  // A spend-card sheet cannot use the minimum or the old debt target as its remainder.
  const owingFromTarget = src.replace("item('Still owing', line.currentPurchaseRemainder)", "item('Still owing', line.stillToPayBack)");
  ok(owingFromTarget !== src && !run(owingFromTarget), 'MUTANT: a target-based remainder changes the independent sheet figures');
  const minimumAsPosted = src.replace("item('Paid back', line.currentPurchaseRepayment)", "item('Paid back', line.minimumPaid)");
  ok(minimumAsPosted !== src && !run(minimumAsPosted), 'MUTANT: reporting minimum payments as period payment progress is caught');
  const falseOwing = src.replace("item('Still owing', line.currentPurchaseRemainder)", "item('Still owing', { amount: 0 })");
  ok(falseOwing !== src && !run(falseOwing), 'MUTANT: a missing or positive remainder shown as zero is caught');
  // Signs belong to actual transaction entries; both positive and zero list progress are unsigned.
  const value = 'esc(paidMoney(r))';
  const signedPositive = src.replace(value, "esc((r.x > 0 ? '+' : '') + paidMoney(r))");
  const signedZero = src.replace(value, "esc((r.x === 0 ? '+' : '') + paidMoney(r))");
  ok(signedPositive !== src && !run(signedPositive), 'MUTANT: a positive sign on a progress amount is caught');
  ok(signedZero !== src && !run(signedZero), 'MUTANT: a plus sign on a true zero is caught');
  // #2281 (b): green is the published repaid reaching the published spent (both on a current trust, a card with something spent,
  // not upcoming). The four mutants below replace the older ones (green keyed off targetCovered, X read from paidBack, the old
  // to-go branch), whose lines the row no longer reaches for a spend card; each is caught by the same state it was before.
  const greenOnMinimum = src.replace('spent > 0 && repaid >= spent', 'cv === true');
  ok(greenOnMinimum !== src && run(greenOnMinimum) === false, 'MUTANT: green keyed off the minimum covered (a card short of its spending turns green) is caught');
  const greenTrustBlind = src.replace("&& COVERAGE_TRUST.includes(trustOf(line.currentPurchaseRepayment)) && COVERAGE_TRUST.includes(trustOf(line.spent))", '');
  ok(greenTrustBlind !== src && run(greenTrustBlind) === false, 'MUTANT: repaid and spent read without their trust (green on trust unavailable) is caught');
  const greenNothing = src.replace('spent > 0 && repaid >= spent', 'repaid >= spent');
  // Owner, 2026-12-10: a card with proved-zero spending no longer reaches the pair at all (its right side is the minimum), so
  // this mutant is equivalent now; the guard against "$0 in green" is the minimum-only branch, killed by the two mutants below.
  ok(greenNothing !== src && run(greenNothing) === true, 'a card with nothing spent never reaches the green pair (the mutant is equivalent: the row is the minimum)');
  const zeroKeepsPair = src.replace('(unobservedNoFeed(line) || provedZeroSpent(line))', 'unobservedNoFeed(line)');
  ok(zeroKeepsPair !== src && run(zeroKeepsPair) === false, 'MUTANT: a proved-zero fed card keeps the paid back / spent pair is caught');
  const feedNoPair = src.replace("amountOf(line.spent) === 0\n    && COVERAGE_TRUST.includes(trustOf(line.spent)) && Array.isArray(line.spent.reasons) && line.spent.reasons.length === 0", "!(amountOf(line.spent) > 0)");
  ok(feedNoPair !== src && run(feedNoPair) === false, 'MUTANT: a held or missing spent figure read as proved zero is caught');
  // Paid back is the proved repayment of current spending (#2303), never line.paid (which counts a pending payment).
  const paidWithPending = src.replace('const repaid = amountOf(line.currentPurchaseRepayment);', 'const repaid = amountOf(line.paid);');
  ok(paidWithPending !== src && run(paidWithPending) === false, 'MUTANT: Paid back read from line.paid (pending counted) is caught');
  // The defect on Dale's live screenshot: the old 'to-go' branch (X = the published toGo, red) restored.
  const toGoBack = src.replace('out.repaidCurrent = true;',
    "out.repaidCurrent = true; if (line.status === 'to-go' && amountOf(line.toGo) != null) { out.x = amountOf(line.toGo); out.tone = 'bad'; }");
  ok(toGoBack !== src && run(toGoBack) === false, 'MUTANT: the old red to-go branch restored (a red "$80 / $80") is caught');
  const arith = src.replace('out.x = repaid;', 'out.x = out.spent - repaid;');
  // The static L-001 pattern (section 6) flags that arithmetic too.
  const ARITH = /\.reduce\(|Math\.(round|floor|ceil)\(|\b(amount|paid|spent|net|minimum|planned|remaining|overspend)\s*[+\-*/]\s|[\s(][+\-*/]\s*(paid|spent|t\.amount|\w+\.amount)\b/;
  const strip = t => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').replace(/'[^'\n]*'/g, "''");
  ok(!ARITH.test(strip(src)) && ARITH.test(strip(arith)), 'the L-001 pattern passes the real source and flags the arithmetic mutant');
}

console.log('5b. a row without a card ledger reads the published paidToward in normal type (Dale, 2026-11-20)');
{
  const { fns } = load();
  const none = fig(null, 'unavailable');
  const tw = (amount, trust = 'estimated', reasons = []) => ({ amount, trust, reasons });
  // Invented lines shaped like Forecast's: a tracked card, a manual card owing 900, a manual card with nothing due, the HELOC.
  const LN = [
    { id: 'tracked', label: 'Tracked Card', paid: fig(0), spent: fig(0), minimum: fig(17), toGo: fig(0), status: 'paid-back', paidToward: tw(0, 'calculated'),
      minimumCovered: { value: false, trust: 'calculated' }, transactions: [] },
    { id: 'manual', label: 'Manual Card', paid: none, spent: none, minimum: fig(900), toGo: none, status: null,
      paidToward: tw(0, 'estimated', ['paid-unavailable-counted-as-zero']), minimumCovered: { value: 'unknown', trust: 'unavailable' }, transactions: [] },
    { id: 'nodue', label: 'No Due Card', paid: none, spent: none, minimum: { amount: null, trust: 'unavailable', reasons: ['no-minimum-due-in-period'] }, toGo: none, status: null,
      paidToward: tw(0, 'estimated', ['paid-unavailable-counted-as-zero']), minimumCovered: { value: 'unknown', trust: 'unavailable' }, transactions: [] },
    { id: 'heloc', label: 'HELOC', paid: null, spent: null, minimum: fig(814), toGo: none, status: null, state: 'not-a-spend-card',
      paidToward: tw(0), minimumCovered: { value: 'unknown', trust: 'unavailable' }, transactions: [] },
    { id: 'helocpaid', label: 'HELOC Paid', paid: null, spent: null, minimum: fig(814), toGo: none, status: null, state: 'not-a-spend-card',
      paidToward: tw(150), minimumCovered: { value: 'unknown', trust: 'unavailable' }, transactions: [] },
    { id: 'past', label: 'Past Card', paid: none, spent: none, minimum: fig(40), toGo: none, status: null,
      paidToward: { amount: null, trust: 'unavailable', reasons: ['paid-unavailable'] }, minimumCovered: { value: 'unknown', trust: 'unavailable' }, transactions: [] },
    { id: 'legacy', label: 'Legacy Card', paid: none, spent: none, minimum: fig(25), toGo: none, status: null,
      minimumCovered: { value: 'unknown', trust: 'unavailable' }, transactions: [] },
  ];
  const ctx = context({ ...TOTALS.complete, minimumsPaid: { amount: 0, trust: 'estimated', reasons: ['paid-unavailable-counted-as-zero'] },
    minimumsDue: { amount: 917, trust: 'calculated', reasons: [] }, minimumsDueCount: 2, minimumsCoveredCount: 0 });
  ctx.Forecast = { ...ctx.Forecast, stackCreditLines: () => ({ lines: withTargets(LN), totals: { ...TOTALS.complete, minimumsPaid: { amount: 0, trust: 'estimated', reasons: [] },
    minimumsDue: { amount: 917, trust: 'calculated', reasons: [] }, minimumsDueCount: 2, minimumsCoveredCount: 0 } }) };
  const el = container();
  fns.credit(el, ctx);
  const rows = el.innerHTML.split('<li>').slice(1);
  const fig4 = r => (/<span class="stack-credit-fig stack-n">([\s\S]*?)<\/span><svg/.exec(r) || [, ''])[1];
  ok(text(rows[1]) === 'Manual Card $0 / —' && !/stack-est/.test(fig4(rows[1]).split('stack-credit-of')[0]),
    'a manual card reads its published repaid "$0" in normal type, over a dash because its spending is unpublished (#2281 b: the old "/ $900" was its minimum)', text(rows[1]));
  ok(text(rows[2]) === 'No Due Card $0 / —' && !/stack-est/.test(rows[2].split('stack-credit-of')[0].split('stack-credit-x')[1] || ''),
    'a card with unpublished spending reads "$0 / —" in normal type, whatever its minimum (#2281 b)', text(rows[2]));
  ok(text(rows[3]) === 'HELOC $0 / $814', 'HELOC observed with nothing posted: "$0 / $814"', text(rows[3]));
  ok(text(rows[4]) === 'HELOC Paid $150 / $814', 'HELOC observed with a posted payment: "$150 / $814", like a card row', text(rows[4]));
  ok(text(rows[5]) === 'Past Card — / —', 'missing history (a past period, a failed sync): the dash stays, over a dash', text(rows[5]));
  ok(text(rows[6]) === 'Legacy Card — / —', 'a line with no published paidToward (an older publication) keeps the dash');
  ok(/^Tracked Card( Minimum \$\d+)?$/.test(text(rows[0])) && !/stack-credit-x/.test(rows[0]), 'a ledger-tracked card with proved-zero spending has no pair: its right side is its published minimum or empty (owner, 2026-12-10)', text(rows[0]));
  const names = rows.map(r => (/stack-credit-x[^"]*"( role="img" aria-label="([^"]*)")?/.exec(r) || [])[2]);
  ok(names[1] === 'Paid back $0' && names[4] === 'Paid back $150', 'the figure is named for a screen reader without ", estimated" (normal type)', JSON.stringify(names));
  // MUTANT: the row ignores the published repayment: the manual card is a dash again, caught by the checks above.
  const src = read('public/stack-credit.js');
  const old = src.replace('out.x = repaid;', 'out.x = null;');
  ok(old !== src, 'the row mutant targets the repayment read');
  const { fns: oldFns } = load(old);
  const el2 = container(); oldFns.credit(el2, ctx);
  ok(text(el2.innerHTML.split('<li>').slice(1)[1]) === 'Manual Card — / —', 'MUTANT: a row that ignores the published repayment reads a dash for the manual card, which the check above rejects');
  const soft = src.replace('out.xSoft = est(view, trustOf(line.currentPurchaseRepayment));', "out.xSoft = ' stack-est';");
  const { fns: softFns } = load(soft);
  const el3 = container(); softFns.credit(el3, ctx);
  ok(soft !== src && /stack-est/.test(el3.innerHTML.split('<li>').slice(1)[1].split('stack-credit-of')[0]), 'MUTANT: soft styling on the repaid figure is caught (Dale: normal font)');
}

console.log('5c. a card with no paid / spent shows its last balance (#1447; Dale, 2026-11-20; lead ruling)');
{
  // Invented lines shaped like #1447's stackCreditLines: line.balance is the card's last balance snapshot with its trust.
  const bal = (amount, trust = 'calculated') => ({ amount, asOf: '2031-03-09', trust, reasons: trust === 'estimated' ? ['balance-before-statement-cycle'] : [] });
  const none = fig(null, 'unavailable');
  const MORE = [
    { id: 'both', label: 'Both Card', paid: fig(100), spent: fig(260), minimum: fig(30), toGo: fig(160), status: 'to-go',
      minimumCovered: { value: false, trust: 'calculated' }, balance: bal(1234.56), transactions: [] },
    { id: 'fresh', label: 'Fresh Card', paid: none, spent: none, minimum: fig(20), toGo: none, status: null,
      minimumCovered: { value: 'unknown', trust: 'unknown' }, balance: bal(812.4), transactions: [] },
    { id: 'stale', label: 'Stale Card', paid: none, spent: none, minimum: null, toGo: none, status: null,
      minimumCovered: { value: 'unknown', trust: 'unknown' }, balance: bal(305, 'estimated'), transactions: [] },
    { id: 'half', label: 'Half Card', paid: fig(50), spent: none, minimum: null, toGo: none, status: null,
      minimumCovered: { value: 'unknown', trust: 'unknown' }, balance: bal(77), transactions: [] },
    { id: 'blank', label: 'Blank Card', paid: none, spent: none, minimum: null, toGo: none, status: null,
      minimumCovered: { value: 'unknown', trust: 'unknown' }, balance: { amount: null, asOf: null, trust: 'unavailable', reasons: ['balance-unavailable'] }, transactions: [] },
    { id: 'heloc', label: 'Line of credit', paid: null, spent: null, minimum: fig(210), toGo: none, status: null,
      minimumCovered: { value: true, trust: 'calculated' }, balance: bal(9000), transactions: [] },
  ];
  const totals = { ...TOTALS.complete, balance: { amount: 2429.0, trust: 'estimated', completeness: 'complete', excluded: [], reasons: [] } };
  const { fns, win } = load();
  const ctx = context(totals);
  ctx.Forecast = { ...ctx.Forecast, stackCreditLines: () => ({ lines: withTargets(MORE), totals }) };
  const el = container();
  fns.credit(el, ctx);
  const rows = el.innerHTML.split('<li>').slice(1);
  // Owner, 2026-12-10 (#821 7573426758): the card's reported balance sits under its name, small, at its own trust; the pair on the
  // right is untouched by it and the head never reads it.
  const balOf = r => (/<small class="stack-credit-bal[^"]*" data-stack-credit-row-balance role="img" aria-label="Last balance ([^"]*)">([^<]*)<\/small>/.exec(r) || []).slice(1);
  ok(text(rows[0]) === 'Both Card $1,235 $100 / $260' && balOf(rows[0]).join('|') === '$1,235|$1,235'
    && /<b>Both Card<\/b><\/span><small class="stack-credit-bal/.test(rows[0]),
    'the active card balance stays under its name and separate from paid/spent', text(rows[0]));
  ok(text(rows[1]) === 'Fresh Card $812 \u2014 / \u2014' && balOf(rows[1])[1] === '$812',
    'no paid / spent (missing, so not zero): the balance under the name and the dash pair on the right', text(rows[1]));
  ok(text(rows[2]) === 'Stale Card $305 \u2014 / \u2014', 'an estimated balance is printed the same way beneath the name, at its own trust', text(rows[2]));
  ok(text(rows[3]) === 'Half Card $77 $50 / \u2014', 'only one of paid / spent published: the pair where published, the balance beneath the name', text(rows[3]));
  ok(text(rows[4]) === 'Blank Card \u2014 / \u2014' && !/\$0|stack-credit-bal/.test(rows[4]), 'no balance published: no second line, never $0 or a dash');
  ok(text(rows[5]) === 'Line of credit $9,000 \u2014 / $210' && balOf(rows[5])[1] === '$9,000',
    'the HELOC balance is visible alongside its independently known minimum and unknown repayment');
  ok(!/data-stack-credit-total[^>]*>[^<]*(1,2|812|305)/.test(el.innerHTML) && /data-stack-credit-total><span class="stack-credit-x">\$390<\/span><i> \/ \$660<\/i>/.test(el.innerHTML),
    'no balance reaches the head');
  ok(!/2,429/.test(el.innerHTML) && /data-stack-credit-total><span class="stack-credit-x">\$390<\/span><i> \/ \$660<\/i>/.test(el.innerHTML),
    "the head is the total repaid over the total spent (#2281 b); totals.balance is not shown");
  const fresh = win.StackSheet.html(ctx, 'card:fresh'), stale = win.StackSheet.html(ctx, 'card:stale');
  for (const html of [fresh, stale]) {
    ok(text(html).includes('Spent — Paid back — Still owing —') && !html.includes('data-stack-credit-balance'),
      'an account balance cannot substitute for unpublished period activity in the sheet');
  }
  // Announced once: the role="img" element's name replaces its text, and no other element repeats the amount.
  const named = html => (html.match(/aria-label="Last balance[^"]*"/g) || []).length;
  ok(named(rows[1]) === 1 && named(rows[2]) === 1 && named(rows[4]) === 0 && named(stale) === 0 && (rows[1].match(/\$812(?![\d.,])/g) || []).length === 2,
    'the row announces the independent balance once, and the sheet does not use it as spending');
  ok(!/data-stack-credit-balance/.test(win.StackSheet.html(ctx, 'card:both')) && !/data-stack-credit-balance|\$0/.test(win.StackSheet.html(ctx, 'card:blank'))
    && !/9,000/.test(win.StackSheet.html(ctx, 'card:heloc')), 'the sheet: no balance beside paid / spent, none when unpublished, none for the HELOC');
  ok(!/balance|last|estimated|snapshot/i.test(text(el.innerHTML) + text(fresh) + text(stale)), 'no words');
}

console.log('5d. the right side of a no-feed card or a proved-zero card is its minimum (owner, 2026-12-10; B5 ruling: the word "Minimum", no tick, no Paid)');
{
  const bal = amount => ({ amount, asOf: '2031-03-09', trust: 'estimated', reasons: [] });
  const noMinimum = { amount: null, trust: 'unavailable', reasons: ['no-minimum-due-in-period'] };
  const mk = (id, label, extra) => ({ id, label, paid: fig(0), spent: fig(0), net: fig(0), minimum: fig(40), toGo: fig(0), state: 'x', status: 'paid-back',
    minimumCovered: { value: true, trust: 'calculated', reasons: [] }, currentPurchaseRepayment: fig(0), transactions: [], ...extra });
  const MIN = [
    mk('nfdue', 'NoFeed Due', { noFeed: true, spent: fig(null, 'unavailable'), currentPurchaseRepayment: fig(null, 'unavailable'), balance: bal(4105) }),
    mk('nfnot', 'NoFeed Not Due', { noFeed: true, spent: fig(null, 'unavailable'), currentPurchaseRepayment: fig(null, 'unavailable'), minimum: noMinimum, balance: bal(300) }),
    mk('nfzero', 'NoFeed Zero Min', { noFeed: true, spent: fig(null, 'unavailable'), minimum: fig(0) }),
    mk('nfunk', 'NoFeed Unknown', { noFeed: true, spent: fig(null, 'unavailable'), minimum: { amount: null, trust: 'unavailable', reasons: ['bills-split-unavailable'] } }),
    mk('fzero', 'Fed Zero', { minimum: fig(40), balance: bal(1200) }),
    mk('fzeroNot', 'Fed Zero Not Due', { minimum: noMinimum }),
    mk('fpend', 'Fed Zero Pending', { spent: { amount: 0, trust: 'estimated', reasons: ['includes-pending'] } }),
    mk('fheld', 'Fed Held', { cardActivityHold: true, spent: fig(0) }),
    mk('fmiss', 'Fed Missing', { spent: fig(null, 'unavailable'), currentPurchaseRepayment: fig(null, 'unavailable') }),
    mk('fspent', 'Fed Spent', { spent: fig(90), currentPurchaseRepayment: fig(30), minimum: fig(40) }),
    mk('heloc', 'Line of credit', { paid: null, spent: null, minimum: fig(210), balance: bal(9000) }),
    mk('heloc', 'Quiet HELOC', { state: 'not-a-spend-card', spent: null, minimum: fig(0), paid: fig(0), paidBack: fig(0), minimumPaid: fig(0), balance: bal(723) }),
    mk('heloc', 'Unknown HELOC', { state: 'not-a-spend-card', spent: null, minimum: fig(null, 'unavailable'), paid: fig(null, 'unavailable'), paidBack: fig(null, 'unavailable'), minimumPaid: fig(null, 'unavailable'), balance: bal(0) }),
    mk('heloc', 'Unobserved payment', { state: 'not-a-spend-card', spent: null, minimum: fig(0), paid: fig(null, 'unavailable'), paidBack: fig(null, 'unavailable'), balance: bal(45) }),
  ];
  const { fns } = load();
  const ctx = context(TOTALS.complete);
  ctx.Forecast = { ...ctx.Forecast, stackCreditLines: () => ({ lines: withTargets(MIN), totals: TOTALS.complete }) };
  const el = container();
  fns.credit(el, ctx);
  const rows = el.innerHTML.split('<li>').slice(1);
  const hasPair = r => /stack-credit-x|stack-credit-of/.test(r);
  ok(text(rows[0]) === 'NoFeed Due $4,105 Minimum $40' && !hasPair(rows[0]), 'a no-feed card with a minimum due: name, balance beneath, "Minimum $40"; no pair, no spent side', text(rows[0]));
  ok(text(rows[1]) === 'NoFeed Not Due $300' && !hasPair(rows[1]) && !/stack-credit-dash/.test(rows[1]), 'no minimum due: the right side is empty (no dash pair)', text(rows[1]));
  ok(text(rows[2]) === 'NoFeed Zero Min' && !hasPair(rows[2]), 'a published $0 minimum is not due: empty', text(rows[2]));
  ok(/^NoFeed Unknown —$/.test(text(rows[3])) && /aria-label="not available"/.test(rows[3]) && !hasPair(rows[3]), 'an unknown minimum is a dash, never reassurance', text(rows[3]));
  ok(text(rows[4]) === 'Fed Zero $1,200 Minimum $40' && !hasPair(rows[4]), 'a fed card with proved-zero spending: the minimum, not "$0 / $0"', text(rows[4]));
  ok(text(rows[5]) === 'Fed Zero Not Due' && !hasPair(rows[5]) && !rows[5].includes('stack-credit-dash'),
    'a proved zero spend and no minimum due leave the right side blank', text(rows[5]));
  ok(hasPair(rows[6]) && !/Minimum/.test(text(rows[6])), 'zero spending that carries a reason (pending) is not proved: it keeps the pair', text(rows[6]));
  ok(!/Minimum/.test(text(rows[7])), 'a held card is not zero: the minimum branch is not taken', text(rows[7]));
  ok(text(rows[8]) === 'Fed Missing — / —', 'a missing spent figure is not zero: the dash pair stays', text(rows[8]));
  ok(text(rows[9]) === 'Fed Spent $30 / $90' && !/Minimum/.test(text(rows[9])), 'a fed card with observed spending: the normal pair, no minimum', text(rows[9]));
  ok(text(rows[10]) === 'Line of credit $9,000 \u2014 / $210' && /data-stack-credit-row-balance/.test(rows[10]),
    'the HELOC shows the balance independently of the paid/due pair', text(rows[10]));
  ok(text(rows[11]) === 'Quiet HELOC $723' && !hasPair(rows[11]) && !rows[11].includes('stack-credit-dash'),
    'a known zero HELOC payment and zero due leave only its independently published balance');
  ok(text(rows[12]) === 'Unknown HELOC $0 — / —' && /aria-label="not available"/.test(rows[12]),
    'a real zero balance does not hide unknown HELOC progress');
  ok(text(rows[13]) === 'Unobserved payment $45 —' && /aria-label="not available"/.test(rows[13]),
    'a known zero due does not erase an unknown HELOC payment');
  ok(!/stack-credit-tick|Paid\b|✓/.test(el.innerHTML.replace(/Paid back/g, '')), 'no tick and no "Paid" word on a minimum row (B5)');
  // The minimum is the published figure at its own trust: nothing is added, compared or recomputed on the page.
  // The head: a no-feed card whose own target is an unknown zero (new charges unavailable) must not turn a published total of $0
  // into a dash. Only a FED card with an unknown-zero target does (a presence check on the lines, never a sum).
  const headFor = (lines, source) => { const { fns: f } = load(source); const c = context({ ...TOTALS.complete, currentRepaid: fig(0), currentSpent: fig(0) });
    c.Forecast = { ...c.Forecast, stackCreditLines: () => ({ lines, totals: { ...TOTALS.complete, currentRepaid: fig(0), currentSpent: fig(0) } }) };
    const e = container(); f.credit(e, c); return text(/data-stack-credit-total[\s\S]*?<\/span><\/span>/.exec(e.innerHTML)[0]); };
  const unknownTarget = { amount: 0, trust: 'unavailable', reasons: ['new-charges-unavailable'] };
  const fedLine = withTargets([mk('fz', 'Fed Zero', {})])[0];
  const nfLine = { ...withTargets([mk('nfu', 'NoFeed Unknown Target', { noFeed: true, spent: fig(null, 'unavailable') })])[0], target: unknownTarget };
  const fedUnknown = { ...fedLine, id: 'fu', target: unknownTarget };
  ok(/\$0 \/ \$0$/.test(headFor([fedLine, nfLine])), 'a no-feed card with an unknown-zero target does not turn the published $0 / $0 head into a dash', headFor([fedLine, nfLine]));
  ok(/\$0 \/ —$/.test(headFor([fedLine, fedUnknown])), 'a fed card with an unknown-zero target still does (unchanged)', headFor([fedLine, fedUnknown]));
  // MUTANTS: the paths each rule guards.
  const src = read('public/stack-credit.js');
  const run = source => { const { fns: f } = load(source); const e = container(); f.credit(e, ctx);
    const r = e.innerHTML.split('<li>').slice(1); return text(r[0]) === 'NoFeed Due $4,105 Minimum $40' && text(r[4]) === 'Fed Zero $1,200 Minimum $40' && text(r[8]) === 'Fed Missing — / —' && text(r[1]) === 'NoFeed Not Due $300'; };
  ok(run(src) === true, 'the unmutated page passes the same probe');
  const noBal = src.replace('return progressMoney(value, (value < 0', "return progressMoney(0, (value < 0");
  ok(noBal !== src && run(noBal) === false, 'MUTANT: no balance under the name is caught');
  const minAlways = src.replace("return published === 0 || (published == null && reasons.includes('no-minimum-due-in-period')) ? '' : dash;", "return dash;");
  ok(minAlways !== src && run(minAlways) === false, 'MUTANT: a card with no minimum due printing a dash instead of nothing is caught');
  const feedAlways = src.replace('unobservedNoFeed(line) || provedZeroSpent(line)', 'false');
  ok(feedAlways !== src && run(feedAlways) === false, 'MUTANT: no-feed and zero-spend cards keeping the pair is caught');
  const missingIsZero = src.replace("line.cardActivityHold !== true && amountOf(line.spent) === 0\n    && COVERAGE_TRUST.includes(trustOf(line.spent)) && Array.isArray(line.spent.reasons) && line.spent.reasons.length === 0", "line.cardActivityHold !== true && !(amountOf(line.spent) > 0)");
  ok(missingIsZero !== src && run(missingIsZero) === false, 'MUTANT: a missing spent figure read as zero is caught');
  const headNoFeedBlind = src.replace("line && line.id !== 'heloc' && !unobservedNoFeed(line) && isUnknownZero(line.target)", "line && line.id !== 'heloc' && isUnknownZero(line.target)");
  ok(headNoFeedBlind !== src && /\$0 \/ —$/.test(headFor([fedLine, nfLine], headNoFeedBlind)), 'MUTANT: a head that lets a no-feed card\'s unknown-zero target dash the total is caught');
  const balInPair = src.replace('progressMoney(published, hidesShortfall(amountOf(line.minimumPaid), published))',
    'repaymentMoney(amountOf(line.balance) || published)');
  ok(balInPair !== src && run(balInPair) === false, 'MUTANT: the balance read as the right-hand figure ("owed") is caught');
}

console.log('6. L-001: no arithmetic on money');
{
  for (const file of ['public/stack-credit.js', 'public/stack-sheet.js']) {
    // Code only: comments and plain '...' strings (printed words such as 'paid back / spent') are removed first.
    const src = read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').replace(/'[^'\n]*'/g, "''");
    ok(!/\.reduce\(|Math\.(round|floor|ceil)\(|\b(amount|paid|spent|net|minimum|planned|remaining|overspend)\s*[+\-*/]\s|[\s(][+\-*/]\s*(paid|spent|t\.amount|\w+\.amount)\b/.test(src),
      `${file}: no sum, rounding or arithmetic on a figure`);
  }
  const both = read('public/stack-credit.js') + read('public/stack-sheet.js');
  ok(!/Math\.\w+\(/.test(both.replace(/Math\.min\(1, Math\.max\(0,/g, '')), 'no Math call in either block file');
}

console.log('7. row layout rules');
{
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'stack-credit.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const pair = /html\.stack-view \.stack-credit-fig \{([^}]*)\}/.exec(css);
  const divisor = /html\.stack-view \.stack-credit-of \{([^}]*)\}/.exec(css);
  ok(pair && /font-weight:\s*[789]00\b/.test(pair[1]) && divisor && /font-weight:\s*(?:inherit|[789]00)\b/.test(divisor[1]),
    'both operands in a lower-row progress pair have bold weight');
  const rule = /html\.stack-view \.stack-root \.stack-credit-line \{([^}]*)\}/.exec(css);
  ok(rule && /border-top: 1\.5px solid var\(--stack-on-line\)/.test(rule[1]) && /padding: 14px 0/.test(rule[1]) && /grid-template-columns: minmax\(0, 1fr\) auto 14px/.test(rule[1]),
    'the row rule sits under .stack-root (above the shell\'s button reset), so its divider and padding apply; the name is flexible beside the auto figure and the chevron (no check column)');
}

console.log('8. sheet head: the date range in the kicker, the 64px figure, the small close mark');
{
  const { win } = load();
  const ctx = context(TOTALS.complete);
  const kicker = key => (/class="stack-sheet-kicker">([^<]*)</.exec(win.StackSheet.html(ctx, key)) || [])[1];
  ok(kicker('card:travelvisa') === 'Credit · Mar 1 – 14' && kicker('bill:water@2031-03-05') === 'Bill · Mar 1 – 14'
    && kicker('mortgage:mort@2031-03-12') === 'Mortgage · Mar 1 – 14' && kicker('budget:groceries') === 'Budget · Mar 1 – 14',
    'every sheet kicker names its kind and the selected pay period\'s range, as the waterfall header prints it', [kicker('card:travelvisa'), kicker('bill:water@2031-03-05')].join(' | '));
  ok(win.StackBlocks.rangeLabel({ start: '2031-03-01', end: '2031-03-14' }) === 'Mar 1 – 14' && win.StackBlocks.rangeLabel({ start: '2031-03-28', end: '2031-04-10' }) === 'Mar 28 – Apr 10',
    'the range is the shell\'s one label (the day alone within a month, both months across one)');
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'stack-sheet.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  ok(/\.stack-sheet-big \{[^}]*font-size: 64px/.test(css), 'the sheet figure is 64px');
  ok(/\.stack-sheet \.stack-sheet-close svg \{ width: 14px; height: 14px; \}/.test(css) && /\.stack-sheet \.stack-sheet-close \{[^}]*width: 36px; height: 36px/.test(css),
    'the close mark is a 14px × in a 36px dark circle (not stretched by the global svg rule)');
}

console.log('9. the repayment target after the slash (OD-028): above the minimum, over the limit, withheld');
{
  // Invented lines with Forecast's published target set explicitly (the page prints it; it never computes it).
  const tgt = (amount, trust, parts) => ({ amount, trust, reasons: [], ...parts });
  const over = { ...fig6('overlim', 'Over Card', 100, 236, 25, 136, 'to-go', true),
    target: tgt(363.4, 'estimated', { newCharges: 236, minimum: 25, overLimitBy: 127.4 }) };
  const above = { ...fig6('above', 'Busy Card', 300, 120, 40, 0, 'paid-back', true),
    target: tgt(120, 'calculated', { newCharges: 120, minimum: 40, overLimitBy: 0 }) };
  const off = { ...fig6('tgtoff', 'Withheld Card', 50, 50, 25, 0, 'paid-back', true),
    target: { amount: null, trust: 'unavailable', reasons: ['minimum-unavailable'], newCharges: null, minimum: null, overLimitBy: null } };
  const { win, fns } = load();
  const ctx = context(TOTALS.complete);
  ctx.Forecast = { ...ctx.Forecast, stackCreditLines: () => ({ lines: withTargets([over, above, off]), totals: TOTALS.complete }) };
  const el = container(); fns.credit(el, ctx);
  const rows = (el.innerHTML.match(/<li>.*?<\/li>/g) || []).map(text);
  ok(rows[0] === 'Over Card $100 / $236' && rows[1] === 'Busy Card $300 / $120' && rows[2] === 'Withheld Card $50 / $50',
    'rows read repaid / spent (#2281 b): 236 spent (not the 363 target), 120 spent, 50 spent (not a dash for the withheld target)', JSON.stringify(rows));
  ok(!/is-good/.test(el.innerHTML.split('<li>')[1]) && /stack-credit-x is-good"/.test(el.innerHTML.split('<li>')[2]) && /stack-credit-x is-good"/.test(el.innerHTML.split('<li>')[3]),
    'green only where repaid reached spent (300 of 120, 50 of 50); 100 of 236 stays plain (Neon REPORT 4)');
  // Dale, 2026-11-23 (#1614): every figure draws the same whatever its trust, so an estimated target is not soft.
  ok(/stack-credit-of"[^>]*>\s*\/ \$236/.test(el.innerHTML) && /stack-credit-of"[^>]*>\s*\/ \$120/.test(el.innerHTML) && !/stack-credit-of"[^>]*>\s*\/ \$363/.test(el.innerHTML) && !/stack-est/.test(el.innerHTML),
    'the spent figure draws in normal type whatever its trust (no estimate class); the old published target (363) is not on the row');
  ok(!/stack-credit-tick/.test(el.innerHTML),
    'no check mark on any row, though all three minimums are covered');
  const sheet = text(win.StackSheet.html(ctx, 'card:overlim'));
  ok(sheet.includes('Spent $236 Paid back $100 Still owing $136 Transactions') && !/Target|Over the limit/.test(sheet),
    'the card sheet uses the period figures, independently of its larger target', sheet);
  const ordered = html => [...html.matchAll(/<dt>([^<]+)<\/dt>/g)].map(match => match[1]).join(' / ');
  for (const id of ['overlim', 'above', 'tgtoff']) {
    ok(ordered(win.StackSheet.html(ctx, 'card:' + id)) === 'Spent / Paid back / Still owing',
      'one published figure per row even when the old target is withheld: ' + id);
  }
  const src = read('public/stack-credit.js');
  const mutant = src.replace("item('Spent', line.spent) + item('Paid back', line.currentPurchaseRepayment)",
    "item('Paid back', line.currentPurchaseRepayment) + item('Spent', line.spent)");
  ok(mutant !== src && ordered(load(mutant).win.StackSheet.html(ctx, 'card:overlim')) === 'Paid back / Spent / Still owing',
    'the sheet order oracle detects a swapped pair');

}

// A small published target stays visible on the heading, its card and the detail sheet.
{
  const { fns, win } = load();
  for (const [amount, shown] of [[0.01, '$0.01'], [0.37, '$0.37'], [0.49, '$0.49'], [0.50, '$1']]) {
    const totals = { ...TOTALS.complete, paidBack: fig(0), target: fig(amount), currentRepaid: fig(0), currentSpent: fig(amount) };
    const ctx = context(totals);
    const line = { ...LINES[0], label: 'Invented card', paid: fig(0), paidBack: fig(0), spent: fig(amount), currentPurchaseRepayment: fig(0), minimum: fig(amount), minimumPaid: fig(0), postedPaymentSent: fig(0), target: fig(amount),
      minimumCovered: { value: false, trust: 'calculated', reasons: [] } };
    ctx.Forecast.stackCreditLines = () => ({ lines: [line], totals });
    const el = container();
    fns.credit(el, ctx);
    const card = text(el.innerHTML);
    assert.ok(card.includes(`$0 / ${shown} Invented card $0 / ${shown}`), card);
    const sheet = text(win.StackSheet.html(ctx, 'card:travelvisa'));
    const exact = '$' + amount.toFixed(2);
    assert.ok(sheet.includes('Spent ' + exact + ' Paid back $0 Still owing — Transactions') && !/Target/.test(sheet), sheet);
  }
}

// #2281 (b): a short proved repayment prints in cents and is never rounded up to the spent figure (this pin moved here from the Ledger simulator's
// credit-dropdown-payment-details case, whose world proves no repayment of current spending any more). Invented: 39.76 repaid of 40 spent.
{
  const { fns, win } = load();
  const totals = { ...TOTALS.complete, currentRepaid: fig(39.76), currentSpent: fig(40) };
  const line = { ...LINES[0], id: 'travelvisa', label: 'Invented card', status: 'to-go', spent: fig(40), currentPurchaseRepayment: fig(39.76), paid: fig(39.76) };
  const ctx = context(totals);
  ctx.Forecast.stackCreditLines = () => ({ lines: withTargets([line]), totals });
  const el = container();
  fns.credit(el, ctx);
  const rows = el.innerHTML.split('<li>').slice(1).map(text);
  assert.deepEqual(rows, ['Invented card $39.76 / $40'], 'a short proved repayment prints in cents over the spent figure: ' + JSON.stringify(rows));
  assert.ok(!/is-good/.test(el.innerHTML.split('<li>')[1]), 'and is not green: it has not reached what was spent');
  assert.match(text(el.innerHTML), /^Credit paid back \/ spent this pay period \$39\.76 \/ \$40 /, 'the head prints the same cents');
  assert.match(text(win.StackSheet.html(ctx, 'card:travelvisa')), /Paid back \$39\.76(?![\d.])/, 'the sheet prints the same amount');
  checks += 4;
  console.log('  PASS  a short proved repayment prints in cents (39.76 of 40), never rounded up, plain, on the row, head and sheet');
}

// Dot's finish-line ask on #2368: the hidden accessible name describes what the head now is, repaid current purchases over current purchases, never
// the old "paid back / total to pay back". With spend known and repayment unknown the head keeps the known side: no false zero, no green.
{
  const { fns } = load();
  const totals = { ...TOTALS.complete, currentRepaid: fig(null, 'unavailable'), currentSpent: fig(660) };
  const ctx = context(totals);
  const el = container();
  fns.credit(el, ctx);
  const html = el.innerHTML;
  assert.match(html, /<span class="stack-credit-sr">paid back \/ spent this pay period<\/span>/);
  assert.doesNotMatch(html, /total to pay back|paid back \/ total/, 'the old accessible name is gone');
  const head = html.split('stack-credit-exp')[0];
  assert.match(text(head), /— \/ \$660/, 'the known spent side shows beside a withheld repayment');
  assert.ok(!/\$0\b/.test(text(head)) && !/is-good/.test(head), 'no false zero and no green');
  checks += 4;
  console.log('  PASS  the head\'s hidden name says paid back / spent this pay period; known spend with unknown repayment shows "— / $660", no zero, no green');
}

console.log(`\nPASS Stack credit card and sheet (${checks})`);
