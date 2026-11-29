'use strict';
// #1725: the verified Bills shortfall (a Bills balance below the card purchases it must cover) as the household
// actually sees it on the served Budget page. Source: the adversarial read of PR 1696 (#1620 7249572577 and the F4
// note in 7249564949): page checks that read sections the served page keeps hidden prove nothing about the page.
//
// Independent of PR 1696 (still open): this builds against main only. It does not touch the hidden diagnostic
// mounts' contents; it proves which mounts the served page hides, and checks only what is shown.
//
//   1. What `/` serves: `server.js` sends `public/index.html` with one build-label replacement. A small tag walker
//      (test/lib/served-visibility.js, not the page's code) reads which mounts sit under a `hidden` element there, and no page
//      script un-hides the two hidden roots.
//   2. What is shown: the real Budget page scripts render the invented shortfall worlds through the repository's
//      page capture (`scripts/figures-page-capture.js`). The same walker drops every subtree a `hidden` attribute
//      removes inside the visible mount. What remains is what the page shows before anything is tapped.
//
// Invented values only (test/fixtures/card-coverage-aggregate-world.js); data.json and periods.json are never read.
// Every expected figure below is worked by hand from the invented inputs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const periodsPath = path.resolve(root, 'public/periods.json');
const dataPath = path.resolve(root, 'data.json');
const read = fs.readFileSync;
fs.readFileSync = function (file, ...opts) {
  const absolute = typeof file === 'string' ? path.resolve(file) : file;
  if (absolute === periodsPath) return '{"monthly":[]}';
  if (absolute === dataPath) throw new Error('This test uses invented observations only');
  return read.call(this, file, ...opts);
};

let checks = 0;
const ok = (value, label) => { assert.ok(value, label); checks++; };
const eq = (actual, expected, label) => { assert.deepStrictEqual(actual, expected, label); checks++; };

// ---- the independent tag walker (test/lib/served-visibility.js) ------------------------------------------------
const { walk, servedBudget, DIAGNOSTIC_MOUNTS: DIAGNOSTIC, money } = require('./lib/served-visibility');
// The walker's own control, so a broken walker cannot pass the checks below.
{
  const probe = walk('<div id="a"><p>one</p><section id="b" hidden><span id="c">two</span><br><img src="x"></section>'
    + '<p data-x-hidden aria-hidden="true">three &amp; four</p><template><b id="t">no</b></template><script>var s = "<p>";</script></div>');
  eq([probe.ids.get('a').hidden, probe.ids.get('b').hidden, probe.ids.get('c').hidden, probe.ids.has('t')], [false, true, true, false],
    'walker control: a hidden element hides itself and its children; aria-hidden and data-*-hidden are not the hidden attribute');
  eq(probe.text, 'one | three & four', 'walker control: hidden subtrees, templates and scripts contribute no shown text');
  // The word inside a quoted value is not the attribute (automated pre-review finding on ae2f1aa9).
  const values = walk('<div id="v1" class="panel hidden wide"><p title="x hidden y">five</p><p data-state=\'a hidden b\'>six</p>'
    + '<span class=hidden-note>seven</span></div><div id=\'v2\' hidden="">eight</div><div id=v3 hidden>nine</div>');
  eq([values.ids.get('v1').hidden, values.ids.get('v2').hidden, values.ids.get('v3').hidden], [false, true, true],
    'walker control: hidden in a class, title or data value is not the attribute; single-quoted, unquoted and valued hidden are');
  eq(values.text, 'five | six | seven', 'walker control: text under value-only matches is shown');
}

// ---- 1. what `/` serves --------------------------------------------------------------------------------------
const server = read(path.join(root, 'server.js'), 'utf8');
ok(/const budgetHtml = fs\.readFileSync\(path\.join\(__dirname, 'public', 'index\.html'\), 'utf8'\)\s*\n\s*\.replace\('Running build unavailable', RunningBuild\.label\(__dirname, runningBuildSha\)\);/.test(server),
  'server.js reads public/index.html and changes only the running-build label');
