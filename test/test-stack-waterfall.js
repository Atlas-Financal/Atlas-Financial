'use strict';
/* Stack page waterfall block (B2): every printed amount is a named published
 * value, copied as is.
 *
 * public/stack-waterfall.js prints the selected pay period's waterfall
 * (three income lines, Total income, − Bills, − Budget, − Mortgage, − Credit,
 * = Surplus or Deficit after deductions), Credit opening in place to one row
 * per card minimum. This proves, on invented data only:
 *   1. each amount cell names its source, and its text is that published value
 *      formatted, digit for digit (independent formatter here), including each
 *      per-card minimum row once Credit is opened;
 *   2. no money appears on the block outside a sourced cell (so nothing is
 *      summed or derived on the page);
 *   3. an unpublished value prints nothing for its row (F8), never $0: a saved
 *      close's withheld lines, a withheld bills split, a withheld surplus;
 *   4. the slab reads Deficit after deductions, with a true minus, only when
 *      the published surplus is negative;
 *   5. the period is chosen by its start date (the key), else the current one;
 *   6. the block registers with the Stack shell as 'waterfall';
 *   7. on a real Forecast recommendation for an invented harness world, every
 *      printed amount still equals its published source;
 *   8. the source has no money arithmetic (no reduce, no Math, no + or −
 *      between figures);
 *  12. a non-zero published savings-item term gets its own row, so the printed rows add up to the printed Surplus.
 *
 * `node test/test-stack-waterfall.js` */
const fs = require('node:fs');
const path = require('node:path');

