'use strict';
/* Stack page: a household budget category sheet prints the figures Forecast published for it, and nothing else
 * (C1 S4 B1: the replacement proof for the classic Household Budget markup assertions about Spent, Planned and
 * Remaining, which retire with the classic page).
 *
 *   1. hand-built rows: spent / budget in the headline and Over (only when over budget) as published, to the whole dollar, and
 *      never a Left row (the manual says not to show one);
 *   2. a figure Forecast did not publish prints nothing: never $0, and never a number made from other data (the live
 *      overlay's transactions, a recon list) when Spent is withheld; a published $0 prints $0;
 *      RP-BUDGET re-point (rule 3.1-1, uncertainty stays local: unsupported amounts show a dash, zero only when
 *      verified): an unpublished Spent in the headline is now the dash (role="img", aria-label "not available"),
 *      never an empty slot and never $0. The budget and Over slots are unchanged (nothing printed when unpublished).
 *   3. on every invented figures input, every household budget row of every pay period: the printed Spent, budget and
 *      Over equal the published values; a completed period needs a saved close for its target. Formatting
 *      is independent (whole dollars, half away from zero);
 *   4. mutation: the sheet source with each figure-affecting break fails this test (so the proof can fail).
 *
 * The transaction list under a sheet is test-stack-budget-transactions. Invented data only.
 * `node test/test-stack-budget-sheet-figures.js` */
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };

function loadWith(sheetSource) {
  const ctx = { console: { log() {}, warn() {}, error() {}, info() {} }, URLSearchParams, Intl, Map, WeakMap, Number, String, Object, Array, JSON, Math, Date,
    location: { search: '' }, document: { addEventListener: () => {}, getElementById: () => null } };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('public/stack-shell.js'), ctx);
  vm.runInContext(read('public/display-name.js'), ctx); // public/index.html loads it before the sheet, which names each purchase by it
  vm.runInContext(sheetSource, ctx);
  return ctx;
}
const sheetFor = win => (view, id, extra = {}) => win.StackSheet.html(
  Object.assign({ recommendation: { payPeriodViews: [view] }, selectedPeriodKey: view.start }, extra), 'budget:' + id);

// The independent formatter: a published number to whole dollars, half away from zero, a true minus, '' for anything
// that is not a published number. Written here so the sheet's own formatter is not the oracle.
const whole = v => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '';
  const cents = Math.round(Math.abs(v) * 100);
  const dollars = Math.floor(cents / 100) + (cents % 100 >= 50 ? 1 : 0);
  const text = '$' + dollars.toLocaleString('en-CA');
  return dollars === 0 ? text : (v < 0 ? '−' : '') + text;
};
// 3.1-1: the headline Spent of an unpublished figure is the dash, not '' and not $0.
const spentWhole = v => (typeof v === 'number' && Number.isFinite(v)) ? whole(v) : '—';
// What the sheet printed: the headline's Spent and budget, and the rows below it (Over, or none).
function printed(html) {
  // The headline Spent is either plain text or the 3.1-1 dash (<span role="img" aria-label="not available">—</span>).
  const big = /<div class="stack-sheet-big stack-n"><span[^>]*>(?:<span role="img" aria-label="not available">(—)<\/span>|([^<]*))<\/span>(?:<i[^>]*> \/ ([^<]*)<\/i>)?<\/div>/.exec(html);
  const dts = [...html.matchAll(/<div><dt[^>]*>([^<]*)<\/dt><dd[^>]*>([^<]*)<\/dd><\/div>/g)].map(m => [m[1], m[2]]);
  const spent = big ? (big[1] ?? big[2]) : null;
  const spentMarkup = big?.[1] === '—' ? 'marked-dash' : spent === '—' ? 'plain-dash' : 'text';
  return { spent, spentMarkup, budget: big ? (big[3] ?? '') : null, rows: dts };
}
const view = (rows, over = {}) => Object.assign({ start: '2031-03-01', householdBudget: rows }, over);
const row = (over = {}) => Object.assign({ id: 'groceries', label: 'Groceries', spent: 75.75, planned: 500, remaining: 424.25, overspend: 0 }, over);
const expected = (r, v) => {
  const over = typeof r.overspend === 'number' && r.overspend > 0;
  const completed = [v.role, v.timelineRole].some(kind => kind === 'lookback' || kind === 'past') || v.lookback === true;
  const budget = completed && v.capturedClose?.source !== 'period-history' ? '' : whole(r.planned);
  return { spent: spentWhole(r.spent), spentMarkup: spentWhole(r.spent) === '—' ? 'marked-dash' : 'text', budget,
    rows: over ? [['Over', whole(r.overspend)]] : [] }; // never a Left row (manual 10.2)
};