ok(/app\.get\(\['\/', '\/index\.html'\], \(_req, res\) => res\.type\('html'\)\.end\(budgetHtml\)\);/.test(server),
  'server.js serves that document at / and /index.html');
const served = servedBudget(root);
for (const id of ['road-ahead', 'payday-answer']) {
  const row = served.ids.get(id);
  ok(row && row.self && row.names.has('inert') && row.names.get('aria-hidden') === 'true',
    'served page: #' + id + ' carries hidden, inert and aria-hidden="true"');
}
// The mounts the plan page writes its diagnostic estimates into (the ones PR 1696's page checks read).
for (const id of DIAGNOSTIC) eq(served.ids.get(id) && served.ids.get(id).hidden, true, 'served page: #' + id + ' sits under a hidden element');
eq(served.ids.get('operating-surface-body') && served.ids.get('operating-surface-body').hidden, false,
  'served page: #operating-surface-body (the Budget surface) is shown');
// No page script takes the hidden attribute off either root: they stay hidden after boot (boot clears only inert and
// aria-hidden, through data-boot-inert).
for (const file of fs.readdirSync(path.join(root, 'public')).filter(name => name.endsWith('.js'))) {
  const source = read(path.join(root, 'public', file), 'utf8');
  for (const id of ['road-ahead', 'payday-answer']) {
    const unhide = new RegExp("\\$\\('" + id + "'\\)[^;\\n]*\\.(?:hidden\\s*=\\s*false|removeAttribute\\('hidden'\\)|toggleAttribute\\('hidden')"
      + "|getElementById\\('" + id + "'\\)[^;\\n]*\\.(?:hidden\\s*=\\s*false|removeAttribute\\('hidden'\\)|toggleAttribute\\('hidden')");
    ok(!unhide.test(source), 'public/' + file + ' does not un-hide #' + id);
  }
}

// ---- 2. what is shown, in the verified shortfall state ------------------------------------------------------
const Forecast = require('../public/forecast');
const Live = require('../scripts/live-plan');
const { capturePages } = require('../scripts/figures-page-capture');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const periods = { asOf: '2026-09-20', periods: { ytd: { label: 'Invented', months: 6, spending: [{ label: 'Groceries', total: 1800 }] } } };

// The invented world: pay period Sep 18 – Oct 1, a 1,000 payday on Sep 18, a 25 card minimum due Sep 20 from Bills,
// a 150 groceries plan, and card purchases (groceries) still to be covered from Bills.
function scenario({ bills, weekly, purchases }) {
  const input = world(purchases ? [['card', purchases, null, 'purchase']] : [], { edit(candidate) {
    candidate.identity = { rules: [], billPaymentPayees: [] };
    candidate.payload.accounts[0].balance = bills;
    candidate.payload.accounts[1].balance = weekly;
    for (const account of candidate.payload.accounts) account.last_fetch = candidate.asOf + 'T17:00:00Z';
  } });
  const { data } = Live.fromObservation(input);
  const advice = Forecast.recommend(data.plan, input.asOf, Forecast.budgetRecommendInputs(data, { periods }));
  const { runs: [page] } = capturePages(data, periods, root, { instrument: false, recordHtml: true });
  eq(page.loadErrors, [], 'the real Budget page scripts load without error');
  const state = page.states.at(-1);
  eq(state.error, null, 'the Budget page renders without error');
  const mount = state.html['operating-surface-body'];
  ok(typeof mount === 'string' && mount.length > 0, 'the page wrote the Budget surface');
  return { coverage: advice.cardPurchaseCoverage, html: state.html, mount, shown: walk(mount).text };
}