let failures = 0, checks = 0;
const ok = (cond, label, detail = '') => {
  checks++;
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail !== '' ? ' — ' + detail : ''}`);
};

const FILE = path.join(__dirname, '..', 'public', 'stack-waterfall.js');
// 6. Registration: a shell registry present before the file loads receives it.
const registered = [];
// The block prints through the shell's one money format, so the stub carries the real shell's StackBlocks.money.
const shellMoney = (() => {
  const sandbox = { window: {}, location: { search: '' }, URLSearchParams, Intl, Map, Number, String, Object, Array, JSON, Math, console };
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'stack-shell.js'), 'utf8'), sandbox);
  return sandbox.window.StackBlocks.money;
})();
globalThis.StackBlocks = { register: (name, fn) => registered.push([name, fn]), money: shellMoney };
const W = require(FILE);

// Independent of the block and the shell: the equation uses exact cents,
// while the Credit details keep their whole-dollar display.
const dollars = v => Math.floor(Math.abs(v) + 0.5);
const group = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const fmt = v => (v < 0 && dollars(v) ? '−' : '') + '$' + group(dollars(v));
const fmtExact = (v, signed = false) => {
  const [whole, cents] = Math.abs(v).toFixed(2).split('.');
  const sign = v < 0 ? '−' : signed && v > 0 ? '+' : '';
  return sign + '$' + group(whole) + (cents === '00' ? '' : '.' + cents);
};
const equationSources = new Set(Object.values(W.LINE_SOURCES));
const fmtCell = (source, v) => equationSources.has(source) || source.startsWith('stackSummary.surplus.deductions.')
  ? fmtExact(v, source === W.LINE_SOURCES.surplus) : fmt(v);
const readPath = (obj, p) => p.split('.').reduce((n, k) => (n && typeof n === 'object' ? n[k] : undefined), obj);
const unescape = s => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const cells = html => [...html.matchAll(/<span class="n" data-source="([^"]+)"( data-unpublished="true")?( data-held="row-dash")?>([^<]*)<\/span>/g)]
  .map(m => ({ source: m[1], unpublished: !!m[2], held: !!m[3], text: unescape(m[4]) }));
const MONEY = /[−+]?\$[\d,]+(?:\.\d+)?/g;

function fakeContainer() {
  const c = { innerHTML: '', handlers: [] };
  c.addEventListener = (type, fn) => c.handlers.push([type, fn]);
  c.clickCredit = () => { for (const [type, fn] of c.handlers) if (type === 'click') fn({ target: { closest: () => ({ disabled: false }) } }); };
  return c;
}

// Invented published views.
function fullView(over = {}) {
  return Object.assign({
    id: 'p-2026-10-09', start: '2026-10-09', timelineRole: 'current', budgetHold: 800,
    stackSummary: {
      income: { dale: { amount: 1700, trust: 'calculated' }, amanda: { amount: 1200, trust: 'calculated' },
        other: { amount: 100.5, trust: 'estimated' }, total: { amount: 3000.5, trust: 'estimated' } },
      bills: { mortgage: 1000, cardMinimums: [{ debtId: 'mbna', amount: 25 }, { debtId: 'triangle', amount: 10.25 }], other: 300, trust: 'calculated' },
      surplus: { amount: 865.25, terms: { income: 3000.5, bills: 300, household: 800, mortgage: 1000, credit: 35.25 }, trust: 'estimated', projected: false },
    },
  }, over);
}
const ctxOf = (views, key, debts) => ({ data: { debts: debts || [{ id: 'mbna', label: 'Invented card A' }] }, plan: {},
  recommendation: { payPeriodViews: views }, selectedPeriodKey: key, Forecast: null });

function proveSourced(html, view, label) {
  const cs = cells(html);
  const published = cs.filter(c => !c.unpublished);
  const wrong = published.filter(c => {
    const v = readPath(view, c.source);
    const expect = fmtCell(c.source, v);
    return typeof v !== 'number' || c.text !== expect;
  });
  ok(wrong.length === 0, `${label}: every printed amount is its named published value`, JSON.stringify(wrong));
  const blankWrong = cs.filter(c => c.unpublished && !c.held && (c.text !== '' || typeof readPath(view, c.source) === 'number'));
  ok(blankWrong.length === 0, `${label}: a blank cell is exactly an unpublished value`, JSON.stringify(blankWrong));
  const heldWrong = cs.filter(c => c.held && (!c.unpublished || c.text !== '' || typeof readPath(view, c.source) !== 'number'));
  ok(heldWrong.length === 0, `${label}: a held cell is a blank over a published number`, JSON.stringify(heldWrong));
  const printed = (html.match(MONEY) || []).length;
  ok(printed === published.length, `${label}: no money is printed outside a sourced cell`, `${printed} amounts, ${published.length} sourced`);
  return cs;
}

console.log('1–2. Every amount is a named published value');
{
  const view = fullView();
  const c = fakeContainer();
  W.render(c, ctxOf([view]));
  const closed = proveSourced(c.innerHTML, view, 'Credit closed');
  ok(closed.length === 10 && closed.filter(x => !x.unpublished).length === 8
    && closed.filter(x => /cardMinimums/.test(x.source)).length === 0
    && closed.some(x => x.source === 'stackSummary.credit.totals.paidBack.amount' && x.unpublished)
    && closed.some(x => x.source === 'stackSummary.credit.totals.target.amount' && x.unpublished),
    'ten cells: eight published lines, and two withheld Credit cells because the Bills-minimum fallback rows are dashes; no card-minimum cell',
    closed.map(x => x.source + (x.unpublished ? ' withheld' : '')).join(', '));
  ok(/data-source="stackSummary.income.total.amount">\$3,000\.50</.test(c.innerHTML)
    && !/stackSummary\.surplus\.terms\.credit"/.test(c.innerHTML)
    && !/\$35\.25/.test(c.innerHTML)
    && /data-source="stackSummary.surplus.amount">\+\$865\.25</.test(c.innerHTML),
    'the Total and the Surplus print their full published amounts; the Credit deduction is not the header');
  ok(/<ul class="wf-cards" hidden>/.test(c.innerHTML), 'Credit starts closed');
  c.clickCredit();
  const open = proveSourced(c.innerHTML, view, 'Credit open');
  const cardCells = open.filter(x => /cardMinimums/.test(x.source));
  ok(cardCells.length === 0 && !/\$\s*(?:25|10)\b/.test(c.innerHTML.slice(c.innerHTML.indexOf('<ul class="wf-cards"'))),
    'opened, Credit lists one row per card but prints no Bills minimum: no published paid back or total exists here', JSON.stringify(cardCells));
  ok(/<b>Invented card A<\/b>/.test(c.innerHTML) && /<b>triangle<\/b>/.test(c.innerHTML),
    'each card row is named by its debt label, else its id');
  const cardRows = [...c.innerHTML.matchAll(/<li class="wf-card"[^>]*>([\s\S]*?)<\/li>/g)].map(m => m[1].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
  ok(cardRows.join('|') === 'Invented card A — / —|triangle — / —' && !/<small/.test(c.innerHTML),
    'each card row is its name and unavailable paid / total, never the minimum, no descriptor word (owner, 2026-12-02)', cardRows.join('|'));
  ok(/aria-expanded="true"/.test(c.innerHTML) && !/<ul class="wf-cards" hidden>/.test(c.innerHTML), 'the toggle reports itself open');
  c.clickCredit();
  ok(/<ul class="wf-cards" hidden>/.test(c.innerHTML), 'a second click closes it');
}

console.log('3. Unpublished values print nothing (F8)');
{
  // A saved close: income total kept, the lines withheld; the bills split and
  // the surplus withheld (as Forecast publishes them for a saved close).
  const line = { amount: null, trust: 'unavailable', reason: 'withheld' };
  const saved = fullView({ timelineRole: 'past', id: 'p-past', start: '2026-09-25', budgetHold: 750,
    stackSummary: {
      income: { dale: { ...line }, amanda: { ...line }, other: { ...line }, total: { amount: 2900, trust: 'calculated' } },
      bills: { mortgage: null, cardMinimums: null, other: null, trust: 'unavailable', reason: 'withheld' },
      surplus: { amount: null, terms: null, trust: 'unavailable', projected: false, reason: 'Surplus after deductions is unavailable.' },
    } });
  const c = fakeContainer();
  W.render(c, ctxOf([fullView(), saved], '2026-09-25'));
  const cs = proveSourced(c.innerHTML, saved, 'saved close');
  const blank = cs.filter(x => x.unpublished).map(x => x.source);
  ok(blank.length === 8 && cs.find(x => x.source === W.LINE_SOURCES.total).text === '$2,900'
    && cs.find(x => x.source === W.LINE_SOURCES.budget).text === '$750',
    'its withheld lines are blank; its published total and budget still print', blank.join(', '));
  ok(!/\$0(?![\d.,])/.test(c.innerHTML), 'nothing reads $0');
  ok(/disabled/.test(c.innerHTML) && /<ul class="wf-cards" hidden><\/ul>/.test(c.innerHTML), 'with no published minimums, Credit has no rows to open');
  const slab = /<div class="wf-slab[^"]*" data-row="surplus">([\s\S]*?)<\/div>\s*<\/section>/.exec(c.innerHTML);
  ok(slab && !/is unavailable|wf-reason/.test(c.innerHTML) && /<span class="wf-dash" role="img" aria-label="not available">\u2014<\/span>$/.test(slab[1])
    && slab[1].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() === '= Surplus after deductions \u2014',
    'a withheld surplus shows its name and a dash: no reason sentence, no amount', slab && slab[1]);
  const shown = fakeContainer();
  W.render(shown, ctxOf([fullView()]));
  const shownSlab = /<div class="wf-slab[^"]*" data-row="surplus">([\s\S]*?)<\/div>\s*<\/section>/.exec(shown.innerHTML);
  ok(shownSlab && !/wf-dash/.test(shownSlab[1]), 'a published surplus has no dash');
  // The Bills minimums are never a Credit figure: whether a card's minimum is published (mbna) or not (triangle), with no
  // published Credit row each card shows its name and unavailable paid / total (two dashes), never $0 and never the minimum.
  const gap = fullView();
  gap.stackSummary.bills.cardMinimums = [{ debtId: 'mbna', amount: 25 }, { debtId: 'triangle', amount: null }];
  const g = fakeContainer();
  W.render(g, ctxOf([gap]));
  proveSourced(g.innerHTML, gap, 'unpublished card minimum');
  const gapRows = [...g.innerHTML.matchAll(/<li class="wf-card"[^>]*>([\s\S]*?)<\/li>/g)].map(m => m[1]);
  const gapText = gapRows.map(r => r.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
  ok(gapRows.length === 2 && gapText.join('|') === 'Invented card A — / —|triangle — / —' && gapRows.every(r => (r.match(/class="wf-dash"/g) || []).length === 2)
    && !/\$0(?![\d.,])/.test(gapRows.join('')) && !/\$\s*25\b/.test(gapRows.join('')),
    'a card with no published Credit row shows two dashes, never $0 and never its Bills minimum (published or not)', gapText.join('|'));
  const none = fakeContainer();
  W.render(none, ctxOf([{ id: 'x', start: '2026-10-09', timelineRole: 'current' }]));
  ok(cells(none.innerHTML).every(x => x.unpublished) && !MONEY.test(none.innerHTML), 'a period with no stackSummary prints no amount at all');
  const missing = fakeContainer();
  W.render(missing, ctxOf([fullView()], 'no-such-period'));
  ok(/data-unpublished="true"/.test(missing.innerHTML) && !MONEY.test(missing.innerHTML), 'an unknown key selects no period and prints nothing');
}

console.log('4. Surplus or Deficit, from the published sign');
{
  const neg = fullView();
  neg.stackSummary.surplus.amount = -120.4;
  const html = W.html(ctxOf([neg]), {});
  ok(/Deficit after deductions/.test(html) && /class="wf-slab neg"/.test(html)
    && /data-source="stackSummary.surplus.amount">−\$120\.40</.test(html), 'a negative surplus reads Deficit after deductions, −$120.40');
  const zero = fullView();
  zero.stackSummary.surplus.amount = 0;
  ok(/Surplus after deductions/.test(W.html(ctxOf([zero]), {})) && /data-source="stackSummary.surplus.amount">\$0</.test(W.html(ctxOf([zero]), {})),
    'a published zero is a Surplus of $0 (it is published, so it prints)');
}

console.log('5. Period selection');
{
  const a = fullView({ id: 'pa', start: '2026-10-09', timelineRole: 'current' });
  const b = fullView({ id: 'pb', start: '2026-10-23', timelineRole: 'future' });
  ok(W.selectedView(ctxOf([a, b], '2026-10-23')) === b, 'by start date');
  ok(W.selectedView(ctxOf([a, b], 'pb')) === null, 'a key is a start date only: a view id selects nothing');
  ok(W.selectedView(ctxOf([b, a], null)) === a, 'with no key, the current period');
}

console.log('6. Shell registration');
ok(registered.length === 1 && registered[0][0] === 'waterfall' && registered[0][1] === W.render,
  'registers render with StackBlocks as "waterfall"');

console.log('7. A real Forecast recommendation (invented harness world)');
{
  const H = require('./acceptance/harness.js');
  const F = require('../public/forecast.js');
  const w = H.baseWorld();
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })];
  w.bills = [{ id: 'hydro', label: 'Invented hydro', amount: 90, frequency: 'monthly', day: 12, confidence: 'confirmed' }];
  w.obligations = [
    { id: 'inv-mortgage', label: 'Invented mortgage', debtId: 'mortgage', effect: 'payment', frequency: 'monthly', day: 16, amount: 300, confidence: 'confirmed', payingAccount: 'chequing-a' },
    { id: 'inv-card-a', label: 'Invented card A minimum', debtId: 'mbna', effect: 'payment', frequency: 'monthly', day: 15, amount: 25, confidence: 'confirmed', payingAccount: 'chequing-a' },
  ];
  const { data, packet, error } = H.dataOf(w);
  if (error) throw error;
  const rec = F.recommend(data.plan, w.asOf, { debts: data.debts, currentPeriodActuals: packet });
  let periods = 0;
  for (const view of rec.payPeriodViews || []) {
    const c = fakeContainer();
    W.render(c, { data, plan: data.plan, recommendation: rec, selectedPeriodKey: view.start, Forecast: F });
    c.clickCredit();
    const cs = cells(c.innerHTML);
    const bad = cs.filter(x => !x.unpublished && x.text !== fmtCell(x.source, readPath(view, x.source)));
    const leaked = (c.innerHTML.match(MONEY) || []).length !== cs.filter(x => !x.unpublished).length;
    if (!bad.length && !leaked) periods++;
  }
  ok(periods === (rec.payPeriodViews || []).length && periods > 3,
    `every period of the recommendation prints only its published values (${periods} periods)`);
}

console.log('8. No money arithmetic in the block');
{
  const src = fs.readFileSync(FILE, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  ok(!/\.reduce\(|Math\.|\bparseFloat\b|\bNumber\(/.test(src), 'no reduce, Math, parseFloat or Number() in the block');
  ok(!/\b(amount|value|v)\s*[-+*/]\s*[\w(]/.test(src.replace(/['"`][^'"`\n]*['"`]/g, '""')),
    'no figure is added, subtracted, multiplied or divided');
}

