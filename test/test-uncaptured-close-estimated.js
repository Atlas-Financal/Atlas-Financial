'use strict';
// #818 acceptance 5.7, owner decision on #866 (Dale, 2026-11-07): a completed
// pay period whose close was not captured shows Balance After Deductions as
// reconstructed only when every term is known, with its published trust retained,
// including a fully settled period Forecast qualifies as calculated (#868).
// Any unknown piece is Unavailable. A captured close keeps its native trust.
// Presentation only: the Payday shell, the Today card and the Forecast
// publication are byte-identical to the base (main before this change), and capture never loads page code.
// Invented household only (other-period-target fixture).
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const F = require('../public/forecast');
const fx = require('./fixtures/other-period-target');

const ROOT = path.join(__dirname, '..');
const stub = () => ({ innerHTML: '', value: '', dataset: {}, style: {}, classList: { add() {}, remove() {}, toggle() {} },
  addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; }, appendChild() {}, replaceChildren() {} });
function page(planSource) {
  const context = vm.createContext({ Forecast: F, console, setTimeout, clearTimeout, addEventListener() {},
    document: { getElementById: stub, querySelectorAll() { return []; }, addEventListener() {}, documentElement: { dataset: {}, style: {} } },
    localStorage: { getItem() { return null; }, setItem() {} }, location: { pathname: '/', search: '' } });
  context.window = context; context.matchMedia = () => ({ matches: false, addEventListener() {} });
  const script = name => fs.readFileSync(path.join(ROOT, 'public', name + '.js'), 'utf8');
  vm.runInContext(script('app'), context); vm.runInContext('App.boot=()=>{};', context);
  for (const name of ['bill-detail', 'savings-inventory', 'budget-surface']) vm.runInContext(script(name), context);
  vm.runInContext(planSource, context);
  return (expr, vars) => { Object.assign(context, vars); return vm.runInContext(expr, context); };
}
const planSource = require('./lib/plan-source').withBoot(fs.readFileSync(path.join(ROOT, 'public/plan.js'), 'utf8'));
const call = page(planSource);

let checks = 0;
const ok = (value, label) => { assert.ok(value, label); checks++; };

// The rule is written once and copied into the two renderers that suites load
// on their own. The copies must be identical, character for character.
const copies = planSource.match(/\/\/ historicalBadState:begin[\s\S]*?\/\/ historicalBadState:end/g) || [];
ok(copies.length === 2 && copies[0] === copies[1], 'the two historicalBadState copies are identical');

// Rendered against main's plan.js: the invented unproven 93.72 Transfer is now a held term main
// cannot render, so this control uses the same fixture without it (test-transfer-debit-held).
const f = fx.build(618.73, undefined, { noTransfer: true });
const advice = F.recommend(f.plan, f.date, { ...f.plan.defaults, debts: [], currentPeriodActuals: f.packet });
const views = advice.payPeriodViews;
const current = views.find(v => v.timelineRole === 'current');
assert.ok(current, 'fixture has a current period');
const pastIndex = views.indexOf(current) > 0 ? 0 : views.indexOf(current) + 1;
const base = views[pastIndex];
assert.ok(base.predictedEndingBalanceTerms && Number.isFinite(base.predictedEndingBalanceTerms.balanceAfterDeductions),
  'fixture row publishes closing terms');
const amount = call('money2(x)', { x: base.predictedEndingBalanceTerms.balanceAfterDeductions });

// A fully settled period: Forecast qualifies all three components, which
// main shows as calculated.
const settled = { source: 'Forecast.budgetPeriodProgress', start: base.start, end: base.end,
  coverage: { remainingClaim: 'precise' },
  income: { actual: { amount: 1400, trust: 'calculated', completeness: 'complete', evidence: [] } },
  bills: { actual: { amount: 0, trust: 'calculated', completeness: 'complete', evidence: [] } },
  household: { actual: { amount: 100, trust: 'calculated', completeness: 'complete' } } };
