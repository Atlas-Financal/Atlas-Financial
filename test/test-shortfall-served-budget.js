'use strict';
// #1725: the verified Bills shortfall (a Bills balance below the card purchases it must cover) as the household
// actually sees it on the served Budget page. Source: the adversarial read of PR 1696 (#1620 7249572577 and the F4
// note in 7249564949): page checks that read sections the served page keeps hidden prove nothing about the page.
//
// Independent of PR 1696 (still open): this builds against main only. It does not touch the hidden diagnostic
// mounts' contents; it proves which mounts the served page hides, and checks only what is shown.
//
//   1. What `/` serves: `server.js` sends `public/index.html` with one build-label replacement. A small tag walker
//      (written here, not the page's code) reads which mounts sit under a `hidden` element there, and no page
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

// ---- an independent tag walker -------------------------------------------------------------------------------
// Enough for the repository's own generated and static markup: elements, void elements, comments, text. Content of
// <script>, <style> and <template> is skipped. An element whose own attributes carry `hidden` (the boolean
// attribute, not aria-hidden or a data-* name) hides itself and everything inside it.
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const RAW = new Set(['script', 'style', 'template']);
const hasHidden = attrs => /(?:^|\s)hidden(?=[\s=/>]|$)/i.test(attrs);
const idOf = attrs => { const m = /(?:^|\s)id\s*=\s*"([^"]*)"/i.exec(attrs); return m ? m[1] : null; };
const decode = text => text.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#39;/g, "'").replace(/&#x27;/g, "'").replace(/&minus;/g, '−').replace(/&amp;/g, '&');
function walk(html) {
  const stack = [], ids = new Map(), shown = [];
  const token = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>|([^<]+)|</g;
  let m;
  while ((m = token.exec(html))) {
    if (m[1]) {
      const name = m[1].toLowerCase();
      for (let i = stack.length - 1; i >= 0; i--) if (stack[i].name === name) { stack.length = i; break; }
    } else if (m[2]) {
      const name = m[2].toLowerCase(), attrs = m[3] || '';
      const self = hasHidden(attrs), under = stack.some(row => row.hidden);
      const id = idOf(attrs);
      if (id) ids.set(id, { hidden: self || under, self, attrs });
      if (RAW.has(name)) {
        const end = new RegExp('</' + name + '\\s*>', 'ig');
        end.lastIndex = token.lastIndex;
        const close = end.exec(html);
        token.lastIndex = close ? end.lastIndex : html.length;
        continue;
      }
      if (!VOID.has(name) && !/\/\s*$/.test(attrs)) stack.push({ name, hidden: self });
    } else if (m[4] != null) {
      if (!stack.some(row => row.hidden) && m[4].trim()) shown.push(decode(m[4]).replace(/\s+/g, ' ').trim());
    }
  }
  return { ids, text: shown.join(' | ') };
}
// The walker's own control, so a broken walker cannot pass the checks below.
{
  const probe = walk('<div id="a"><p>one</p><section id="b" hidden><span id="c">two</span><br><img src="x"></section>'
    + '<p data-x-hidden aria-hidden="true">three &amp; four</p><template><b id="t">no</b></template><script>var s = "<p>";</script></div>');
  eq([probe.ids.get('a').hidden, probe.ids.get('b').hidden, probe.ids.get('c').hidden, probe.ids.has('t')], [false, true, true, false],
    'walker control: a hidden element hides itself and its children; aria-hidden and data-*-hidden are not the hidden attribute');
  eq(probe.text, 'one | three & four', 'walker control: hidden subtrees, templates and scripts contribute no shown text');
}

// ---- 1. what `/` serves --------------------------------------------------------------------------------------
const server = read(path.join(root, 'server.js'), 'utf8');
ok(/const budgetHtml = fs\.readFileSync\(path\.join\(__dirname, 'public', 'index\.html'\), 'utf8'\)\s*\n\s*\.replace\('Running build unavailable', RunningBuild\.label\(__dirname, runningBuildSha\)\);/.test(server),
  'server.js reads public/index.html and changes only the running-build label');
ok(/app\.get\(\['\/', '\/index\.html'\], \(_req, res\) => res\.type\('html'\)\.end\(budgetHtml\)\);/.test(server),
  'server.js serves that document at / and /index.html');
const served = walk(read(path.join(root, 'public/index.html'), 'utf8'));
for (const id of ['road-ahead', 'payday-answer']) {
  const row = served.ids.get(id);
  ok(row && row.self && /(?:^|\s)inert(?=[\s=/>]|$)/.test(row.attrs) && /aria-hidden="true"/.test(row.attrs),
    'served page: #' + id + ' carries hidden, inert and aria-hidden="true"');
}
// The mounts the plan page writes its diagnostic estimates into (the ones PR 1696's page checks read).
const DIAGNOSTIC = ['status-band', 'cap-headline', 'budget-out', 'hero-ledger', 'hero-tiles', 'major-plans-list', 'risk-list',
  'payday-answer-body', 'plan-mission', 'nextmove-card', 'score-note', 'priorities-ledger', 'cap-split', 'agenda-14', 'wk-cards'];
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
const money = n => (n < 0 ? '−$' : '$') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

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