console.log('9. The design\'s marks: letter tiles on the income lines, card-colour swatches on the deductions');
{
  const out = W.html(ctxOf([fullView()]), {});
  const mark = row => { const m = new RegExp(`data-row="${row}"[^>]*>[\\s\\S]*?<span class="lab">(<span class="wf-av[^"]*"(?: style="--wf-k:var\\(--stack-([a-z]+)\\)")? aria-hidden="true">([^<]*)</span>)?`).exec(out); return m ? [m[1] ? 'mark' : '', m[2] || '', m[3] || ''] : null; };
  const got = Object.fromEntries(['dale', 'amanda', 'other', 'total', 'bills', 'budget', 'mortgage'].map(r => [r, mark(r)]));
  const credit = /data-row="credit"[\s\S]*?<span class="lab"><span class="wf-av wf-sw" style="--wf-k:var\(--stack-cards\)" aria-hidden="true"><\/span>Credit/.test(out);
  ok(got.dale.join() === 'mark,,D' && got.amanda.join() === 'mark,,A' && got.other.join() === 'mark,,$'
    && got.total.join() === ',,' && got.bills.join() === 'mark,bills,' && got.budget.join() === 'mark,budget,'
    && got.mortgage.join() === 'mark,mort,' && credit,
  'D, A and $ tiles on the income lines; bills, budget, mortgage and credit swatches; none on Total (all aria-hidden)', JSON.stringify(got));
}