const terms = { incomeTrust: 'calculated', periodBillLoadTrust: 'calculated', budgetHoldTrust: 'calculated', balanceAfterDeductionsTrust: 'calculated' };
const spentRows = (base.householdBudget || []).map(row => row && !row.informational ? { ...row, spent: Number.isFinite(row.spent) ? row.spent : 0 } : row);
const qualified = { ...base, ...terms, timelineRole: 'past', lookback: true, budgetProgress: settled, householdBudget: spentRows };
// Household evidenced and settlement evidenced, but bills not complete:
// main withholds this one.
const evidenced = { ...settled, bills: { actual: { amount: 0, trust: 'calculated', completeness: 'partial', evidence: [] } } };
const gated = { ...qualified, budgetProgress: evidenced };
const captured = row => ({ ...row, capturedClose: { source: 'period-history', kind: 'closing', capturedAt: base.end + 'T19:00:00.000Z',
  asOf: base.end, closingState: 'provisional', planBasis: 'see-baseline-revision', planChangedSinceEarlierCapture: null, earlierCapturedAt: null } });

const render = (row, compact) => call('calendarWaterfallHtml(p,null,null,plan,c)', { p: row, plan: f.plan, c: compact });
const timeline = row => call('badTimelineHtml({ payPeriodViews: [p] }, true, null)', { p: row });
const termTrust = html => (html.match(/data-bad-term="balanceAfterDeductions" data-bad-term-trust="([a-z]+)"/) || [])[1];
const resultTrusts = html => [...html.matchAll(/data-budget-result-trust="([a-z]+)"/g)].map(m => m[1]);
const amountHooks = html => [...html.matchAll(/data-budget-result-amount>([^<]*)</g)].map(m => m[1]);

function expectEstimated(row, label) {
  for (const compact of [true, false]) {
    const html = render(row, compact), where = label + ' (' + (compact ? 'compact' : 'full') + ')';
    ok(/data-bad-historical-reconstructed/.test(html) && !/data-bad-historical-withheld/.test(html), where + ': says reconstructed, not saved');
    ok(resultTrusts(html).length > 0 && resultTrusts(html).every(t => t === 'estimated'), where + ': every result hook is estimated');
    ok(termTrust(html) === 'estimated', where + ': the BAD term row is estimated');
    ok(amountHooks(html).length > 0 && amountHooks(html).every(a => a === amount), where + ': prints Forecast\'s own term, ' + amount);
    ok(!/≈|class="est"|>\s*estimated\s*</i.test(html), where + ': shows the figure without estimate styling');
  }
  const t = timeline(row);
  ok(/data-bad-term-trust="estimated"/.test(t) && t.includes('<span data-bad-term-amount>' + amount + '</span>')
    && /data-bad-terms-face="balance-after-deductions"/.test(t), label + ': the hidden timeline agrees');
}
function expectUnavailable(row, label) {
  for (const compact of [true, false]) {
    const html = render(row, compact), where = label + ' (' + (compact ? 'compact' : 'full') + ')';
    ok(!/data-bad-historical-reconstructed/.test(html) && /data-bad-historical-withheld/.test(html), where + ': withheld');
    ok(resultTrusts(html).length > 0 && resultTrusts(html).every(t => t === 'unavailable')
      && amountHooks(html).every(a => a === ''), where + ': result is Unavailable with empty amount hooks');
    ok(termTrust(html) === 'unavailable', where + ': the BAD term row is Unavailable');
  }
  const t = timeline(row);
  ok(/data-bad-term-trust="unavailable"/.test(t) && t.includes('<span data-bad-term-amount></span>'), label + ': the hidden timeline is Unavailable');
}