// Every claim of this test, as a list of problems for a given sheet source ([] means the sheet printed exactly what
// Forecast published). Run on the real sheet, and again on each mutant, which must produce at least one.
function problems(sheetSource) {
  const win = loadWith(sheetSource);
  const sheet = sheetFor(win);
  const bad = [];
  const check = (what, r, extra, state) => {
    const v = view([r], state);
    const got = printed(sheet(v, r.id, extra));
    const want = expected(r, v);
    if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(what + ': printed ' + JSON.stringify(got) + ' expected ' + JSON.stringify(want));
  };
  check('published', row());
  check('uncaptured lookback with a rebuilt target', row({ remaining: null }), {}, { role: 'lookback' });
  check('uncaptured past marker with a rebuilt target', row({ remaining: null }), {}, { timelineRole: 'past' });
  check('captured lookback with its saved target', row({ planned: 230, remaining: null }), {},
    { role: 'lookback', capturedClose: { source: 'period-history' } });
  check('half away from zero', row({ spent: 2.5, planned: 7.5, remaining: 5 }));
  check('refund-negative remaining', row({ spent: 600, planned: 500, remaining: -100, overspend: 0 }));
  // Forecast's published Left is not always budget minus spent (held amounts, carried funds): the sheet prints the published figure.
  check('published Left differs from budget minus spent', row({ spent: 100, planned: 500, remaining: 250 }));
  check('over budget', row({ spent: 1100, planned: 900, remaining: 0, overspend: 200 }));
  // A category with no planned allowance must still show the published
  // spending and overage; zero is a real plan, not a missing denominator.
  check('zero-plan overspend', row({ spent: 25, planned: 0, remaining: 0, overspend: 25 }));
  check('Over is the published figure, not Spent minus budget', row({ spent: 600, planned: 500, remaining: 0, overspend: 90 }));
  check('published zero spent', row({ spent: 0, planned: 900, remaining: 900, recon: [] }));
  check('spent withheld (null)', row({ spent: null, planned: 900, remaining: 900, withheldReason: 'coverage lost' }));
  check('no plan published', row({ planned: null, remaining: null }));
  // The live overlay's transactions and a recon list are in the context, but Spent is withheld: nothing printed is
  // made from them (the classic page summed overlay rows into a list; the Stack page reads Forecast's figures only).
  const overlay = { data: { liveOverlay: { currentPeriodActuals: { transactions: [{ id: 'tx-o', amount: 61.37, date: '2031-03-05' }] } } } };
  check('withheld Spent beside overlay transactions', row({ spent: null, planned: 900, remaining: 900, withheldReason: 'coverage lost',
    recon: [{ date: '2031-03-05', amount: 61.37, displayedPayee: 'Overlay shop', pending: false }], reconMatchesSpent: true }), overlay);
  return bad;
}

const sheetSource = read('public/stack-sheet.js');

console.log('1. Published rows print as published');
{
  const win = loadWith(sheetSource); const sheet = sheetFor(win);
  const p = printed(sheet(view([row()]), 'groceries'));
  ok(p.spent === '$76' && p.budget === '$500' && p.rows.length === 0, 'Spent and budget print as published, to the whole dollar, with no Left row', JSON.stringify(p));
  const over = printed(sheet(view([row({ spent: 1100, planned: 900, remaining: 0, overspend: 200 })]), 'groceries'));
  ok(JSON.stringify(over.rows) === '[["Over","$200"]]', 'an overspent category prints Over with the published overspend and no Left row', JSON.stringify(over));
  const zeroPlanHtml = sheet(view([row({ spent: 25, planned: 0, remaining: 0, overspend: 25 })]), 'groceries');
  const zeroPlan = printed(zeroPlanHtml);
  ok(zeroPlan.spent === '$25' && zeroPlan.budget === '$0'
    && JSON.stringify(zeroPlan.rows) === '[["Over","$25"]]' && !/NaN|Infinity/.test(zeroPlanHtml),
  'zero plan: the published Spent and Over survive without invalid arithmetic', JSON.stringify(zeroPlan));
}

console.log('2. An unpublished figure prints nothing');
{
  const win = loadWith(sheetSource); const sheet = sheetFor(win);
  const withheld = printed(sheet(view([row({ spent: null, planned: 900, remaining: 900, withheldReason: 'coverage lost' })]), 'groceries'));
  // RP-BUDGET re-point, rule 3.1-1: hand value for an unpublished Spent is the dash, not '' and not $0.
  ok(withheld.spent === '—' && withheld.spentMarkup === 'marked-dash' && withheld.budget === '$900', 'a withheld Spent prints the dash (not $0, not an empty slot), beside the published budget', JSON.stringify(withheld));
  const overlay = { data: { liveOverlay: { currentPeriodActuals: { transactions: [{ id: 'tx-o', amount: 61.37 }] } } } };
  const html = sheet(view([row({ spent: null, planned: 900, remaining: 900, withheldReason: 'coverage lost' })]), 'groceries', overlay);
  const plain = html.replace('<span role="img" aria-label="not available">—</span>', '—');
  ok(printed(plain).spentMarkup === 'plain-dash', 'a plain dash is a distinct rendering shape');
  ok(!/61|\$39|\$839/.test(html.replace(/<[^>]*>/g, ' ')), 'no number made from the live overlay\'s transactions appears when Spent is withheld');
  const zero = printed(sheet(view([row({ spent: 0, planned: 900, remaining: 900, recon: [] })]), 'groceries'));
  ok(zero.spent === '$0', 'a published $0 prints $0', JSON.stringify(zero));
  const noPlan = printed(sheet(view([row({ planned: null, remaining: null })]), 'groceries'));
  ok(noPlan.budget === '' && noPlan.rows.length === 0, 'an unpublished budget prints nothing', JSON.stringify(noPlan));
}