console.log('10. The Mortgage line opens the mortgage sheet (owner, Dale, 2026-11-20: no Mortgage card)');
{
  const row = (over = {}) => Object.assign({ id: 'mortgage', debtId: 'mortgage', date: '2026-10-15', amount: 1000, paidState: 'not-paid' }, over);
  const lineOf = bills => { const out = W.html(ctxOf([fullView({ bills })]), {});
    const m = /<li class="wf-line[^"]*" data-row="mortgage">([\s\S]*?)<\/li>/.exec(out); return m ? m[1] : ''; };
  const keyOf = bills => { const m = /data-stack-sheet="([^"]*)"/.exec(lineOf(bills)); return m ? m[1] : null; };
  ok(keyOf([{ id: 'water', date: '2026-10-05', paidState: 'paid' }, row()]) === 'mortgage:mortgage@2026-10-15'
    && /<button type="button" class="wf-toggle"/.test(lineOf([row()])),
    'the line is a button keyed to the period\'s mortgage row, as the card row was (mortgage:<id>@<date>)');
  ok(keyOf([row({ id: 'm1', debtId: 'mortgage', date: '2026-10-20' })]) === 'mortgage:m1@2026-10-20',
    'a row named by its debt (debtId mortgage) is found the same way');
  ok(keyOf([row({ paidState: 'carried' })]) === null && keyOf([row({ paidState: undefined })]) === null
    && keyOf([row({ date: null })]) === null && keyOf([]) === null && keyOf(undefined) === null,
    'no tap without a published row: a carried row, no paid state, no date, or no bills leaves a plain line');
  ok(/data-source="stackSummary\.bills\.mortgage"/.test(lineOf([row()])) && /data-source="stackSummary\.bills\.mortgage"/.test(lineOf([])),
    'tappable or plain, the line prints the same published amount (stackSummary.bills.mortgage)');
  ok(keyOf([row({ id: 'a"b' })]) === 'mortgage:a&quot;b@2026-10-15', 'the key is escaped in the attribute');
  // A published mortgage obligation (the invented fixture's mortgageObligation, #1465) through the real Forecast: the
  // current period's line is a button keyed to its own mortgage row, and it prints the published amount, which is that
  // row's amount (the browser proof checks that the sheet it opens heads with the same printed value).
  const F = require('../public/forecast.js');
  const data = require('./fixtures/budget-surface-data').served({ mortgageObligation: true });
  const rec = F.recommend(data.plan, data.meta && data.meta.asOf, F.budgetRecommendInputs(data, { periods: null, settlementEvidence: null }));
  const view = (rec.payPeriodViews || []).find(v => v.role === 'active');
  const mort = view && (view.bills || []).find(r => r && (r.debtId === 'mortgage' || r.id === 'mortgage'));
  const out = W.html({ data, plan: data.plan, recommendation: rec, selectedPeriodKey: view && view.start, Forecast: F }, {});
  const line = (/<li class="wf-line[^"]*" data-row="mortgage">([\s\S]*?)<\/li>/.exec(out) || [])[1] || '';
  ok(!!mort && typeof view.stackSummary.bills.mortgage === 'number' && view.stackSummary.bills.mortgage > 0
    && view.stackSummary.bills.mortgage === mort.amount
    && line.includes(`data-stack-sheet="mortgage:${mort.id}@${mort.date}"`)
    && line.includes(`data-source="stackSummary.bills.mortgage">${fmtExact(mort.amount)}<`),
  'the fixture\'s real mortgage obligation: the current period\'s line opens its own row and prints that row\'s published amount',
  JSON.stringify({ published: view && view.stackSummary.bills.mortgage, row: mort && [mort.id, mort.date, mort.amount] }));
}