// 1. Uncaptured and fully settled: estimated, never calculated.
expectEstimated(qualified, 'uncaptured, fully settled');
// 2. Uncaptured, household and settlement evidenced: estimated.
expectEstimated(gated, 'uncaptured, evidence-gated');
// 3. Uncaptured with any unknown piece: Unavailable.
const billRow = patch => ({ id: 'invented-bill', date: base.start, actual: null, ...patch });
for (const [label, row] of [
  ['an unknown income term', { ...qualified, incomeTrust: 'unknown' }],
  ['an untrusted bill term', { ...qualified, periodBillLoadTrust: 'untrusted' }],
  ['an unavailable household term', { ...qualified, budgetHoldTrust: 'unavailable' }],
  ['a non-closing terms identity', { ...qualified, predictedEndingBalanceTerms: { ...base.predictedEndingBalanceTerms, closes: false } }],
  ['a missing BAD term', { ...qualified, predictedEndingBalanceTerms: { ...base.predictedEndingBalanceTerms, balanceAfterDeductions: null } }],
  ['unevidenced household spending', { ...gated, budgetProgress: { ...evidenced, household: { actual: { amount: null, trust: 'unavailable', completeness: 'unavailable' } } } }],
  ['partial household spending', { ...gated, budgetProgress: { ...evidenced, household: { actual: { amount: 100, trust: 'calculated', completeness: 'partial' } } } }],
  ['an unavailable coverage window', { ...gated, budgetProgress: { ...evidenced, coverage: { remainingClaim: 'unavailable' } } }],
  ['no period evidence', { ...qualified, budgetProgress: null }],
  ['evidence for another period', { ...qualified, budgetProgress: { ...settled, start: '1999-01-01' } }],
  ['a category with no evidenced spending', { ...gated, householdBudget: spentRows.map((r, i) => i === 0 ? { ...r, spent: null } : r) }],
  ['income not received for the period', { ...gated, budgetProgress: { ...evidenced, income: { actual: { amount: 1200, trust: 'calculated', completeness: 'partial', evidence: [] } } } }],
  ['a bill neither settled nor known unpaid', { ...gated, bills: [billRow({ status: 'still due', settlement: 'unverified' })] }],
  ['a bill with a contested settlement', { ...gated, bills: [billRow({ status: 'planned', settlement: 'not-relied-upon' })] }],
  ['a bill whose date is unknown', { ...gated, bills: [billRow({ status: 'planned', settlement: 'unverified', needsDate: true })] }],
  ['a known-unpaid bill under posted-only coverage', { ...gated, bills: [billRow({ status: 'planned', settlement: 'unverified' })], budgetProgress: { ...evidenced, coverage: { remainingClaim: 'posted-only' } } }],
  // Atlas 6714227624: an unpaid bill is outside Forecast's past-period
  // assigned bills, so the close would read higher by a bill still owed.
  ['a bill known unpaid under precise coverage', { ...gated, bills: [billRow({ status: 'planned', settlement: 'unverified' })] }],
  ['one bill paid and one bill unpaid', { ...gated, bills: [billRow({ status: 'PAID', settlement: 'represented', actual: 50 }), billRow({ id: 'invented-bill-2', status: 'planned', settlement: 'unverified' })] }],
]) expectUnavailable(row, 'uncaptured, ' + label);
// A settled bill keeps the estimate.
expectEstimated({ ...gated, bills: [billRow({ status: 'PAID', settlement: 'represented', actual: 50 })] }, 'uncaptured, a bill paid on the row');
expectEstimated({ ...gated, bills: [billRow({ status: 'still due', settlement: 'unverified' })],
  budgetProgress: { ...evidenced, bills: { actual: { amount: 50, trust: 'calculated', completeness: 'partial', evidence: [{ id: 'invented-bill', date: base.start, actual: 50 }] } } } },
  'uncaptured, a bill settled by a period-evidence entry');