// Hand figures for each world. Period-end Bills = posted Bills + income still to reach Bills (0: the payday landed
// Sep 18) − remaining bills (the 25 minimum) − household funding (the greater of the 150 plan and what was spent).
const WORLDS = [
  { label: 'no cash outside Bills (PR 1696 configuration)', bills: 5, weekly: 0, purchases: 10, closing: 5 - 25 - 150, pooled: [] },
  { label: 'cash in the second chequing account', bills: 5, weekly: 2100, purchases: 10, closing: 5 - 25 - 150,
    // 5 + 2,100 pooled; 2,105 - 25 - 150 = 1,930 the engine's withheld available-now figure.
    pooled: [5 + 2100, 5 + 2100 - 25 - 150] },
  { label: 'purchases above the groceries plan, cash in the second account', bills: 200, weekly: 2100, purchases: 300,
    closing: 200 - 25 - 300,
    // 200 + 2,100 pooled; 2,300 - 25 - 300 = 1,975 withheld available-now.
    pooled: [200 + 2100, 200 + 2100 - 25 - 300] },
];
for (const w of WORLDS) {
  const s = scenario(w);
  // The state under test, independently: the Bills balance is below the card purchases it must hold back.
  ok(w.bills < w.purchases, w.label + ': precondition, Bills ' + w.bills + ' is below the ' + w.purchases + ' of card purchases');
  eq([s.coverage.status, s.coverage.estimateBasis, s.coverage.reservedCash], ['ready', 'card-bills-backing-shortfall', w.purchases],
    w.label + ': a verified Bills shortfall, the full purchases held back');

  // Shown: the independent facts, at their hand values.
  ok(s.shown.includes('Current balance | ' + money(w.bills) + ' | Bills account only'), w.label + ': shows the posted Bills balance ' + money(w.bills));
  ok(s.shown.includes('Payday check unavailable'), w.label + ': shows that the payday check is unavailable');
  ok(s.shown.includes('Expected Bills balance at period end | ' + money(w.closing)),
    w.label + ': shows the period-end Bills balance ' + money(w.closing) + ' (hand: ' + w.bills + ' − 25 − ' + Math.max(150, w.purchases) + ')');
  ok(/data-bills-closing-state="estimated"/.test(s.mount) && /data-bills-closing-amount data-sign="negative">−\$/.test(s.mount),
    w.label + ': the period-end Bills balance carries its estimated state and negative sign');
  ok(s.shown.includes('Budget funding schedule unavailable.'), w.label + ': shows the funding schedule as unavailable');

  // Not shown: anything the shortfall withholds.
  for (const phrase of ['Stay under this', 'This is the spending permission', 'safe to spend', 'Safe to spend', 'Money available', '/wk']) {
    ok(!s.shown.includes(phrase), w.label + ': shows no "' + phrase + '"');
  }
  for (const amount of w.pooled) {
    ok(!s.shown.includes(money(amount)), w.label + ': shows no pooled or available-now figure ' + money(amount));
  }
  // The diagnostic mounts are written but sit under the served page's hidden roots (part 1), so none of their
  // content is part of what the household sees. Nothing here asserts on their content; that waits for PR 1696.
  for (const id of DIAGNOSTIC) if (s.html[id] != null) eq(served.ids.get(id).hidden, true, w.label + ': #' + id + ' is written only under a hidden root');
}

// Control: a sufficient Bills balance clears the shortfall and the same surface shows the funding check again.
// Hand: 12 + 0 − 25 − 150 = −163 at period end; the 163 shortfall is reported.
{
  const s = scenario({ bills: 12, weekly: 0, purchases: 10 });
  eq([s.coverage.status, s.coverage.estimateBasis], ['ready', undefined], 'control: Bills 12 covers the 10 of purchases, no shortfall basis');
  ok(!s.shown.includes('Payday check unavailable') && s.shown.includes('Payday shortfall reported'),
    'control: the payday check is shown, reporting the operating shortfall');
  ok(s.shown.includes('Expected Bills balance at period end | ' + money(12 - 25 - 150)), 'control: period-end Bills ' + money(12 - 25 - 150));
}

// Known and left unasserted (#1720): the "Current balance and funding details" panel (ⓘ, hidden until tapped)
// prints "Money available" as the pooled cash in this state. The walker drops it because it is hidden by default;
// it is a defect already tracked, not a behaviour this test endorses.

fs.readFileSync = read;
console.log('PASS verified Bills shortfall on the served Budget page: ' + checks + ' checks; hidden mounts stay hidden, shown figures by hand');