console.log('9. No date beside any Credit card name (owner, Dale, 2026-12-02; supersedes the 2026-11-21 minimum due date)');
{
  // Forecast's own marks on the view's bill rows, invented: dated occurrences exist for the cards, and none of them prints.
  const mark = (id, debt, date) => ({ id, date, label: id, amount: 10, stackBillPart: 'cardMinimum', stackBillDebtId: debt });
  const view = fullView({
    bills: [mark('a', 'mbna', '2026-10-12'), mark('t1', 'triangle', '2026-10-03'), mark('t2', 'triangle', '2026-10-17'),
      mark('u', 'undated', null), mark('m', 'bad', '10/05/2026'), { ...mark('o', 'other', '2026-10-09'), stackBillPart: 'other' }],
  });
  view.stackSummary.bills.cardMinimums = [{ debtId: 'mbna', amount: 25 }, { debtId: 'triangle', amount: 10 }, { debtId: 'undated', amount: 5 }];
  const html = W.html(ctxOf([view]), { creditOpen: true });
  const cardRows = [...html.matchAll(/<li class="wf-card"[^>]*>([\s\S]*?)<\/li>/g)].map(m => m[1].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
  ok(cardRows.length === 3 && !cardRows.some(row => /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? \d/.test(row)) && !/wf-due/.test(html),
    'a card with exactly one dated minimum prints no date; neither does any other card row', cardRows.join('|'));
  ok(!/\.wf-due|wf-caption|wf-check|wf-card-detail/.test(fs.readFileSync(path.join(__dirname, '..', 'public', 'stack-waterfall.css'), 'utf8')),
    'the date, caption, check and detail styles are gone');
}

console.log('11. A real Forecast recommendation whose operating plan is unavailable (C1 S4 B2)');
{
  // Replaces the classic page's printed "unavailable Plan surface lists no income, bills or budget dollars"
  // (test-plan-calendar-waterfalls.js section 18): with the operating plan unavailable Forecast publishes no income
  // or surplus for the current period, and the Stack waterfall must then print no amount for it, never $0.
  const H = require('./acceptance/harness.js');
  const F = require('../public/forecast.js');
  const w = H.baseWorld();
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })];
  const { data, packet, error } = H.dataOf(w);
  if (error) throw error;
  const base = { debts: data.debts, currentPeriodActuals: packet };
  const trusted = F.recommend(data.plan, w.asOf, base);
  const unavailable = F.recommend(data.plan, w.asOf, Object.assign({ operatingPlan: 'unavailable', operatingPlanNote: 'Current plan unavailable. The dated opening is stale.' }, base));
  const render = (rec, view, mod) => {
    const c = fakeContainer();
    (mod || W).render(c, { data, plan: data.plan, recommendation: rec, selectedPeriodKey: view.start, Forecast: F });
    return c.innerHTML;
  };
  const activeOf = rec => rec.payPeriodViews.find(v => v.role === 'active');
  const aT = activeOf(trusted), aU = activeOf(unavailable);
  ok(unavailable.operatingPlanUnavailable === true && aU.stackSummary.income.total.amount == null && aU.stackSummary.surplus.amount == null
      && aT.stackSummary.income.total.amount === 1400,
    'independent facts: the trusted current period publishes $1,400 income, the unavailable one publishes none');
  const htmlT = render(trusted, aT), htmlU = render(unavailable, aU);
  ok(/\$1,400/.test(htmlT), 'control: the trusted current period prints its $1,400 income');
  ok(!MONEY.test(htmlU) && cells(htmlU).every(x => x.unpublished), 'the unavailable current period prints no amount at all (MONEY pattern, every cell blank)');
  MONEY.lastIndex = 0;
  ok(!/\$0(?![\d.,])/.test(htmlU), 'and nothing reads $0');
  let periods = 0;
  for (const view of unavailable.payPeriodViews) {
    const html = render(unavailable, view);
    const cs = cells(html);
    const bad = cs.filter(x => !x.unpublished && x.text !== fmtCell(x.source, readPath(view, x.source)));
    // A $0 target published only because new charges are unknown is a blank (dash) cell by design, like the Credit stack's.
    const unknownZeroTarget = x => /\.target\.amount$/.test(x.source) && (t => !!t && t.amount === 0 && Array.isArray(t.reasons)
      && t.reasons.includes('new-charges-unavailable'))(readPath(view, x.source.replace(/\.amount$/, '')));
    const heldTotal = x => x.held && x.source === 'stackSummary.credit.totals.target.amount';
    const blankBad = cs.filter(x => x.unpublished && typeof readPath(view, x.source) === 'number' && !unknownZeroTarget(x) && !heldTotal(x));
    if (!bad.length && !blankBad.length && (html.match(MONEY) || []).length === cs.filter(x => !x.unpublished).length) periods++;
  }
  ok(periods === unavailable.payPeriodViews.length, 'every period of the unavailable recommendation prints only its published values (' + periods + ' periods)');
  // Mutation: print an unpublished amount as 0; the unavailable current period then shows money and the test above fails.
  const src = fs.readFileSync(FILE, 'utf8');
  const from = ["return isAmount(value)\n      ?", "escape(money(value, { signed, cents: true }))"];
  ok(from.every(f => src.split(f).length === 2), 'the mutation targets appear once');
  const mutated = src.replace(from[0], 'return true\n      ?').replace(from[1], 'escape(money(value || 0, { signed, cents: true }))');
  const Module = require('node:module');
  const mm = new Module(FILE);
  mm.filename = FILE;
  mm.paths = Module._nodeModulePaths(path.dirname(FILE));
  mm._compile(mutated, FILE);
  const mutantHtml = render(unavailable, aU, mm.exports);
  MONEY.lastIndex = 0;
  ok(MONEY.test(mutantHtml), 'mutant: printing an unpublished amount as $0 shows money on the unavailable period and is caught');
  MONEY.lastIndex = 0;
}