// 3b. Atlas 6714227624, end to end through the acceptance harness's real
// provider-observe → live-plan → Forecast path, then this page's renderer.
// Invented: Sep 25 – Oct 8, payroll 1,400, internet 60 due Sep 28, groceries 70.
// Paid: published 1,400 − 60 − 70 = 1,270. The same world without the
// Sep 28 debit must not print the higher 1,330: it is Unavailable.
{
  const H = require('./acceptance/harness');
  const world = paid => {
    const w = H.baseWorld();
    w.bills = [{ id: 'net', label: 'Invented internet', amount: 60, frequency: 'monthly', day: 28, confidence: 'confirmed', payee: 'Invented net co' }];
    w.transactions = [
      H.lm({ id: 900001, date: '2026-09-25', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
      ...(paid ? [H.lm({ id: 900002, date: '2026-09-28', amount: 60, category: 'Internet', account: 'chequing-a', payee: 'Invented net co' })] : []),
      H.lm({ id: 900003, date: '2026-10-03', amount: 70, category: 'Groceries', payee: 'Invented grocer C' }),
      H.lm({ id: 900004, date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    ];
    return w;
  };
  const closedRow = paid => {
    if (typeof H.resetCaptures === 'function') H.resetCaptures();
    const { data: d } = H.dataOf(world(paid));
    const a = F.recommend(d.plan, d.meta.asOf, { debts: d.debts || [],
      currentPeriodActuals: d.liveOverlay && d.liveOverlay.currentPeriodActuals });
    return a.payPeriodViews.find(v => v.start === '2026-09-25');
  };
  const paidRow = closedRow(true), unpaidRow = closedRow(false);
  ok(paidRow && paidRow.timelineRole === 'past' && unpaidRow && unpaidRow.timelineRole === 'past', 'harness: Sep 25 – Oct 8 is a completed period');
  for (const compact of [true, false]) {
    const html = call('calendarWaterfallHtml(p,null,null,plan,c)', { p: paidRow, plan: f.plan, c: compact });
    ok(resultTrusts(html).every(t => t === 'estimated') && amountHooks(html).every(a => a === '$1,270.00'),
      'harness, bill paid: published $1,270.00 (' + (compact ? 'compact' : 'full') + ')');
    const unpaid = call('calendarWaterfallHtml(p,null,null,plan,c)', { p: unpaidRow, plan: f.plan, c: compact });
    ok(resultTrusts(unpaid).every(t => t === 'unavailable') && amountHooks(unpaid).every(a => a === '')
      && !unpaid.includes('$1,330.00'), 'harness, bill unpaid: Unavailable, never the higher $1,330.00 (' + (compact ? 'compact' : 'full') + ')');
  }
  ok(/data-bad-term-trust="unavailable"/.test(timeline(unpaidRow)) && !timeline(unpaidRow).includes('1,330'), 'harness, bill unpaid: the hidden timeline is Unavailable');
}

// 4. Captured closes keep their native trust and are never relabelled.
for (const compact of [true, false]) {
  const html = render(captured(qualified), compact), where = 'captured, fully qualified (' + (compact ? 'compact' : 'full') + ')';
  ok(!/data-bad-historical-(reconstructed|withheld)/.test(html), where + ': neither reconstructed nor withheld');
  ok(resultTrusts(html).every(t => t === 'calculated') && termTrust(html) === 'calculated', where + ': keeps native calculated trust');
}
ok(/data-bad-term-trust="calculated"/.test(timeline(captured(qualified))), 'captured, fully qualified: the hidden timeline keeps calculated');
expectUnavailable(captured(gated), 'captured, not qualified (no reconstruction for a captured close)');

// 5. Current and future periods are untouched: identical HTML to the base
// this change was built on. BASE is a pinned ancestor of this change (main
// before it), so the reference never moves and needs no remote-tracking ref.
const BASE = 'b4c55f1a38ddbe0e2716802ab0f926a11059928b';
const mainSource = cp.execFileSync('git', ['show', BASE + ':public/plan.js'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const baseCall = page(mainSource);
// Owner wording decision (Dale, "remove the word salad from the pop-ups, keep
// the layout"; agent/plan-wording-pinned): these exact fragments of the base
// output are the only differences allowed. '' is a removed sentence. Every
// other byte must still match the base, and each allowance must be used.
const WORDING = [
  ['<p class="operating-note">Genuinely unassigned. Nothing else claims it.</p>', ''],
  ["      <p>This is the current allocation's future cash protection after bills and essential spending. It is not a Bills-account-only balance or the selected period's required carryover.</p>\n", ''],
  ['<p class="operating-note">This view uses full period income. The dated current-cash proposal is separate.</p>', ''],
  [" Period results include Forecast's household spending reserve and any recorded overspending. Future funding and required protection are planning amounts; they are not transfers already made.",
    ' Future funding and required protection are planning amounts, not transfers.'],
  [' Current Bills cash is context and is not added to period income.', ''],
  // Explainer trim (Dale): explanatory sentences leave the Budget page; trust tags and state words stay.
  ['<p class="operating-note">Values marked ≈ are estimates. Opening and current balances are context, not extra income. Future funding and required protection are planning amounts, not transfers.</p>', ''],
  ['<p class="operating-note">A positive period balance may be needed for a later short period. It is not permission to spend.</p>', ''],
  [' These are not cash available now.', ''],
  ['Current cash proposal · open for needs, costs and the forward schedule', 'Current cash proposal'],
  [' Separate from the original payday allocation; no starting snapshot or actual saved balance has been reconstructed.', ''],
  [' Budget targets and actuals supply the remaining household needs.', ''],
  [' They are not money available to set aside now. Remaining chequing may be needed later; it is not spending permission.', ''],  ['\n    <p class="operating-note">These are proposed earmarks, not transfers or balances already saved. Shared savings and silver are not added to chequing cash. Bucket ownership, silver attribution and actual saved balances remain unknown.</p>', ''],
  ["<p class=\"operating-note\" data-budget-reserve-rule>Reserve calculation: Each planned category, including Other when it has a dated target, counts at its plan or observed spending, whichever is higher. Any unassigned spending without a target counts once.</p>", ""],
  ["<p class=\"operating-note\">Forecast's published terms for this period. Balance After Deductions is period income less assigned bills and the household amount.</p>\n    ", ""],
  ["<p>Current Forecast requirement: Unavailable.</p>", "<p>Required: Unavailable.</p>"],
  ["<p class=\"operating-note\">The pay-period view below uses the full period income. It is separate from the dated current-cash proposal above.</p>", ""],
  ["<p class=\"operating-note\">Forecast's published terms for this period. Balance After Deductions is period income less assigned bills and the household amount. These terms are before proposed savings funding; the period result above is after it.</p>\n    ", ""],
  ["<p class=\"operating-note\">Proposed earmarks from this Budget period's income, bills and household allowance. They are not transfers or money already saved.</p>\n    ", ""],
  ["\n    <p class=\"operating-note\">DEFICIT PLANNING is for Fusion and related sports; SAVINGS-DONT TOUCH is for property tax and home insurance. Account funding and silver draws are not assigned by this projection.</p>", ""],
  ["<p>Current Forecast requirement: <span", "<p>Required: <span"],
  // Explainer trim: the Today shell's explanatory notes and its "How to read these amounts" disclosure.
  [/\n    <p class="operating-note">What today's cash must do\. This is the current position[^\n]*<\/p>/, ''],
  [/<p class="operating-note">Required debt minimums are inside this figure[^\n]*?<\/p>/, ''],
  [/<p class="operating-note">Today's household spending hold[^\n]*?<\/p>/, ''],
  [/\n        <p class="operating-note">A cash floor, not a transfer and not extra spending money\.<\/p>/, ''],
  [' — this figure was not published.', '.'],
  [/\n    <details class="instruction-context"[^\n]*>\n    <summary>How to read these amounts<\/summary>\n[^\n]*\n[^\n]*\n[^\n]*\n    <\/details>/, ''],
  [/\n    <p class="operating-note">The [^\n]* pay-period detail above shows this period's Payday balance, bills, and Balance After Deductions[^\n]*<\/p>/, ''],
  // The Classic face prints the same cents and dates for every published trust state.
  // The hold's marker had a flex wrapper around just the marker and amount.
  [/<span><span class="est">≈ estimated<\/span> (<span data-household-budget-total-amount>[^<]*<\/span>)<\/span>/, '$1'],
  ['<span class="est">≈ estimated</span> ', ''],
  ['<span class="est">≈<span class="budget-cash-sr"> estimated</span></span> ', ''],
  ['<span class="est"><span aria-hidden="true">≈</span><span class="budget-cash-sr">estimated </span></span> ', ''],
  [' <span class="trust-tag">calculated</span>', ''],
  ['<span class="budget-cash-est" aria-hidden="true">≈</span> <span class="budget-cash-sr">estimated </span>', ''],
  ['<span class="budget-cash-sr">calculated </span>', ''],
  [/(\$[\d,]+\.\d{2}) ≈ estimated/, '$1'],
  [/\n      <p>This funding plan uses both chequing accounts\.[^\n]*<\/p>/, ''],
];
const wordingUsed = new Set();
const mainCall = (expr, vars) => {
  let html = baseCall(expr, vars);
  if (typeof html !== 'string') return html;
  WORDING.forEach(([from, to], i) => {
    if (from instanceof RegExp) {
      if (from.test(html)) { html = html.replace(new RegExp(from.source, 'g'), to); wordingUsed.add(i); }
    } else if (html.includes(from)) { html = html.split(from).join(to); wordingUsed.add(i); }
  });
  return html;
};
for (const row of views.filter(v => v && v.timelineRole !== 'past' && v.lookback !== true)) {
  for (const compact of [true, false]) {
    // The fixture's current-period paycheque has no posted deposit, so this period publishes the new
    // deposit status, which only this branch prints ("to confirm"). Validated and removed from a copy
    // here so main's renderer and this one are compared on the same published data otherwise.
    const shownRow = require('./lib/missing-deposit-addition').stripMissingDeposit(JSON.parse(JSON.stringify(row))).advice;
    const expr = 'calendarWaterfallHtml(p,null,null,plan,c)', vars = { p: shownRow, plan: f.plan, c: compact };
    // The audit C2 escape (#975) may spell a quote or ampersand as an entity;
    // the rendered characters must still be identical to the base.
    // #1039 adds one attribute to the household term row only: the face words
    // budget-blend copies (data-bad-term-face-label). Drop exactly that
    // attribute; every other byte, including the term's label, amount and
    // trust, must still match the base.
    // The hero's savings row prints the combined observed balance, now named
    // "Reported combined savings" (it was "Planned Savings"); only that label text
    // changes, so the base is compared with the old name. Same pattern as the
    // #1039 face-label attribute above: one intended difference is normalised, and
    // every other byte (amount, trust, note) must still match the base.
    const shown = html => html.replace(/ data-bad-term-face-label="[^"]*"/g, '').replace(/Reported combined savings/g, 'Planned Savings')
      .replace(/&(amp|lt|gt|quot|#39);/g, (_, k) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[k]));
    ok(shown(call(expr, vars)) === shown(mainCall(expr, vars)), row.timelineRole + ' period ' + row.start + ' renders as on main (' + (compact ? 'compact' : 'full') + ')');
  }
}
const items = html => (html.match(/<li [\s\S]*?<\/li>/g) || []).filter(li => !/data-bad-timeline-role="past"/.test(li));
const mineItems = items(call('badTimelineHtml(a, true, null)', { a: advice }));
ok(mineItems.length > 0 && JSON.stringify(mineItems) === JSON.stringify(items(mainCall('badTimelineHtml(a, true, null)', { a: advice }))),
  'every current and future timeline row is identical to main');

// 6. Decision surfaces: byte-identical to main, and never a reconstruction.
const adviceWith = row => ({ ...advice, payPeriodViews: views.map((v, i) => i === pastIndex ? row : v) });
for (const a of [adviceWith(qualified), adviceWith(gated), adviceWith({ ...qualified, incomeTrust: 'unknown' })]) {
  const sealed = JSON.stringify(a);
  // The live page prints the payday instruction shell only inside the Today
  // cash card's evidence panel, so the Today card covers it.
  for (const [name, expr] of [
    ['Today cash card (with the payday instruction shell)', 'budgetTodayCashCardHtml({ advice: a, plan, planPayPeriodId: id })'],
  ]) {
    for (const id of [current.id, base.id]) {
      const vars = { a, plan: f.plan, id };
      const mine = call(expr, vars), theirs = mainCall(expr, vars);
      ok(typeof mine === 'string' && mine === theirs, name + ' is byte-identical to main (' + id + ')');
      ok(!mine.includes('data-bad-historical-reconstructed'), name + ' never prints the reconstruction (' + id + ')');
    }
  }
  ok(JSON.stringify(a) === sealed, 'rendering never rewrites the Forecast publication');
}

// 6b. The wording allowance is exact: every allowed edit was met, no removed
// sentence prints on this head, and every kept trust statement still prints.
ok(wordingUsed.size === WORDING.length,
  'every wording allowance is used (' + [...wordingUsed].sort().join(',') + ' of ' + WORDING.length + ')');
{
  const headOut = [], baseOut = [];
  const both = (expr, vars) => { headOut.push(String(call(expr, vars))); baseOut.push(String(baseCall(expr, vars))); };
  for (const row of views.filter(v => v && v.timelineRole !== 'past' && v.lookback !== true)) {
    for (const compact of [true, false]) both('calendarWaterfallHtml(p,null,null,plan,c)', { p: row, plan: f.plan, c: compact });
  }
  for (const a of [adviceWith(qualified), adviceWith(gated), adviceWith({ ...qualified, incomeTrust: 'unknown' })]) {
    for (const expr of ['budgetTodayCashCardHtml({ advice: a, plan, planPayPeriodId: id })']) {
      for (const id of [current.id, base.id]) both(expr, { a, plan: f.plan, id });
    }
  }
  const head = headOut.join('\n'), baseText = baseOut.join('\n');
  for (const removed of ['Genuinely unassigned. Nothing else claims it.',
    "This is the current allocation's future cash protection",
    'This view uses full period income. The dated current-cash proposal is separate.',
    "Period results include Forecast's household spending reserve",
    'they are not transfers already made',
    'Current Bills cash is context and is not added to period income.',
    'Values marked ≈ are estimates.', 'Opening and current balances are context, not extra income.',
    'Future funding and required protection are planning amounts, not transfers.',
    'It is not permission to spend.', 'These are not cash available now.']) {
    ok(!head.includes(removed), 'removed sentence no longer prints: ' + removed);
  }
  ok(!head.includes('≈'), 'all decision surfaces show figures without the estimate mark');
}

// 7. The archive's capture and projection never load page code, so the
// estimated label cannot reach a captured record or the reality check.
const loaded = () => Object.keys(require.cache).map(file => path.relative(ROOT, file).split(path.sep).join('/'));
require('../scripts/private-period-history');
require('../scripts/private-period-history-postgres');
ok(!loaded().some(file => /^public\/(plan|budget-blend|budget-surface|app)\.js$/.test(file)), 'capture and projection load no page renderer');
const { input, capture } = require('./fixtures/private-period-history-input');
const Pg = require('../scripts/private-period-history-postgres');
const record = capture(input({ day: '2030-02-15', kind: 'closing' }));
const projected = Pg.project(record);
ok(projected.content.publication.balanceAfterDeductionsTrust === record.content.publication.balanceAfterDeductionsTrust,
  'a captured close keeps Forecast\'s native trust');
ok(!JSON.stringify(projected).includes('reconstructed'), 'no reconstruction label is captured');

console.log('PASS uncaptured close is estimated only when every term is known: ' + checks + ' checks');