console.log('3. Every household budget row on every invented figures input');
{
  const F = require('../public/forecast.js');
  const Snap = require('../scripts/figures-snapshot.js');
  const win = loadWith(sheetSource); const sheet = sheetFor(win);
  let rows = 0, withheldRows = 0, overRows = 0, skipped = 0, leftDiffers = 0;
  for (const inp of Snap.loadInventedInputs()) {
    const data = structuredClone(inp.doc.data);
    const rec = F.recommend(data.plan, data.meta.asOf, Snap.pageOptions(data, inp.doc.periods == null ? null : structuredClone(inp.doc.periods)));
    for (const v of rec.payPeriodViews) {
      for (const item of Array.isArray(v.householdBudget) ? v.householdBudget : []) {
        if (!item || item.id == null) continue;
        const html = sheet(JSON.parse(JSON.stringify(v)), item.id);
        if (html == null) { skipped++; continue; }
        const got = printed(html), want = expected(item, v);
        assert.deepStrictEqual(got, want, `${inp.id} ${v.start} ${item.id}`);
        rows++;
        if (typeof item.spent !== 'number') withheldRows++;
        if (item.overspend > 0) overRows++;
        if (typeof item.spent === 'number' && typeof item.planned === 'number' && typeof item.remaining === 'number'
          && Math.abs((item.planned - item.spent) - item.remaining) > 0.5) leftDiffers++;
      }
    }
  }
  ok(rows >= 50, 'the corpus has many rows, so the comparison is not vacuous (' + rows + ' rows, ' + withheldRows + ' with Spent unpublished, ' + overRows + ' over budget)');
  ok(withheldRows > 0 && overRows > 0, 'the corpus includes both unpublished-Spent and over-budget rows');
  ok(skipped === 0, 'every corpus row drew a sheet (' + skipped + ' skipped)');
  console.log('  corpus rows whose published Left differs from budget minus spent: ' + leftDiffers);
}

console.log('4. The proof can fail');
{
  ok(problems(sheetSource).length === 0, 'the real sheet prints exactly what the hand-built cases publish');
  const mutants = [
    ['a rebuilt target shown as history', 'targetPublished && num(item.planned)', 'num(item.planned)'],
    ['the target hidden even for a captured period', "v.capturedClose?.source === 'period-history'", "false"],
    ['Spent drawn from the plan', 'esc(pairMoney(item.spent, targetPublished ? item.planned : null))', 'esc(money(item.planned))'],
    ['the budget drawn from Spent', '/ ${esc(pairMoney(item.planned, item.spent))}', '/ ${esc(pairMoney(item.spent, targetPublished ? item.planned : null))}'],
    ['the Left row brought back', "(over ? row('Over', money(item.overspend), rest) : '')", "(over ? row('Over', money(item.overspend), rest) : row('Left', money(item.remaining), rest))"],
    ['Over drawn from the remaining', "row('Over', money(item.overspend), rest)", "row('Over', money(item.remaining), rest)"],
    ['Over worked out as Spent minus budget instead of the published figure', "row('Over', money(item.overspend), rest)", "row('Over', money(item.spent - item.planned), rest)"],
    // RP-BUDGET re-point (3.1-1): the Spent slot is guarded by num(item.spent) ? … : DASH, so the $0 break is made on the guard.
    ['an unpublished Spent printed as $0', 'num(item.spent) ? esc(pairMoney(item.spent, targetPublished ? item.planned : null)) : DASH', 'esc(money(item.spent || 0))'],
    ['an unpublished Spent printed as an empty slot (3.1-1)', 'num(item.spent) ? esc(pairMoney(item.spent, targetPublished ? item.planned : null)) : DASH', "num(item.spent) ? esc(pairMoney(item.spent, targetPublished ? item.planned : null)) : ''"],
    ['an unpublished Spent printed as a plain dash', 'num(item.spent) ? esc(pairMoney(item.spent, targetPublished ? item.planned : null)) : DASH', "num(item.spent) ? esc(pairMoney(item.spent, targetPublished ? item.planned : null)) : '—'"],
    ['Over printed for a category within its budget', "(over ? row('Over', money(item.overspend), rest) : '')", "row('Over', money(item.overspend), rest)"],
    ['Over suppressed when the plan is zero', 'const over = num(item.overspend) && item.overspend > 0;',
      'const over = num(item.overspend) && item.overspend > 0 && item.planned !== 0;'],
  ];
  for (const [what, from, to] of mutants) {
    assert.ok(sheetSource.split(from).length === 2, 'the mutation target appears once: ' + what);
    const found = problems(sheetSource.replace(from, to));
    ok(found.length > 0, 'a sheet with ' + what + ' fails this test', found[0] ? found[0].slice(0, 90) : '');
  }
}

console.log(`test-stack-budget-sheet-figures: ${checks} checks passed`);