console.log('12. Surplus subtracts linked savings-item spending, so the waterfall prints that row (lead, run 5 Track A; bug hunt 3 finding 7)');
{
  // The rows the page prints, read back out of the markup: data-row, operator, source and printed text of each line's first cell.
  const rowsOf = html => [...html.matchAll(/<li class="wf-line[^"]*" data-row="([^"]*)">([\s\S]*?)<\/li>/g)].map(m => {
    const op = /<span class="op" aria-hidden="true">([^<]*)<\/span>/.exec(m[2]);
    const spans = [...m[2].matchAll(/<span class="n[^"]*" data-source="([^"]+)"([^>]*)>([^<]*)<\/span>/g)];
    const cell = spans.find(span => span[1] === 'stackSummary.credit.totals.target.amount') || spans[0];
    const unpublished = cell && /data-unpublished/.test(cell[2]);
    return { row: m[1], op: op ? op[1] : null, source: cell ? cell[1] : null, text: !cell || unpublished ? null : unescape(cell[3]) };
  });
  const slabOf = html => { const m = /data-row="surplus">[\s\S]*?data-source="([^"]+)"[^>]*>([^<]*)</.exec(html); return m ? { source: m[1], text: unescape(m[2]) } : null; };
  // Independent of the block: total income, less every printed row marked −, is the Surplus.
  const printedAmount = t => t ? Number(t.replace('−', '-').replace(/[$,]/g, '')) : null;
  const sumsOnScreen = html => {
    const rows = rowsOf(html).filter(r => r.text !== null);
    const total = rows.find(r => r.row === 'total');
    const slab = slabOf(html);
    const minusRows = rows.filter(r => r.op === '−');
    const credit = minusRows.find(r => r.row === 'credit');
    return { total: total ? printedAmount(total.text) : null,
      minus: minusRows.filter(r => r.row !== 'credit').map(r => printedAmount(r.text)),
      credit: credit && credit.text != null ? printedAmount(credit.text) : null,
      surplus: slab ? printedAmount(slab.text) : null };
  };
  const cents = amount => Math.round(amount * 100);
  // The Credit line prints the rows total, or a dash when a shown row holds it. The Surplus still closes on its published Credit term.
  const reconciles = (s, creditTerm) => [s.total, s.surplus, creditTerm, ...s.minus].every(Number.isFinite)
    && cents(s.total) - s.minus.reduce((sum, amount) => sum + cents(amount), 0) - cents(creditTerm) === cents(s.surplus);

  // Invented: $1,400 income, $400 Budget, $200 linked savings item, nothing else, so Surplus is +$800.
  const withItem = () => {
    const v = fullView();
    v.budgetHold = 400;
    v.stackSummary.income = { dale: { amount: 1400, trust: 'calculated' }, amanda: { amount: 0, trust: 'calculated' },
      other: { amount: 0, trust: 'calculated' }, total: { amount: 1400, trust: 'calculated' } };
    v.stackSummary.bills = { mortgage: 0, cardMinimums: [], other: 0, trust: 'calculated' };
    v.stackSummary.surplus = { amount: 800, terms: { income: 1400, bills: 0, household: 400, mortgage: 0, credit: 0, savingsItemSpending: 200 },
      trust: 'calculated', projected: false };
    return v;
  };
  const noItem = () => {
    const v = withItem();
    v.stackSummary.surplus = { amount: 1000, terms: { income: 1400, bills: 0, household: 400, mortgage: 0, credit: 0 }, trust: 'calculated', projected: false };
    return v;
  };

  const view = withItem();
  const out = W.html(ctxOf([view]), {});
  const rows = rowsOf(out);
  const item = rows.find(r => r.row === 'savings-item');
  ok(!!item && item.op === '−' && item.source === 'stackSummary.surplus.terms.savingsItemSpending' && item.text === '$200'
    && item.source === W.LINE_SOURCES.savingsItem,
  'the row prints the published term, $200, as a − line, read from stackSummary.surplus.terms.savingsItemSpending', JSON.stringify(item));
  ok(/data-row="savings-item"><span class="op" aria-hidden="true">−<\/span><span class="lab">Savings items<\/span>/.test(out),
    'it is labelled Savings items (the name the Budget page already uses)');
  const order = rows.map(r => r.row).join(',');
  ok(order === 'dale,amanda,other,total,bills,budget,mortgage,credit,savings-item', 'it sits after Credit, before the Surplus slab', order);
  const sums = sumsOnScreen(out);
  ok(JSON.stringify(sums) === JSON.stringify({ total: 1400, minus: [0, 400, 0, 200], credit: null, surplus: 800 })
    && view.stackSummary.surplus.terms.credit === 0 && reconciles(sums, 0),
    'the repro: $1,400 − $0 − $400 − $0 − $200 = +$800; the Credit line has no rows total and its published term is 0', JSON.stringify(sums));
  // Money on the block is still only in sourced cells (nothing computed or printed outside a published value).
  proveSourced(out, view, 'with a savings-item term');

  // The trust is Surplus's own: an estimated Surplus makes the row soft, exactly as the Surplus figure is.
  globalThis.StackBlocks.estClass = trust => (trust === 'estimated' ? ' est' : '');
  const cellClass = (html, source) => { const m = new RegExp(`<span class="n( est)?" data-source="${source.replace(/\./g, '\\.')}"`).exec(html); return m ? m[1] || '' : null; };
  const soft = withItem();
  soft.stackSummary.surplus.trust = 'estimated';
  const softOut = W.html(ctxOf([soft]), {});
  ok(cellClass(softOut, 'stackSummary.surplus.terms.savingsItemSpending') === ' est' && cellClass(softOut, 'stackSummary.surplus.amount') === ' est'
    && cellClass(out, 'stackSummary.surplus.terms.savingsItemSpending') === '' && cellClass(out, 'stackSummary.surplus.amount') === '',
  'the row carries the trust Surplus carries (stackSummary.surplus.trust): estimated is soft on both, calculated on neither');
  delete globalThis.StackBlocks.estClass;

  // A zero or absent term: no row, and the markup is exactly what it was without the term (byte-identical to main's output).
  const absent = W.html(ctxOf([noItem()]), {});
  const zeroView = noItem();
  zeroView.stackSummary.surplus.terms.savingsItemSpending = 0;
  const zero = W.html(ctxOf([zeroView]), {});
  ok(!/savings-item|Savings items/.test(absent) && !/savings-item|Savings items/.test(zero) && zero === absent,
    'with no term, or a zero term, no row appears and the two outputs are byte-identical');
  ok(/data-row="credit">[\s\S]*?<\/ul><\/li>\n  <\/ul>\n  <div class="wf-slab" data-row="surplus">/.test(absent),
    'the markup around where the row would go is the pre-change shape: the Credit item, the closing list, then the slab');
  const nullView = noItem();
  nullView.stackSummary.surplus.terms.savingsItemSpending = null;
  ok(W.html(ctxOf([nullView]), {}) === absent, 'a non-numeric term prints no row either');
  const withheld = withItem();
  withheld.stackSummary.surplus = { amount: null, terms: null, trust: 'unavailable', projected: false, reason: 'withheld' };
  ok(!/savings-item/.test(W.html(ctxOf([withheld]), {})), 'a withheld Surplus (terms null) prints no savings-item row');
  withheld.stackSummary.surplus.deductions = { credit: 0, savingsItemSpending: 200, savingsItemSpendingTrust: 'calculated' };
  const independent = W.html(ctxOf([withheld]), {});
  ok(/data-source="stackSummary\.surplus\.deductions\.savingsItemSpending">\$200</.test(independent)
    && !/stackSummary\.surplus\.deductions\.credit"/.test(independent)
    && /stackSummary\.credit\.totals\.target\.amount" data-unpublished="true"/.test(independent)
    && withheld.stackSummary.surplus.deductions.credit === 0
    && sumsOnScreen(independent).surplus === null,
  'an unavailable close keeps the independently published Savings item; the Credit line prints no deduction and no rows total');
  // A last recorded snapshot prints no Savings items line even when a savings item is published beside it: the snapshot
  // carries no formula and no term, and today's deduction never sits beside it.
  const snapItem = withItem();
  snapItem.stackSummary.surplus = { amount: 60, terms: null, trust: 'estimated', projected: false, basis: 'last-recorded-snapshot',
    asOf: '2030-01-25', deductions: { credit: 0, savingsItemSpending: 200, savingsItemSpendingTrust: 'calculated' } };
  const snapOut = W.html(ctxOf([snapItem]), {});
  ok(!/savings-item|Savings items/.test(snapOut) && !/\$200/.test(snapOut) && /As of Jan 25/.test(snapOut),
    'a snapshot period prints no Savings items line and no deduction amount, whatever deductions are published');

  // A real Forecast recommendation (invented harness world: $1,400 payroll, $400 Budget hold, a linked $200 savings item).
  {
    const H = require('./acceptance/harness.js');
    const F = require('../public/forecast.js');
    const w = H.baseWorld();
    w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })];
    w.commitments = [{ id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 600, confidence: 'confirmed', sinkingFund: true }];
    w.savingsPool = { value: 1000 };
    w.links = [{ categoryId: 106, goalRef: { kind: 'commitment', id: 'trip' }, occurrenceDate: '2026-11-20', effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' }];
    w.transactions.push(H.lm({ date: '2026-10-12', amount: 200, category: 106, account: 'chequing-a', payee: 'Invented outfitter' }));
    const { data, packet, error } = H.dataOf(w);
    if (error) throw error;
    const rec = F.recommend(data.plan, w.asOf, { debts: data.debts, currentPeriodActuals: packet });
    const cur = rec.payPeriodViews.find(v => v.start === '2026-10-09');
    const render = (v, mod) => (mod || W).html({ data, plan: data.plan, recommendation: rec, selectedPeriodKey: v.start, Forecast: F }, {});
    const s = sumsOnScreen(render(cur));
    ok(cur && cur.stackSummary.surplus.terms.savingsItemSpending === 200 && cur.stackSummary.surplus.amount === 800
      && s.total === 1400 && s.surplus === 800 && s.minus.includes(200) && reconciles(s, cur.stackSummary.surplus.terms.credit),
    'on the real Forecast publication: the printed rows plus the published Credit term add up to the +$800 Surplus', JSON.stringify([cur && cur.stackSummary.surplus, s]));
    let checked = 0, withheld = 0;
    const broke = [];
    for (const v of rec.payPeriodViews) {
      const t = sumsOnScreen(render(v));
      if (v.stackSummary.surplus.amount === null) {
        withheld++;
        if (t.surplus !== null) broke.push([v.start, t]);
        continue;
      }
      checked++;
      const creditTerm = v.stackSummary.surplus.terms && v.stackSummary.surplus.terms.credit;
      if (!reconciles(t, creditTerm)) broke.push([v.start, t]);
    }
    ok(checked > 0 && withheld > 0 && broke.length === 0,
      `published results reconcile (${checked}) and withheld results stay blank (${withheld})`, JSON.stringify(broke));
  }

  // Mutants: dropping the row fails the reconciliation; printing a zero term changes the zero-term markup; a wrong source fails.
  const src = fs.readFileSync(FILE, 'utf8');
  const Module = require('node:module');
  const mutantOf = (from, to) => {
    ok(src.split(from).length === 2, `the mutation target appears once: ${from.slice(0, 40)}`);
    const mm = new Module(FILE);
    mm.filename = FILE;
    mm.paths = Module._nodeModulePaths(path.dirname(FILE));
    mm._compile(src.replace(from, to), FILE);
    return mm.exports;
  };
  const dropped = mutantOf('isAmount(itemTerm) && itemTerm !== 0', 'false');
  const droppedHtml = dropped.html(ctxOf([view]), {});
  ok(!reconciles(sumsOnScreen(droppedHtml), 0) && !/savings-item/.test(droppedHtml),
    'mutant: dropping the row leaves $1,400 − $0 − $400 − $0 − $0 ≠ +$800, and the reconciliation fails', JSON.stringify(sumsOnScreen(droppedHtml)));
  const zeroRow = mutantOf('isAmount(itemTerm) && itemTerm !== 0', 'isAmount(itemTerm)');
  ok(/savings-item/.test(zeroRow.html(ctxOf([zeroView]), {})) && zeroRow.html(ctxOf([zeroView]), {}) !== absent,
    'mutant: printing a zero term adds a row, which the byte-identical check above catches');
  const wrongSource = mutantOf("savingsItem: 'stackSummary.surplus.terms.savingsItemSpending'", "savingsItem: 'stackSummary.surplus.terms.household'");
  ok(!reconciles(sumsOnScreen(wrongSource.html(ctxOf([view]), {})), 0), 'mutant: reading the wrong published term fails the reconciliation');
}

async function proveOverduePayroll() {
  const assert = require('node:assert/strict');
  const vm = require('node:vm');
  const H = require('./acceptance/harness');
  const Live = require('../scripts/live-plan');
  const { loadStackPage } = require('./lib/budget-page-harness');

  const payday = '2026-10-09'; // Friday. Mon Oct 12 is day 1; Tue Oct 13 is day 2.
  const credit = (date, amount, pending = false) => H.lm({
    date, amount: -amount, pending, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer',
  });

  function recurringMatch(world, deposit) {
    const item = '7400091';
    deposit.recurring_id = Number(item);
    Object.assign(world.identityRules[0], {
      lunchMoneyRecurringIds: [item], settlementFrom: 'lunchmoney-matched-occurrences',
    });
    world.recurringItems = {
      status: 'read',
      read: {
        unexpectedPaginationEvidence: false,
        requestedWindow: { startDate: '2026-10-01', endDate: '2026-11-30' },
        items: [{ providerId: item, status: 'reviewed', unavailableFields: [],
          criteria: { startDate: payday, endDate: null, granularity: 'week', quantity: 2,
            anchorDate: payday, amount: '1400.0000', currency: 'CAD', plaidAccountId: '9001', manualAccountId: null },
          matches: { expectedOccurrenceDates: [payday, '2026-10-23'], missingTransactionDates: ['2026-10-23'],
            foundTransactions: [{ date: deposit.date, transactionId: deposit.id }] },
        }],
      },
    };
  }

  async function render(asOf, transactions = [], { recurring = false, unknown = false } = {}) {
    const world = H.baseWorld(asOf);
    world.transactions = transactions;
    for (const tx of transactions) if (!tx.is_pending) world.accounts[0].value -= Number(tx.amount);
    if (recurring) recurringMatch(world, transactions[0]);
    if (unknown) world.income[0].amount = null;
    H.productionOpening(world);
    const payload = H.rawPayload(world);
    payload.fetchedAt = asOf + 'T15:00:00.000Z'; // 08:00 Pacific on every invented date here.
    for (const account of payload.plaid_accounts) account.balance_last_update = asOf + 'T14:59:00.000Z';
    const { data } = Live.fromObservation({ data: H.canonicalOf(world, H.planOf(world)), payload,
      accountMap: H.accountMapOf(world), identity: H.identityOf(world) });
    const page = await loadStackPage({ data });
    assert.equal(page.status(), 'rendered', asOf);
    const view = page.context().recommendation.payPeriodViews.find(v => v.timelineRole === 'current');
    assert.equal(page.selectedKey(), view.start, asOf);
    return { data, page, view, payroll: view.income.find(row => row.id === 'payroll') };
  }

  function expectWaterfall(page, incomeCents, label) {
    // Only $300 groceries and $100 restaurants in the invented fixture.
    const surplusCents = incomeCents == null ? null : incomeCents - (30_000 + 10_000);
    const markup = page.blockHtml('waterfall');
    const sourced = new Map(cells(markup).map(cell => [cell.source, cell]));
    for (const [key, amount] of [['dale', incomeCents], ['total', incomeCents], ['surplus', surplusCents]]) {
      const cell = sourced.get(W.LINE_SOURCES[key]);
      assert.ok(cell, label + ' ' + key);
      assert.equal(cell.unpublished, amount == null, label + ' ' + key);
      assert.equal(cell.text, amount == null ? '' : fmtExact(amount / 100, key === 'surplus'), label + ' ' + key);
    }
    if (incomeCents == null) assert.match(markup, /Surplus after deductions<\/div>[^\n]*class="wf-dash"[^>]*>\u2014<\/span>/u, label);
  }

  for (const day of [payday, '2026-10-12']) {
    const { page, payroll } = await render(day);
    assert.equal(payroll.depositStatus, undefined);
    assert.equal(payroll.actual, null);
    expectWaterfall(page, 140_000, day + ' within the payday allowance');
  }

  for (const [day, deposits, businessDaysLate] of [
    ['2026-10-13', [], 2],
    ['2026-10-14', [], 3],
    ['2026-10-14', [credit('2026-10-12', 1400, true)], 3],
  ]) {
    const { page, view, payroll } = await render(day, deposits);
    assert.equal(payroll.depositStatus, 'to-confirm');
    assert.equal(payroll.businessDaysLate, businessDaysLate);
    assert.equal(payroll.actual, null);
    assert.equal(payroll.pendingDepositHint === true, deposits.length > 0);
    expectWaterfall(page, null, day + ' unreceived');
    assert.equal(view.stackSummary.billsAccount.now.amount, 2000);
    assert.equal(view.budgetHold, 400);
    assert.match(page.blockHtml('cards'), /data-stack-card="billsacct"[^>]*><summary[^>]*>[^\n]*?\$2,000</);
    assert.equal(cells(page.blockHtml('waterfall')).find(cell => cell.source === W.LINE_SOURCES.budget).text, '$400');
    assert.equal(view.incomeTotal, 1400);
    assert.equal(view.incomeTrust, 'estimated');
    const classic = vm.runInContext(`calendarIncomeHtml(
      StackBlocks.context().recommendation.payPeriodViews.find(view => view.timelineRole === 'current'))`, page.sandbox);
    assert.match(classic, /data-income-status="to-confirm"/);
    assert.match(classic, /data-payday-balance-amount>\$1,400\.00</);
    assert.equal(page.selectPeriod('2026-10-23'), '2026-10-23');
    expectWaterfall(page, 140_000, 'next pay period');
  }

  for (const [day, recurring] of [['2026-10-12', false], ['2026-10-13', true]]) {
    const { data, page, payroll } = await render('2026-10-14', [credit(day, 1350)], { recurring });
    assert.equal(payroll.actual, -1350);
    assert.equal(payroll.planned, 1400);
    assert.equal(payroll.status, 'received');
    assert.equal(payroll.depositStatus, undefined);
    const receipts = data.liveOverlay.currentPeriodActuals.representedActuals.filter(row => row.id === 'payroll');
    assert.deepEqual(receipts.map(row => [row.date, row.postedOn, row.actual]), [[payday, day, -1350]]);
    expectWaterfall(page, 135_000, day + ' qualified short deposit');
  }

  const beyond = await render('2026-10-14', [credit('2026-10-13', 1350)]);
  expectWaterfall(beyond.page, null, 'out-of-window credit without recurring qualification');
  const unknown = await render('2026-10-14', [], { unknown: true });
  expectWaterfall(unknown.page, null, 'unknown scheduled income');
  const ambiguous = await render('2026-10-27', [
    credit(payday, 1400), credit('2026-10-22', 1400), credit('2026-10-24', 1400),
  ]);
  assert.equal(ambiguous.data.liveOverlay.operatingPlan, 'live');
  assert.equal(ambiguous.payroll.actual, null);
  assert.equal(ambiguous.payroll.depositStatus, 'to-confirm');
  assert.equal(ambiguous.view.incomeTrust, 'estimated');
  expectWaterfall(ambiguous.page, null, 'ambiguous payroll keeps incumbent hold-off');
  ok(true, 'the real Stack qualifies overdue payroll and Surplus against the independent invented ledger');
}

proveOverduePayroll().then(() => {
  console.log(failures ? `\n${failures} of ${checks} FAILED` : `\nAll ${checks} stack waterfall checks passed`);
  process.exitCode = failures ? 1 : 0;
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
