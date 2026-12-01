'use strict';
/* G1 v3: the Savings consumer contract (Atlas desk disposition 6550418629,
 * adopted by Muse 6550491885; guard rule Muse 6550973450; model repairs Atlas
 * 6552087494, adopted by Muse 6552134028).
 * `node test/test-savings-consumer-contract-part-<n>.js` (n = 1..PART_COUNT)
 *
 * Two separate results, kept separate:
 *  - SOURCE GUARD (a review obligation, not proof of numerical movement):
 *    the forecast.js selector region plus function-level pins over the
 *    execution-reached set of every module (V8 coverage of the real-entry
 *    capture), a residual pin per reached module, whole-module pins where
 *    reach cannot be established, each page's script list and HTML bytes,
 *    the serving, capture, collector, writer, validator, poster and guard
 *    machinery (including server.js and this comparator), and a census of
 *    literal selector routes and raw packet reads (routes and rawPacketRoutes). A difference from the
 *    reviewed manifest fails until reviewed. It also replays the loading,
 *    wrapper-syntax, export, literal and declared-limit witnesses.
 *  - OBSERVED OUTPUT: the real page entries are executed on invented
 *    inputs, with the page's own Forecast in the page realm. Whenever the
 *    rendered page moves, the compared capture evidence must move. This
 *    covers the three context witnesses, the four earlier omission classes
 *    and the scheduled-amount realm witness; instrumented and uninstrumented
 *    same-realm renders are identical.
 * Invented inputs only for every rendered comparison. Nothing is written
 * outside a temporary directory.
 *
 * The cases run as PART_COUNT parts (test/test-savings-consumer-contract-part-<n>.js),
 * so the standard shards can run them at once; the whole file took ~14
 * minutes on one hosted shard. PARTS assigns every case to exactly one part,
 * and test/lib/suite-parts.js fails a part if any case is unassigned,
 * registered twice or never registered. The assignment only balances time
 * (local seconds in the comments); it never changes what a case asserts.
 */
const BREAKS = 'source guard breaks on a changed downstream helper, a new receiver, a new route form, a selector edit or a page script change';
const CROSS_FILE_SELECTOR = "source guard: named selector calls cross public files and protect every candidate";
const PART_COUNT = 5;
const PARTS = Object.freeze({
  [CROSS_FILE_SELECTOR]: 1,
  'source guard: the reached set, residuals, selector region, pages and machinery equal the reviewed manifest': 1, // ~170
  [BREAKS + ' — edit cases before EDIT_CASES_SPLIT']: 2, // ~136
  [BREAKS + ' — edit cases from EDIT_CASES_SPLIT']: 3, // ~150
  [BREAKS + ' — aliased and computed selector routes']: 3, // ~33
  [BREAKS + ' — unsupported script elements fail closed']: 4, // ~97
  [BREAKS + ' — runtime script loading is a load error']: 4, // ~105
  [BREAKS + ' — comment-hidden handlers, inert mentions, escaped identifiers and runtime code generation']: 1, // ~27
  [BREAKS + ' — deferred registrations']: 3, // ~18
  'source guard: protection does not depend on wrapper syntax; literals are exact; data and exports are residual': 1, // ~0
  'the three context witnesses: null vs omitted periodId, context.plan, Budget advice options': 5, // ~44
  'the per-advice anchors move with the context witnesses; another anchor substituted reads INVALID': 2, // ~16
  'state-equality invariant: every Budget state calls recommend with identical arguments': 2, // ~11
  'the four earlier omission classes, through the real entries': 5, // ~76
  'instrumentation is neutral: same-realm uninstrumented and instrumented renders are identical; the wrapper preserves receiver, arguments, results and exceptions': 5, // ~81
  'realm fidelity: a scheduled bill amount (a page-parsed object the engine prototype-checks) reaches the capture': 5, // ~16
  'legitimate no-call and withheld states are valid, not malformed': 1, // ~4
  'manifest storage: a removed, stale or stray pin, a changed, dropped or reordered residual line and an unknown file all fail': 1, // ~3
  'the residual line list is lossless: equal lists exactly when the normalised residual texts are equal': 1, // ~0
});
const test = require('./lib/suite-parts').testFor('savings-consumer-contract', PART_COUNT, PARTS);
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Contract = require('./lib/savings-consumer-contract.js');
const Snapshot = require('../scripts/figures-snapshot.js');
const Capture = require('../scripts/figures-page-capture.js');
const Comment = require('../scripts/figures-comment.js');

const ROOT = path.join(__dirname, '..');
const vm = require('vm');
const clone = value => JSON.parse(JSON.stringify(value));
const MANIFEST = Contract.loadManifest(path.join(ROOT, Contract.MANIFEST_DIR));
const invented = Snapshot.loadInventedInputs();
const byId = id => invented.find(i => i.id === id);
const asInput = i => ({ data: i.doc.data, periods: i.doc.periods });
const computeGuard = (root, inputs) => Contract.computeGuard(root, inputs);
const census = root => {
  const c = Contract.computeContract(Contract.loadSources(root), MANIFEST.censusRoots);
  return { routes: c.routes, rawPacketRoutes: c.rawPacketRoutes };
};
// A temporary copy of the tree with one edit, for execution-based breakage.
function editedTree(file, find, replace) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'savings-contract-'));
  for (const sub of ['public', 'scripts', 'test/lib', '.github/workflows', 'server.js', 'test/test-savings-consumer-contract.js']) {
    fs.cpSync(path.join(ROOT, sub), path.join(dir, sub), { recursive: true });
  }
  const target = path.join(dir, file);
  const text = fs.readFileSync(target, 'utf8');
  assert.ok(text.includes(find), 'edit anchor exists: ' + find.slice(0, 60));
  fs.writeFileSync(target, text.replace(find, replace));
  return dir;
}
const diffGuard = (a, b) => {
  const out = [];
  for (const file of new Set([...Object.keys(a.modules), ...Object.keys(b.modules)])) {
    const x = a.modules[file], y = b.modules[file];
    if (!x || !y) { out.push(file + ': ' + (x ? 'no longer reached' : 'newly reached')); continue; }
    if (x.mode !== y.mode) out.push(file + ': mode ' + x.mode + ' -> ' + y.mode);
    if (JSON.stringify(x.residual) !== JSON.stringify(y.residual) || x.sha256 !== y.sha256) out.push(file + ': ' + (x.mode === 'module' ? 'module' : 'residual'));
    if (JSON.stringify(x.deferred || []) !== JSON.stringify(y.deferred || [])) out.push(file + ': deferred callbacks');
    const px = new Map((x.pins || []).map(p => [p.id, p.sha256])), py = new Map((y.pins || []).map(p => [p.id, p.sha256]));
    for (const id of new Set([...px.keys(), ...py.keys()])) if (px.get(id) !== py.get(id)) out.push(id + (px.has(id) ? py.has(id) ? ': changed' : ': no longer reached' : ': newly reached'));
  }
  if (JSON.stringify(a.selectorRegion) !== JSON.stringify(b.selectorRegion)) out.push('selector region');
  for (const page of new Set([...Object.keys(a.pages || {}), ...Object.keys(b.pages || {})])) {
    const x = (a.pages || {})[page] || {}, y = (b.pages || {})[page] || {};
    if (JSON.stringify(x.scripts) !== JSON.stringify(y.scripts)) out.push(page + ': page script list');
    if (x.html !== y.html) out.push(page + ': page HTML');
  }
  for (const f of new Set([...Object.keys(a.machinery || {}), ...Object.keys(b.machinery || {})])) {
    if (JSON.stringify((a.machinery || {})[f]) !== JSON.stringify((b.machinery || {})[f])) out.push('machinery: ' + f);
  }
  return out;
};
test('source guard: the reached set, residuals, selector region, pages and machinery equal the reviewed manifest', async () => {
  assert.equal(MANIFEST.version, 'atlas-savings-consumer-manifest/v4');
  const all = [Snapshot.loadCanonicalInputs(), ...invented.map(asInput)];
  const guard = await computeGuard(ROOT, all);
  assert.deepEqual(diffGuard(MANIFEST.guard, guard), [],
    'unreviewed Savings consumer source change: review the inventory before updating the manifest');
  assert.deepEqual(census(ROOT), MANIFEST.census, 'literal selector routes and raw packet reads');
});

test(CROSS_FILE_SELECTOR, () => {
  const forecast = 'public/forecast.js';
  const packet = 'public/savings-test-packet.js';
  const support = 'public/savings-test-support.js';
  const other = 'public/savings-test-unrelated.js';
  const sources = {
    [forecast]: [
      "const PacketAlias = typeof module !== 'undefined' && module.exports && typeof require === 'function'",
      "  ? require('./savings-test-packet') : root.PacketBridge;",
      'function savingsFundingPublication() {',
      '  // hiddenHelper();',
      '  return local() + PacketAlias.readExternal() + PacketBridge.readExternal() + data.find();',
      '}',
      'function local() { return sharedNumber(); }',
    ].join('\n'),
    [packet]: [
      'function readExternal() { return sharedNumber() + HelperBridge?.readOptional?.(); }',
      'globalThis.PacketBridge = { readExternal };',
    ].join('\n'),
    [support]: [
      'const NodeBridge = require("./savings-test-packet.js");',
      'function sharedNumber() { return NodeBridge.readExternal(); }',
      'function readOptional() { return 3; }',
      'root.HelperBridge = { readOptional };',
    ].join('\n'),
    [other]: [
      'function sharedNumber() { return 4; }',
      'function readExternal() { return 5; }',
      'function hiddenHelper() { return 6; }',
      'function find() { return 7; }',
      'function savingsFundingPublication() { return 8; }',
      '// globalThis.PacketBridge = { readExternal };',
    ].join('\n'),
  };
  const guard = tree => Contract.sourceGuard({ reached: new Map() }, tree, {
    selectorRegion: Contract.selectorRegion(tree),
  });
  const baseline = guard(sources);
  assert.deepEqual(baseline.selectorRegion.map(pin => pin.id), [
    forecast + '#savingsFundingPublication#1',
    forecast + '#local#1',
    packet + '#readExternal#1',
    support + '#sharedNumber#1',
    support + '#readOptional#1',
    other + '#sharedNumber#1',
  ]);
  assert.deepEqual(guard(Object.fromEntries(Object.entries(sources).reverse())), baseline,
    'cycles and source-map insertion order do not affect the region');

  for (const [file, before, after] of [
    [forecast, 'return sharedNumber();', 'return sharedNumber() + 1;'],
    [packet, 'sharedNumber() +', 'sharedNumber() -'],
    [support, 'return 3;', 'return 9;'],
    [other, 'return 4;', 'return 9;'],
  ]) {
    const edited = { ...sources, [file]: sources[file].replace(before, after) };
    assert.deepEqual(diffGuard(baseline, guard(edited)), ['selector region'], file);
  }
  const missingImport = { ...sources, [forecast]: sources[forecast].replace('./savings-test-packet', './missing') };
  assert.throws(() => guard(missingImport), /cannot resolve PacketAlias\.readExternal in public\/missing\.js/);
  const unresolvedMember = { ...sources, [support]: sources[support].replace('function readOptional()', 'function renamed()') };
  assert.throws(() => guard(unresolvedMember), /selector region cannot resolve HelperBridge\.readOptional/);
  const missingModule = { ...sources };
  delete missingModule[support];
  assert.deepEqual(diffGuard(baseline, guard(missingModule)), ['selector region']);
  const unrelated = { ...sources, [other]: sources[other].replace('return 7;', 'return 9;') };
  assert.deepEqual(diffGuard(baseline, guard(unrelated)), [], 'an unrelated object method name does not name an external callee');
  const missingForecastRoot = { ...sources, [forecast]: 'function local() { return 0; }' };
  assert.throws(() => guard(missingForecastRoot), /selector not found in forecast\.js/,
    'a same-named function in another file does not replace the Forecast selector root');
});

// The edit-breakage witnesses of the source guard. The original single case
// runs as the separately named cases below, unchanged, so its parts can run on
// different shards (test/lib/suite-parts.js); EDIT_CASES_SPLIT only divides the
// edit list between two cases.
// Each case runs on an input whose declared executions reach the edited
// code (the withheld From-today producer runs on savings-estimated-close).
const bases = new Map();
const baseFor = async id => { if (!bases.has(id)) bases.set(id, await computeGuard(ROOT, [asInput(byId(id))])); return bases.get(id); };
const cases = [
  ['Budget savings rows helper', 'public/plan.js', 'function budgetDailySavingsRows(packet, inventory, roster = []) {\n  let rows;', 'function budgetDailySavingsRows(packet, inventory, roster = []) {\n  let rows = void 0;', /plan\.js#budgetDailySavingsRows#1: changed/],
  ['Schedule gate', 'public/plan.js', 'function budgetMonthKnobOpts(', 'function zzUnused() { return 0; }\nfunction budgetMonthKnobOpts(', null],
  ['new receiver', 'public/plan.js', 'function budgetDailySavingsRows(', 'function zzNewReceiver(x) { return x; }\nfunction budgetDailySavingsRows(', null],
  ['selector region', 'public/forecast.js', 'function savingsFundingPublication(publication, context = {}) {', 'function savingsFundingPublication(publication, context = {}) {\n    void 0;', /selector region/],
  ['page script list', 'public/index.html', '<script src="/aurora.js"></script>\n<script src="/budget-river.js"></script>', '<script src="/budget-river.js"></script>\n<script src="/aurora.js"></script>', /budget: page script list/],
  ['page HTML bytes', 'public/index.html', '<title>Household finances — payday plan</title>', '<title>Household finances  — payday plan</title>', /budget: page HTML/],
  // The export table and a module-scope binding are outside every function
  // definition: the residual pin covers them (Atlas 6552087494 item 5).
  ['export table (the registry public name list)', 'public/forecast.js', '    get viewRange() { return viewRange; },', '    get viewRange() { return viewRange; },\n    get zzExportAlias() { return viewRange; },', /public\/forecast\.js: residual/],
  // The recommend module's own public name list (where `recommend` is now declared public): same detection, new owner.
  ['export table (the recommend module public name list)', 'public/forecast-recommend.js', "'budgetPeriodProgress', 'periodBankCheck', 'recommend', 'unallocatedCash',", "'budgetPeriodProgress', 'periodBankCheck', 'recommend', 'zzExportAlias', 'unallocatedCash',", /public\/forecast-recommend\.js: residual/],
  // A DOM-driven module the capture cannot execute is pinned whole, so an
  // edit inside its unexecuted painter is caught (pre-review F6).
  ['DOM-driven painter', 'public/budget-blend.js', "    card.classList.add('tile', 't-goals');", "    card.classList.add('tile', 't-goals', 'zz');", /public\/budget-blend\.js: module/],
  ['DOM-driven anonymous wrapper', 'public/budget-blend.js', '(function blendBudget() {', '(function () {', /public\/budget-blend\.js: module/],
  // Declared limits (Atlas 6552087494; Muse 6552134028): their producer and
  // consumer source is guarded even though their values are not captured.
  ['F1 producer (current fromTodayFunding)', 'public/forecast-period-waterfall.js', 'current.fromTodayFunding = { status: forward.status, asOf,', 'current.fromTodayFunding = { status: forward.status, asOf, zzWitness: 1,', /forecast-period-waterfall\.js#publishBudgetPeriodFundingCore#1: changed/],
  ['F1 producer (withheld fromTodayFunding)', 'public/forecast-recommend.js', 'if (period.start <= asOf && period.end >= asOf) period.fromTodayFunding = {', 'if (period.start <= asOf && period.end >= asOf) period.fromTodayFunding = { zzWitness: 1,', /forecast-recommend.js#withholdBudgetPeriodFunding#1: changed/, 'savings-estimated-close'],
  ['F1 consumer (From-today evidence)', 'public/plan.js', 'function calendarFromTodayEvidenceHtml(period, plan) {', 'function calendarFromTodayEvidenceHtml(period, plan) {\n  void 0;', /plan\.js#calendarFromTodayEvidenceHtml#1: changed/],
  ['F1 consumer (Today card)', 'public/plan.js', 'const today = current && current.fromTodayFunding;', 'const today = current && current.fromTodayFunding || undefined;', /plan\.js#budgetTodayCashCardHtml#1: changed/],
  ['F1 consumer (Costs ahead)', 'public/plan.js', 'const today = current?.fromTodayFunding;', 'const today = current?.fromTodayFunding || undefined;', /plan\.js#budgetUpcomingFundingHtml#1: changed/],
  ['F5 producer (afterProposedFunding)', 'public/forecast-period-waterfall.js', 'afterProposedFunding: roundCent(b.period.balanceAfterDeductions - row.contribution', 'afterProposedFunding: roundCent(b.period.balanceAfterDeductions + 7 - row.contribution', /forecast-period-waterfall\.js#publishBudgetPeriodFundingCore#1: changed/],
  ['F5 consumer (Balance After Deductions)', 'public/plan.js', 'fundedBalanceKnown ? funding.afterProposedFunding', 'fundedBalanceKnown ? funding.afterProposedFunding + 0', /plan\.js#calendarWaterfallHtml#1: changed/],
  ['pools gate consumer (compact stock)', 'public/plan.js', 'savingsInventory?.pools?.length === 2', 'savingsInventory?.pools?.length >= 2', /plan\.js#calendarWaterfallHtml#1: changed/],
  ['F1 consumer (spending section)', 'public/plan.js', "funding = period.timelineRole === 'current' ? period.fromTodayFunding : null;", "funding = period.timelineRole === 'current' ? period.fromTodayFunding || undefined : null;", /plan\.js#budgetSpendingSectionHtml#1: changed/],
  ['F1 consumer (calendar waterfall)', 'public/plan.js', '  </div>`;\n  const today = period.fromTodayFunding;\n  const todayHtml', '  </div>`;\n  const today = period.fromTodayFunding || undefined;\n  const todayHtml', /plan\.js#calendarWaterfallHtml#1: changed/],
  ['F5 consumer (Balance After Deductions timeline)', 'public/plan.js', 'function badTimelineHtml(advice, compactOverview, savingsContext) {', 'function badTimelineHtml(advice, compactOverview, savingsContext) {\n  void 0;', /plan\.js#badTimelineHtml#1: changed/],
  // The served page and the evidence writer are machinery (pre-review
  // 6553590628 B-2, S-5): an edit to either is a guard change.
  ['served-page transform', 'server.js', "  .replace('Running build unavailable', RunningBuild.label(__dirname, runningBuildSha));", "  .replace('Running build unavailable', RunningBuild.label(__dirname, runningBuildSha)).replace('</body>', '</body>');", /machinery: server\.js/],
  ['evidence writer', 'scripts/ci-output.js', "'use strict';", "'use strict';\nvoid 0;", /machinery: scripts\/ci-output\.js/],
  // An assigned property handler is a deferred registration too (S-4).
  ['property handler', 'public/budget-surface.js', "'use strict';", "'use strict';\nif (typeof document !== 'undefined' && document.body) document.body.onclick = function zzPaint() { return 1; };", /public\/budget-surface\.js: (mode|deferred)/],
];
const tag = '<script src="/budget-polish.js"></script>';
const EDIT_CASES_SPLIT = 12;
async function runEditCases(list) {
  for (const [name, file, find, replace, expect, inputId = 'savings-live-partial'] of list) {
    const one = [asInput(byId(inputId))];
    const base = await baseFor(inputId);
    const dir = editedTree(file, find, replace);
    try {
      if (name === 'new receiver') {
        // Wire the new function into the rendered path so it executes.
        const p = path.join(dir, 'public/plan.js');
        fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/(function budgetDailySavingsRows\([^)]*\) \{)/, '$1\n  zzNewReceiver(packet);'));
      }
      const g = await computeGuard(dir, one);
      const diff = diffGuard(base, g);
      if (name === 'Schedule gate') {
        // An unrelated added function leaves reached pins and residuals alone.
        assert.deepEqual(diff.filter(d => !/budgetMonthKnobOpts/.test(d)), [], name + ': unrelated addition does not trip');
      } else if (name === 'new receiver') {
        assert.ok(diff.some(d => /zzNewReceiver#1: newly reached/.test(d)), name + ': ' + diff.join('; '));
      } else {
        assert.ok(diff.some(d => expect.test(d)), name + ': ' + diff.join('; '));
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
}
test('source guard breaks on a changed downstream helper, a new receiver, a new route form, a selector edit or a page script change — edit cases before EDIT_CASES_SPLIT', async () => {
  await runEditCases(cases.slice(0, EDIT_CASES_SPLIT));
});

test('source guard breaks on a changed downstream helper, a new receiver, a new route form, a selector edit or a page script change — edit cases from EDIT_CASES_SPLIT', async () => {
  await runEditCases(cases.slice(EDIT_CASES_SPLIT));
});

test('source guard breaks on a changed downstream helper, a new receiver, a new route form, a selector edit or a page script change — aliased and computed selector routes', async () => {
  // An aliased or computed selector route that executes is observed, and the
  // validators refuse an unexplained route.
  for (const [name, call] of [['alias', 'const pick = Forecast.savingsFundingPublication; pick(ctx.advice?.savingsFunding, { asOf: ctx.asOf });'],
    ['computed', "Forecast['savings' + 'FundingPublication'](ctx.advice?.savingsFunding, { asOf: ctx.asOf });"]]) {
    const dir = editedTree('public/plan.js', 'function budgetDailySavingsFor(ctx, periodId = null) {',
      'function zzRoute(ctx) { ' + call + ' }\nfunction budgetDailySavingsFor(ctx, periodId = null) {\n  zzRoute(ctx);');
    try {
      const capture = Capture.capturePages(byId('savings-live-partial').doc.data, byId('savings-live-partial').doc.periods, dir);
      assert.ok(capture.observations.some(o => o.route === 'public/plan.js#zzRoute<public/plan.js#budgetDailySavingsFor'), name + ' route observed');
      const input = byId('savings-live-partial').doc;
      const head = { ...Snapshot.buildFiguresSnapshot(input.data, input.periods) };
      Snapshot.__putCaptureEvidence(head, '', capture);
      const clean = { ...Snapshot.buildFiguresSnapshot(input.data, input.periods) };
      Snapshot.__putCaptureEvidence(clean, '', Capture.capturePages(input.data, input.periods, ROOT));
      assert.equal(Comment.captureEvidenceProblems(clean, ['']), 0, 'the unedited capture is valid');
      assert.ok(Comment.captureEvidenceProblems(head, ['']) > 0, name + ' route is unexplained');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('source guard breaks on a changed downstream helper, a new receiver, a new route form, a selector edit or a page script change — unsupported script elements fail closed', async () => {
  // Every script element is accounted for: an unsupported form fails closed
  // instead of silently loading less than the browser (pre-review F2).
  for (const [name, replacement] of [
    ['query string', '<script src="/budget-polish.js?v=2"></script>'],
    ['single quotes', "<script src='/budget-polish.js'></script>"],
    ['relative path', '<script src="budget-polish.js"></script>'],
    ['extra attribute', '<script defer src="/budget-polish.js"></script>'],
    ['module', '<script type="module" src="/budget-polish.js"></script>'],
    ['added versioned script', tag + '\n<script src="/zz-extra.js?v=1"></script>'],
    ['inline script', tag + '\n<script>window.zz = 1;</script>'],
    ['unterminated', tag + '\n<script src="/zz.js">'],
    ['commented script', tag + '\n<!-- <script src="/zz-hidden.js"></script> -->'],
    ['inline event handler', tag + '\n<img src="x" onerror="void 0">'],
    // Design 6554987596 §8: handler attributes in any tag spelling, and
    // scripts inside a template.
    ['handler after a quoted value', tag + '\n<img src="x"onerror="void 0">'],
    ['handler after a slash', tag + '\n<img/onerror="void 0">'],
    ['handler after a quoted >', tag + '\n<img alt=">" onerror="void 0">'],
    ['upper-case handler', tag + '\n<IMG SRC="x" ONERROR="void 0">'],
    ['unquoted handler on svg', tag + '\n<svg onload=void(0)></svg>'],
    ['script inside a template', tag + '\n<template><script src="/zz-template.js"></script></template>'],
  ]) {
    const dir = editedTree('public/index.html', tag, replacement);
    try {
      assert.throws(() => Capture.pageScripts('budget', dir), /unsupported|unterminated/, name + ' fails closed');
      assert.throws(() => Capture.capturePages(byId('savings-live-partial').doc.data, byId('savings-live-partial').doc.periods, dir), /page capture/, name + ': the capture refuses to run');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('source guard breaks on a changed downstream helper, a new receiver, a new route form, a selector edit or a page script change — runtime script loading is a load error', async () => {
  // A script the page creates or imports at runtime is a load error, even
  // when the page catches the failure itself (pre-review 6553590628 S-3).
  for (const [name, code, expect] of [
    ['runtime script element', "try { document.createElement('script'); } catch (e) {}", /runtime load: script element/],
    ['runtime import', "import('/zz-module.js').catch(() => {});", /dynamic import is unsupported/],
    // Design 6554987596 §8: the masked forms and the runtime loaders.
    ['import split by a comment', "try { import /*x*/ ('/zz-module.js').catch(() => {}); } catch (e) {}", /dynamic import is unsupported/],
    ['import split by a line break', "try { import\n('/zz-module.js').catch(() => {}); } catch (e) {}", /dynamic import is unsupported/],
    ['eval', "try { eval('1'); } catch (e) {}", /eval is unsupported/],
    ['Function constructor', "try { Function('return 1')(); } catch (e) {}", /Function constructor is unsupported/],
    ['new Function', "try { new Function('return 1'); } catch (e) {}", /Function constructor is unsupported/],
    ['string-argument timer', "setTimeout('void 0', 1);", /string-argument timer is unsupported/],
    ['string timer through a variable', "const zzCode = 'void 0'; setTimeout(zzCode, 1);", /runtime load: string-argument timeout/],
    ['runtime iframe', "try { document.createElement('IFRAME'); } catch (e) {}", /runtime load: iframe element/],
    ['runtime frame', "try { document.createElementNS('x', 'frame'); } catch (e) {}", /runtime load: frame element/],
    ['document.write', "try { document.write('<p>'); } catch (e) {}", /runtime load: document\.write/],
    ['document.writeln', "try { document.writeln('<p>'); } catch (e) {}", /runtime load: document\.writeln/],
    ['Worker', "try { new Worker('/zz.js'); } catch (e) {}", /runtime load: Worker/],
    ['SharedWorker', "try { new SharedWorker('/zz.js'); } catch (e) {}", /runtime load: SharedWorker/],
    ['importScripts', "try { importScripts('/zz.js'); } catch (e) {}", /runtime load: importScripts/],
    ['service worker', "try { navigator.serviceWorker.register('/zz.js'); } catch (e) {}", /runtime load: service worker registration/],
  ]) {
    const dir = editedTree('public/budget-polish.js', "'use strict';", "'use strict';\n" + code);
    try {
      const capture = Capture.capturePages(byId('savings-live-partial').doc.data, byId('savings-live-partial').doc.periods, dir);
      assert.ok(capture.runs.find(r => r.page === 'budget').loadErrors.some(e => expect.test(e)), name + ' is a load error');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('source guard breaks on a changed downstream helper, a new receiver, a new route form, a selector edit or a page script change — comment-hidden handlers, inert mentions, escaped identifiers and runtime code generation', async () => {
  // Table r4 §5 and r4.1 §3 (pre-review 6558436817 R6), on a three-state
  // input (the loading boundary does not depend on it). A comment ends at
  // <!-->, <!---> or --!>, so a handler after one is markup (the trailing -->
  // hid it from the earlier scanner). The raw-text scan refuses an import the
  // masked scan's regex-after-) heuristic hides, and, the disclosed
  // conservative cost, every inert mention of import(, eval or Function( in a
  // string literal, a comment or a regex literal.
  const quick = byId('opening-gap-unfunded').doc;
  for (const [name, replacement] of [
    ['handler after <!-->', tag + '\n<!--> <img src="x" onerror="void 0"> -->'],
    ['handler after <!--->', tag + '\n<!---> <img src="x" onerror="void 0"> -->'],
    ['handler after a comment closed by --!>', tag + '\n<!-- x --!><img src=x onerror="void 0"> -->'],
  ]) {
    const dir = editedTree('public/index.html', tag, replacement);
    try {
      assert.throws(() => Capture.pageScripts('budget', dir), /unsupported inline event handler/, name + ' fails closed');
      assert.throws(() => Capture.capturePages(quick.data, quick.periods, dir), /page capture/, name + ': the capture refuses to run');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  const mentions = [['import(', "import('/zz.js')", 'import()', /dynamic import is unsupported/],
    ['eval', "eval('x')", 'eval', /eval is unsupported/], ['Function(', "Function('x')", 'Function()', /Function constructor is unsupported/]];
  for (const [name, code, expect] of [
    ['import hidden by the regex-after-) heuristic', "if (typeof zz !== 'undefined') /'/.test(zz); import('/zz-module.js').catch(() => {}); var zzRe = /'/;", /dynamic import is unsupported \(raw text\)/],
    ...mentions.flatMap(([what, text, pattern, error]) => [['a string literal mention of ' + what, 'const zzText = ' + JSON.stringify(text) + ';', error],
      ['a comment mention of ' + what, '// ' + text, error], ['a regex literal mention of ' + what, 'const zzRe = /' + pattern + '/;', error]]),
  ]) {
    const dir = editedTree('public/budget-polish.js', "'use strict';", "'use strict';\n" + code);
    try {
      const capture = Capture.capturePages(quick.data, quick.periods, dir);
      assert.ok(capture.runs.find(r => r.page === 'budget').loadErrors.some(e => expect.test(e)), name + ' is refused (a load error)');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  // Astra MEDIUM 4 (adopted addendum 6560714968 §5): escaped identifiers are
  // the enumerated forms to the engine, so the scan also runs on the text
  // with every \uHHHH and \u{H+} decoded; L1-L6 are the byte-exact witnesses
  // (each passes both the raw and the masked scan undecoded). An escape that
  // cannot be decoded fails closed; malformed syntax stays a load error; a
  // legitimate string escape loads.
  for (const [name, code, expect] of [
    ['L1 \\u0065val', 'try { \\u0065val("1"); } catch (e) {}', /eval is unsupported \(decoded escapes\)/],
    ['L2 \\u{65}val', 'try { \\u{65}val("1"); } catch (e) {}', /eval is unsupported \(decoded escapes\)/],
    ['L3 ev\\u0061l', 'try { ev\\u0061l("1"); } catch (e) {}', /eval is unsupported \(decoded escapes\)/],
    ['L4 \\u0046unction', 'try { \\u0046unction("1")(); } catch (e) {}', /Function constructor is unsupported \(decoded escapes\)/],
    ['L5 new \\u0046unction', 'try { new \\u0046unction("1"); } catch (e) {}', /Function constructor is unsupported \(decoded escapes\)/],
    ['L6 set\\u0054imeout', 'set\\u0054imeout("1");', /string-argument timer is unsupported \(decoded escapes\)/],
    // Atlas 6562644400 §2 forms the scans still refuse (the comment-split
    // forms they miss are the runtime witnesses below).
    ['new, comment, escaped Function', 'try { new/**/\\u0046unction("1"); } catch (e) {}', /Function constructor is unsupported \(decoded escapes\)/],
    ['escaped eval, comment before (', 'try { \\u0065val/**/("1"); } catch (e) {}', /eval is unsupported \(decoded escapes\)/],
    ['an escape above U+10FFFF', 'const zzText = "\\u{110000}";', /invalid unicode escape/],
    ['a truncated escape', 'const zzText = "\\u12";', /invalid unicode escape/],
    ['malformed syntax after decoding', 'const zz\\u0020x = 1;', /SyntaxError|Invalid|Unexpected/],
  ]) {
    const dir = editedTree('public/budget-polish.js', "'use strict';", "'use strict';\n" + code);
    try {
      const capture = Capture.capturePages(quick.data, quick.periods, dir);
      assert.ok(capture.runs.find(r => r.page === 'budget').loadErrors.some(e => expect.test(e)), name + ' is refused (a load error)');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  // Runtime loading refusal (Atlas 6565803810, adopted by Muse 6565843385;
  // writer's statement #813 6565818984). Each witness's generated body would
  // call document.write, which the DOM stub records as a runtime load, so "the
  // body did not run" is observable. Every context-owned attempt, caught or
  // not, at load or at a later render, records `code generation (...)`, so the
  // run carries load errors and both validators read the capture INVALID.
  // Exact byte forms from 6562644400 and 6563244080: the template and await
  // decoys, the // comment ended by CR, U+2028 or U+2029, and the HTML-like
  // comments; plus the async constructor reached from a context function.
  const BODY = '"document.write(\'zz\')"';
  const RUNTIME = [
    ['Atlas 6562644400 §2 exact form', '\\u0046unction/**/(' + BODY + ')();', 'Function'],
    // The decoy's `\${` is a literal "${" to the engine (so the call between
    // the two templates is live code) but read the masking scanner as a
    // substitution opener (receipt 6563244080's template decoy).
    ['template decoy around it', 'const zzA = `\\${`; \\u0046unction/**/(' + BODY + ')(); const zzB = `}`;', 'Function'],
    ['await decoy around it', 'let await = 1; let zzX = await / 1; \\u0046unction/**/(' + BODY + ')(); let zzY = 1 / 1;', 'Function'],
    ['// comment ended by CR', '\\u0046unction//x\r(' + BODY + ')();', 'Function'],
    ['// comment ended by U+2028', '\\u0046unction//x\u2028(' + BODY + ')();', 'Function'],
    ['// comment ended by U+2029', '\\u0046unction//x\u2029(' + BODY + ')();', 'Function'],
    ['<!-- comment', '\\u0046unction<!--x\n(' + BODY + ')();', 'Function'],
    ['line-start --> comment', '\\u0046unction\n-->x\n(' + BODY + ')();', 'Function'],
    ['caught attempt', 'try { \\u0046unction/**/(' + BODY + ')(); } catch (e) {}', 'Function'],
    ['caught async constructor', 'try { (async function () {}).constructor(' + BODY + '); } catch (e) {}', 'AsyncFunction'],
    ['caught generator constructor', 'try { (function* () {}).constructor(' + BODY + '); } catch (e) {}', 'GeneratorFunction'],
    ['caught function constructor through a context function', 'try { (function () {}).constructor(' + BODY + ')(); } catch (e) {}', 'Function'],
  ];
  const checkText = fs.readFileSync(path.join(ROOT, '.github/workflows/figures-review.yml'), 'utf8').split(/\r?\n/);
  const mStart = checkText.findIndex(l => /^\s*\/\//.test(l) && l.includes('Savings capture evidence'));
  const mEnd = checkText.findIndex((l, i) => i > mStart && /^\s*const digestState\b/.test(l));
  const mirrorFn = vm.runInNewContext('(function (head, headInputs, has, DIGEST) { let invalid = 0;\n'
    + checkText.slice(mStart, mEnd).map(l => (l.trim() === '' ? '' : l.slice(12))).join('\n') + '\nreturn invalid; })',
  { require: n => { assert.equal(n, 'crypto'); return require(n); } });
  const bothValidators = capture => {
    const evidence = {};
    Snapshot.__putCaptureEvidence(evidence, '', capture);
    const head = { ...Snapshot.buildFiguresSnapshot(clone(quick.data), quick.periods == null ? null : clone(quick.periods)), ...evidence };
    for (const k of Object.keys(head)) if (head[k] === undefined) delete head[k];
    return [Comment.captureEvidenceProblems(head, ['']),
      mirrorFn(head, new Map(), (m, k) => m !== null && Object.prototype.hasOwnProperty.call(m, k), /^[a-f0-9]{64}$/)];
  };
  const refusedAtRuntime = (name, capture, page, entry) => {
    const errors = capture.runs.find(r => r.page === page).loadErrors;
    assert.ok(errors.includes('runtime load: code generation (' + entry + ')'), name + ': the attempt is recorded (' + entry + ')');
    assert.ok(!errors.some(e => /document\.write/.test(e)), name + ': the generated body did not run');
    const [f, m] = bothValidators(capture);
    assert.ok(f > 0 && m > 0, name + ': both validators read the capture INVALID (' + f + '/' + m + ')');
  };
  for (const [name, code, entry] of RUNTIME) {
    const dir = editedTree('public/budget-polish.js', "'use strict';", "'use strict';\n" + code);
    try { refusedAtRuntime(name, Capture.capturePages(quick.data, quick.periods, dir), 'budget', entry); }
    finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  // At a later render: inside a function the page calls while rendering
  // (Budget's daily-savings helper, reached in every Budget state after
  // load), caught by the page itself.
  for (const [name, file, find, page] of [
    ['caught attempt during Budget renders', 'public/plan.js', 'function budgetDailySavingsFor(ctx, periodId = null) {', 'budget'],
  ]) {
    const dir = editedTree(file, find, find + '\n  try { \\u0046unction/**/(' + BODY + ')(); } catch (e) {}');
    try { refusedAtRuntime(name, Capture.capturePages(quick.data, quick.periods, dir), page, 'Function'); }
    finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  // Named limitation, not closed (adopted; not a sandbox): a host-realm object
  // reachable from page code, here the contextified global itself, exposes the
  // host Function, which the context restriction and interceptors do not
  // cover; its body runs in the host realm (so a host-global marker shows it).
  // Asserted as measured so a change in either direction is noticed.
  {
    const dir = editedTree('public/budget-polish.js', "'use strict';",
      "'use strict';\ntry { constructor.constructor('globalThis.__zzHostRan = (globalThis.__zzHostRan || 0) + 1')(); } catch (e) {}");
    try {
      delete globalThis.__zzHostRan;
      const errors = Capture.capturePages(quick.data, quick.periods, dir).runs.find(r => r.page === 'budget').loadErrors;
      assert.ok(globalThis.__zzHostRan > 0 && !errors.some(e => /code generation/.test(e)),
        'named limit (constructor chaining through a host object): the host Function runs, unintercepted');
    } finally { delete globalThis.__zzHostRan; fs.rmSync(dir, { recursive: true, force: true }); }
  }
  {
    const dir = editedTree('public/budget-polish.js', "'use strict';", "'use strict';\nconst zzText = '\\u00b7\\u2212\\u{1F600}'; const zzQuote = \"\\u0022\";");
    try {
      const capture = Capture.capturePages(quick.data, quick.periods, dir);
      assert.deepEqual(capture.runs.find(r => r.page === 'budget').loadErrors, [], 'a legitimate string escape loads');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('source guard breaks on a changed downstream helper, a new receiver, a new route form, a selector edit or a page script change — deferred registrations', async () => {
  // Deferred registrations the capture never invokes are recorded: any on*
  // name on the document, the window's named list, and setAttribute.
  for (const [name, code, kind] of [
    ['document handler, any name', "document.onzzcustom = () => {};", 'document-handler:onzzcustom'],
    ['window handler from the list', "window.onscrollend = () => {};", 'window-handler:onscrollend'],
    ['handler through setAttribute', "document.getElementById('zz').setAttribute('onclick', 'void 0');", 'attribute-handler:onclick'],
  ]) {
    const dir = editedTree('public/budget-polish.js', "'use strict';", "'use strict';\n" + code);
    try {
      const capture = Capture.capturePages(byId('savings-live-partial').doc.data, byId('savings-live-partial').doc.periods, dir);
      const kinds = capture.deferred.get('public/budget-polish.js');
      assert.ok(kinds && kinds.has(kind), name + ' is recorded as a deferred registration');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  assert.ok(Capture.WINDOW_HANDLER_EVENTS.includes('scrollend') && Object.isFrozen(Capture.WINDOW_HANDLER_EVENTS), 'the finite window list is a pinned constant');
});

test('source guard: protection does not depend on wrapper syntax; literals are exact; data and exports are residual', () => {
  const guardOf = (src, reachedNames, deferred) => {
    const ranges = [[0, src.length]];
    const wrapperStart = src.indexOf('function');
    ranges.push([wrapperStart, src.lastIndexOf('}') + 1]);
    for (const name of reachedNames) {
      const at = src.indexOf('function ' + name + '(');
      ranges.push([at, src.indexOf('}', at) + 1]);
    }
    const reach = { reached: new Map([['public/zz.js', ranges]]), deferred: new Map(deferred ? [['public/zz.js', new Set(deferred)]] : []) };
    return Contract.sourceGuard(reach, { 'public/zz.js': src }, {}).modules['public/zz.js'];
  };
  const body = "\n  const LIMIT = 0.5;\n  function paint(x) { return x > LIMIT ? 'a  b' : 'c'; }\n  function boot() { return 1; }\n  const Api = { boot };\n  root.Api = Api;\n  boot();\n";
  const named = '(function blend(root) {' + body + '})(this);\n';
  const anonymous = '(function (root) {' + body + '})(this);\n';
  const a = guardOf(named, ['boot']), b = guardOf(anonymous, ['boot']);
  // The wrapper's own header text differs, so the residual digests differ;
  // what is pinned, and every verdict below, is the same for both.
  assert.equal(a.mode, b.mode); assert.deepEqual(a.pins, b.pins, 'named and anonymous wrappers pin the same definitions');
  assert.deepEqual(a.pins.map(p => p.id), ['public/zz.js#boot#1']);
  const edit = (src, find, repl) => src.replace(find, repl);
  for (const src of [named, anonymous]) {
    const base = guardOf(src, ['boot']);
    assert.notDeepEqual(guardOf(edit(src, 'const Api = { boot };', 'const Api = { boot, zz: boot };'), ['boot']).residual, base.residual, 'export table edit');
    assert.notDeepEqual(guardOf(edit(src, 'const LIMIT = 0.5;', 'const LIMIT = 0.6;'), ['boot']).residual, base.residual, 'module-scope data edit');
    assert.notDeepEqual(guardOf(edit(src, '  boot();', '  boot ()\n;'), ['boot']).residual, base.residual, 'a line break in code is significant');
    assert.deepEqual(guardOf(edit(src, '  boot();', '      boot();'), ['boot']).residual, base.residual, 'indentation in code is not');
    assert.deepEqual(guardOf(edit(src, 'root.Api = Api;', 'root.Api  =  Api;'), ['boot']).residual, base.residual, 'nor is a run of spaces');
    // The unexecuted painter is the declared unexecuted-path limit in a
    // function-level module, identically for both wrappers...
    assert.deepEqual(guardOf(edit(src, "'a  b'", "'a b'"), ['boot']), base, 'unexecuted helper: declared limit');
    // ...and a whole-module pin once the module registers callbacks the
    // capture never invokes, again identically for both wrappers.
    const whole = guardOf(src, ['boot'], ['mutation-observer']);
    assert.equal(whole.mode, 'module');
    assert.notEqual(guardOf(edit(src, "'a  b'", "'a b'"), ['boot'], ['mutation-observer']).sha256, whole.sha256, 'string edit in a DOM-driven module');
  }
  // Whitespace inside a literal is exact; outside it is normalised.
  const lit = t => { const l = new Uint8Array(t.length); Contract.mask(t, l); return Contract.normaliseCode(t, l); };
  assert.notEqual(lit("x = 'a  b';"), lit("x = 'a b';"));
  assert.equal(lit('x  =  1;'), lit('x = 1;'));
  assert.notEqual(lit('a\n(b)'), lit('a (b)'));
  // A module with no executed function has no established reach.
  assert.equal(guardOf(named, []).mode, 'module');
});

// ---- observed output: the real page entries against the capture evidence ----
const pageAndEvidence = (input, perturbations = {}, options = {}) => Capture.withPerturbations(perturbations, () => {
  const capture = Capture.capturePages(input.doc.data, input.doc.periods, ROOT, { recordHtml: true, ...options });
  const evidence = {}; Snapshot.__putCaptureEvidence(evidence, '', capture);
  const page = capture.runs.map(r => r.states.map(s => r.page + '|' + s.id + '|' + JSON.stringify(s.html))).flat().join('\n');
  return { page, evidence, capture };
});
const evidenceMoved = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => a[k] !== b[k]);
const editFunding = edit => recommend => function wrapped(...args) {
  const advice = recommend.apply(this, args);
  if (advice && advice.savingsFunding) edit(advice.savingsFunding, args);
  return advice;
};
const BASELINES = new Map();
const baseline = id => { if (!BASELINES.has(id)) BASELINES.set(id, pageAndEvidence(byId(id))); return BASELINES.get(id); };
function expectMoves(id, perturbations, why) {
  const before = baseline(id), after = pageAndEvidence(byId(id), perturbations);
  assert.notEqual(after.page, before.page, why + ': the rendered page moves (the probe reaches a consumer)');
  assert.ok(evidenceMoved(before.evidence, after.evidence).length > 0, why + ': the capture evidence moves');
}

test('the three context witnesses: null vs omitted periodId, context.plan, Budget advice options', () => {
  // 1. A selector that answers an explicit periodId: null differently.
  expectMoves('savings-live-partial', { savingsFundingPublication: real => function (pub, ctx) {
    const r = real.apply(this, arguments);
    if (ctx && Object.prototype.hasOwnProperty.call(ctx, 'periodId') && ctx.periodId === null && r && r.period && typeof r.period.availableNow === 'number') {
      return { ...r, period: { ...r.period, availableNow: r.period.availableNow + 1 } };
    }
    return r;
  } }, 'periodId null vs omitted');
  // 2. A selector keyed on context.plan (the mount passes it).
  expectMoves('savings-live-partial', { savingsFundingPublication: real => function (pub, ctx) {
    return ctx && ctx.plan && ctx.plan.savingsEarmarks ? null : real.apply(this, arguments);
  } }, 'context.plan');
  // 3. An engine option that only Budget's own advice inputs carry
  //    (Forecast.budgetRecommendInputs supplies targetBuffer and the other
  //    Budget knobs). The probe moves the payday lens's proposal, which the
  //    page prints as "Proposed this payday" (#1441: the schedule's payday
  //    rows are withheld wherever they do not reprint that Budget top-up, so
  //    they are no longer a consumer the probe can rely on).
  expectMoves('savings-deficit-cover', { recommend: real => function (plan, asOf, opts) {
    const advice = real.apply(this, arguments);
    const lens = opts && opts.targetBuffer !== undefined && advice.savingsFunding
      && Array.isArray(advice.savingsFunding.lenses) ? advice.savingsFunding.lenses.find(l => l && l.key === 'payday') : null;
    if (lens && lens.ready && typeof lens.proposal === 'number') lens.proposal += 20;
    return advice;
  } }, 'Budget advice options');
  assert.equal(Capture.perturbed(), false, 'perturbations are cleared after each run');
});

// Adopted design 6555036724: each exact-context anchor is computed by its own
// call; the discriminating witnesses move the observation and its own anchor
// together, and substituting another anchor reads INVALID.
const adviceLines = evidence => Object.keys(evidence).filter(k => /^savings\.capture\.advice\.\d+$/.test(k)).map(k => [k, evidence[k].split('|')]);
const observationsOf = evidence => Object.keys(evidence).filter(k => /^savings\.capture\.o\d+$/.test(k)).map(k => evidence[k].split('|'));
test('the per-advice anchors move with the context witnesses; another anchor substituted reads INVALID', () => {
  const input = byId('savings-live-partial');
  const itemized = Snapshot.buildFiguresSnapshot(input.doc.data, input.doc.periods);
  assert.equal(Comment.captureEvidenceProblems({ ...itemized, ...baseline('savings-live-partial').evidence }, ['']), 0, 'the unedited capture is valid');
  for (const [why, selector, field, predicts] of [
    ['null-only witness', real => function (pub, ctx) {
      return ctx && Object.prototype.hasOwnProperty.call(ctx, 'periodId') && ctx.periodId === null ? null : real.apply(this, arguments);
    }, 7, ctx => /periodId=null/.test(ctx)],
    ['plan-key-only witness', real => function (pub, ctx) {
      return ctx && ctx.plan && ctx.plan.savingsEarmarks ? null : real.apply(this, arguments);
    }, 8, ctx => /plan=entry-plan/.test(ctx)],
  ]) {
    const run = pageAndEvidence(input, { savingsFundingPublication: selector });
    const anchors = adviceLines(run.evidence);
    assert.ok(anchors.length > 0, why + ': anchors recorded');
    for (const [, a] of anchors) {
      if (a[1] === 'budget') {
        assert.equal(a[6], 'object', why + ': the omitted-periodId anchor is unchanged');
        assert.equal(a[field], 'null', why + ': its own anchor moved');
      }
    }
    const routed = observationsOf(run.evidence).filter(o => predicts(o[4]));
    assert.ok(routed.length > 0 && routed.every(o => o[6] === 'null'), why + ': the observations moved with it');
    const head = { ...itemized, ...run.evidence };
    assert.ok(Comment.captureEvidenceProblems(head, ['']) > 0, why + ': the versioned anchor invariant fails closed');
    // Substitute the omitted-periodId anchor for the witness's own anchor:
    // the observations then disagree with the anchor that predicts them.
    const swapped = { ...head };
    for (const [k, a] of anchors) if (a[1] === 'budget') swapped[k] = [...a.slice(0, field), a[6], ...a.slice(field + 1)].join('|');
    const disagree = observationsOf(swapped).filter(o => o[0] === 'budget' && predicts(o[4])).length;
    assert.ok(disagree > 0 && Comment.captureEvidenceProblems(swapped, ['']) >= disagree, why + ': another anchor substituted reads INVALID');
  }
  assert.equal(Capture.perturbed(), false, 'perturbations are cleared after each run');
});

// The state-equality invariant (6554987596 §4): no declared Budget state
// variable is an input of recommend, so every Budget state's advice is built
// from identical arguments.
test('state-equality invariant: every Budget state calls recommend with identical arguments', () => {
  const serial = value => JSON.stringify(value, (key, v) => (typeof v === 'function' ? 'fn:' + v.name : v === undefined ? '<undefined>' : v));
  for (const id of ['savings-live-partial', 'card-paid-clear']) {
    const input = byId(id);
    const calls = [];
    const capture = Capture.withPerturbations({ recommend: real => function (...args) {
      // The Stack page's own recommend (its shell, at boot; observed as a Stack read) is not one of the previous Budget
      // page's states.
      // Decided as the capture decides it: by the first page frame (the file that called recommend).
      const caller = /(public\/[\w.-]+\.js):\d+:\d+/.exec(String(new Error().stack).split('\n').slice(1).join('\n'));
      if (!(caller && /^public\/stack-[\w-]+\.js$/.test(caller[1]))) calls.push({ args: serial(args) });
      return real.apply(this, args);
    } }, () => Capture.capturePages(input.doc.data, input.doc.periods, ROOT));
    // The previous Budget page's states: every other recommend call is one of its calls.
    const budget = calls.map(c => c.args);
    const states = capture.runs.find(r => r.page === 'budget').states.length;
    assert.ok(states > 3 && budget.length >= states && budget.length % states === 0, id + ': recommend runs equally in every Budget state');
    const per = budget.length / states;
    for (let s = 1; s < states; s++) {
      assert.deepEqual(budget.slice(s * per, (s + 1) * per), budget.slice(0, per), id + ': state ' + s + ' calls recommend with the default state\'s arguments');
    }
  }
});

test('the four earlier omission classes, through the real entries', () => {
  const item = (sf, key) => sf.backing.items.find(i => i.key === key);
  expectMoves('savings-live-partial', { recommend: editFunding(sf => { sf.period.proposal += 1; }) }, 'funding-sheet line (Unsent top-up)');
  expectMoves('savings-live-partial', { recommend: editFunding(sf => { sf.rows[1].neededRange = {}; }) }, '{} vs absent neededRange');
  expectMoves('savings-live-partial', { recommend: editFunding(sf => { delete sf.rows[1].commitmentCost; sf.rows[1].commitmentCost = {}; }) }, '{} vs absent commitmentCost');
  expectMoves('savings-live-partial', { recommend: editFunding(sf => { item(sf, 'near@2026-10-21').neededRange = {}; }) }, '{} vs absent member neededRange');
  const costed = sf => sf.rows.find(r => r.commitmentCost);
  const a = pageAndEvidence(byId('savings-chained-closes'), { recommend: editFunding(sf => { costed(sf).commitmentCost.originalCost = { status: 'known', amount: 80, range: null }; }) });
  const b = pageAndEvidence(byId('savings-chained-closes'), { recommend: editFunding(sf => { costed(sf).commitmentCost.originalCost = { status: 'known', amount: 80 }; }) });
  assert.notEqual(a.page, b.page, 'cost range null vs absent renders differently');
  assert.ok(evidenceMoved(a.evidence, b.evidence).length > 0, 'cost range null vs absent moves the evidence');
  expectMoves('savings-estimated-close', { recommend: editFunding(sf => {
    const view = sf.periodViews.find(v => v.packet && v.packet.forecastClosing && v.packet.forecastClosing.status === 'ready'
      && v.packet.forecastClosing.items.length === 2 && (v.packet.forecastClosing.allocations || []).length === 2);
    const close = view.packet.forecastClosing, [r0, r1] = close.rows;
    const sum = k => Math.round((r0[k] + r1[k]) * 100) / 100;
    close.rows = [{ ...r0, key: 'group:invented-pair', label: 'Invented pair', members: [...r0.members, ...r1.members],
      forecastSaved: sum('forecastSaved'), forecastContribution: sum('forecastContribution'), needed: sum('needed'), stillToFund: sum('stillToFund') }];
    const [x, y] = close.allocations; x.amount += 0.1; y.amount -= 0.1;
  }) }, 'member redistribution in a grouped close');
});

test('instrumentation is neutral: same-realm uninstrumented and instrumented renders are identical; the wrapper preserves receiver, arguments, results and exceptions', () => {
  // The page's own Forecast runs in the page realm in both runs; only the
  // observer differs (Atlas 6552087494 item 4).
  for (const id of ['savings-live-partial', 'savings-chained-closes', 'card-paid-clear']) {
    const input = byId(id);
    const observed = Capture.capturePages(input.doc.data, input.doc.periods, ROOT, { recordHtml: true });
    const plain = Capture.capturePages(input.doc.data, input.doc.periods, ROOT,
      { recordHtml: true, instrument: false, states: observed.stateList });
    assert.equal(plain.observations.length, 0, id + ': the uninstrumented run observes nothing');
    assert.deepEqual(plain.runs.map(r => r.states.map(s => [s.id, s.error, s.html])),
      observed.runs.map(r => r.states.map(s => [s.id, s.error, s.html])), id + ': identical rendered pages, state by state');
    assert.ok(observed.observations.every(o => o.error === null), id + ': no observed call threw');
    const e1 = {}, e2 = {};
    Snapshot.__putCaptureEvidence(e1, '', observed);
    Snapshot.__putCaptureEvidence(e2, '', Capture.capturePages(input.doc.data, input.doc.periods, ROOT));
    assert.deepEqual(e1, e2, id + ': repeat captures encode identically (deterministic)');
    // The supplementary anchor calls are neutral (6555018088 §2): a run
    // without them renders, observes and encodes identically, the anchor
    // lines aside.
    const unanchored = Capture.capturePages(input.doc.data, input.doc.periods, ROOT, { recordHtml: true, anchors: false });
    assert.deepEqual(unanchored.runs.map(r => r.states.map(s => [s.id, s.error, s.calls, s.html])),
      observed.runs.map(r => r.states.map(s => [s.id, s.error, s.calls, s.html])), id + ': anchors leave every render unchanged');
    const e3 = {};
    Snapshot.__putCaptureEvidence(e3, '', unanchored);
    const strip = m => Object.fromEntries(Object.entries(m).filter(([k]) => !/^savings\.capture\.advice/.test(k)));
    assert.deepEqual(strip(e3), strip(e1), id + ': anchors leave every observation and result unchanged');
    assert.equal(e3['savings.capture.advices'], 0);
  }
  // The wrapper itself, against a sentinel: same receiver, the same argument
  // values by identity, the same result object, the same thrown object.
  const arg = {}, result = {}, failure = new Error('sentinel');
  let seen = null;
  const fn = function (a, b) { seen = { self: this, a, b, n: arguments.length }; if (b === 'throw') throw failure; return result; };
  const calls = [];
  const wrapped = Capture.observed(fn, args => { calls.push(args); return calls.length; }, (token, r, e) => calls.push([token, r, e]));
  const self = { wrapped };
  assert.equal(self.wrapped(arg, 'x'), result);
  assert.ok(seen.self === self && seen.a === arg && seen.b === 'x' && seen.n === 2);
  assert.throws(() => self.wrapped(arg, 'throw'), e => e === failure);
  assert.equal(calls[3][2], failure);
});

test('realm fidelity: a scheduled bill amount (a page-parsed object the engine prototype-checks) reaches the capture', () => {
  // Pre-review F4: with the page JSON parsed in the vm and the engine in
  // Node's realm, every amountSchedule term failed forecast.js's prototype
  // check, so this edit moved the browser's publication but not the capture.
  // Invented input only; the schedule is added for this witness.
  const variant = amount => {
    const doc = JSON.parse(JSON.stringify(byId('savings-live-partial').doc));
    const bill = doc.data.plan.bills.find(b => b.id === 'routine');
    assert.ok(bill, 'the invented routine bill exists');
    bill.amountSchedule = [{ from: '2026-10-01', until: '2027-03-01', amount, confidence: 'confirmed' }];
    return { id: 'savings-live-partial', doc };
  };
  const low = pageAndEvidence(variant(55)), high = pageAndEvidence(variant(95));
  assert.notEqual(low.page, high.page, 'the rendered page moves with the schedule amount');
  assert.ok(evidenceMoved(low.evidence, high.evidence).length > 0, 'the capture evidence moves with it');
  for (const run of [low, high]) assert.ok(run.capture.runs.every(r => r.loadErrors.length === 0 && r.states.every(st => !st.error)));
});

test('legitimate no-call and withheld states are valid, not malformed', () => {
  for (const id of ['card-paid-clear', 'opening-gap-funded']) {
    const { evidence: captured, capture } = pageAndEvidence(byId(id));
    // The validator rebuilds the expected states from the input's own
    // itemized pay periods, so it reads them beside the evidence.
    const evidence = { ...Snapshot.buildFiguresSnapshot(byId(id).doc.data, byId(id).doc.periods), ...captured };
    assert.ok(capture.runs.every(r => r.loadErrors.length === 0 && r.states.every(s => !s.error && s.unfinished === 0)), id + ' renders');
    assert.equal(Comment.captureEvidenceProblems(evidence, ['']), 0, id + ': a valid unfunded capture');
  }
});

// Per-entry storage (one file per pin, the residual one line hash per line):
// every mechanical defect in the committed files is still a difference this
// comparator reports, or a load error. Edits a temporary copy only.
test('manifest storage: a removed, stale or stray pin, a changed, dropped or reordered residual line and an unknown file all fail', () => {
  const src = path.join(ROOT, Contract.MANIFEST_DIR);
  const fileOf = 'public/forecast.js';
  const base = 'guard/modules/' + fileOf + '.guard/';
  const pin = MANIFEST.guard.modules[fileOf].pins[0];
  const pinFile = base + 'pins/' + pin.id.slice(fileOf.length + 1) + '.sha256';
  const mutate = (fn) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'savings-manifest-'));
    try {
      fs.cpSync(src, dir, { recursive: true });
      fn(dir, rel => path.join(dir, rel));
      return { diff: diffGuard(Contract.loadManifest(dir).guard, MANIFEST.guard) };
    } catch (error) { return { error: String(error.message) }; } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  const swapLines = (p, i, j) => { const l = fs.readFileSync(p, 'utf8').split('\n'); [l[i], l[j]] = [l[j], l[i]]; fs.writeFileSync(p, l.join('\n')); };
  // The untouched copy loads to exactly the committed guard.
  assert.deepEqual(mutate(() => {}).diff, []);
  const cases = [
    ['deleted pin file', (d, p) => fs.rmSync(p(pinFile)), { diff: new RegExp(pin.id.replace(/[$.]/g, '\\$&') + ': newly reached') }],
    ['stale pin', (d, p) => fs.writeFileSync(p(pinFile), 'f'.repeat(64) + '\n'), { diff: /: changed$/ }],
    ['stray pin', (d, p) => fs.writeFileSync(p(base + 'pins/zzGone#1.sha256'), 'a'.repeat(64) + '\n'), { diff: /zzGone#1: no longer reached/ }],
    ['changed residual line', (d, p) => { const r = p(base + 'residual.sha256'); fs.writeFileSync(r, fs.readFileSync(r, 'utf8').replace(/^[0-9a-f]{64}/, 'e'.repeat(64))); }, { diff: /public\/forecast\.js: residual/ }],
    ['dropped residual line', (d, p) => { const r = p(base + 'residual.sha256'); fs.writeFileSync(r, fs.readFileSync(r, 'utf8').replace(/^[0-9a-f]{64}\n/, '')); }, { diff: /public\/forecast\.js: residual/ }],
    ['reordered residual lines', (d, p) => swapLines(p(base + 'residual.sha256'), 0, 1), { diff: /public\/forecast\.js: residual/ }],
    ['removed module', (d, p) => fs.rmSync(p(base), { recursive: true }), { diff: /public\/forecast\.js: newly reached/ }],
    ['changed machinery', (d, p) => fs.writeFileSync(p('guard/machinery/server.js.sha256'), '0'.repeat(64) + '\n'), { diff: /machinery: server\.js/ }],
    ['changed machinery line', (d, p) => { const r = p('guard/machinery/server.js.sha256'); fs.writeFileSync(r, fs.readFileSync(r, 'utf8').replace(/^[0-9a-f]{64}/, 'e'.repeat(64))); }, { diff: /machinery: server\.js/ }],
    ['dropped machinery line', (d, p) => { const r = p('guard/machinery/server.js.sha256'); fs.writeFileSync(r, fs.readFileSync(r, 'utf8').replace(/^[0-9a-f]{64}\n/, '')); }, { diff: /machinery: server\.js/ }],
    ['reordered machinery lines', (d, p) => swapLines(p('guard/machinery/server.js.sha256'), 0, 1), { diff: /machinery: server\.js/ }],
    ['duplicated machinery line', (d, p) => { const r = p('guard/machinery/server.js.sha256'); const t = fs.readFileSync(r, 'utf8'); fs.writeFileSync(r, t.slice(0, 65) + t); }, { diff: /machinery: server\.js/ }],
    ['malformed machinery line', (d, p) => { const r = p('guard/machinery/server.js.sha256'); fs.writeFileSync(r, 'x\n' + fs.readFileSync(r, 'utf8')); }, { error: /not a sha256/ }],
    ['reordered selector region', (d, p) => swapLines(p('guard/selector-region.sha256'), 0, 1), { diff: /selector region/ }],
    ['changed page', (d, p) => { const f = p('guard/pages/budget.json'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/"html": "[0-9a-f]/, '"html": "z')); }, { diff: /budget: page HTML/ }],
    ['unknown file', (d, p) => fs.writeFileSync(p('guard/notes.txt'), 'x\n'), { error: /unrecognised file guard\/notes\.txt/ }],
    ['malformed pin', (d, p) => fs.writeFileSync(p(pinFile), 'not a hash\n'), { error: /not a sha256/ }],
    ['module.json missing', (d, p) => fs.rmSync(p(base + 'module.json')), { error: /module\.json missing/ }],
    ['residual missing', (d, p) => fs.rmSync(p(base + 'residual.sha256')), { error: /residual is required/ }],
    ['guard in manifest.json', (d, p) => { const f = p('manifest.json'); fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), guard: {} })); }, { error: /must not hold the guard/ }],
  ];
  for (const [name, fn, expect] of cases) {
    const r = mutate(fn);
    if (expect.error) assert.match(r.error || '', expect.error, name + ': ' + JSON.stringify(r));
    else assert.ok(r.diff && r.diff.some(d => expect.diff.test(d)), name + ': ' + JSON.stringify(r));
  }
  // The storage round-trips: serialising the loaded manifest reproduces the committed files byte for byte.
  const files = Contract.manifestFiles(MANIFEST);
  const committed = [];
  const walk = rel => { for (const e of fs.readdirSync(path.join(src, rel), { withFileTypes: true })) { const r = rel ? rel + '/' + e.name : e.name; e.isDirectory() ? walk(r) : committed.push(r); } };
  walk('');
  assert.deepEqual(committed.sort(), [...files.keys()].sort());
  for (const [rel, text] of files) assert.equal(fs.readFileSync(path.join(src, rel), 'utf8'), text, rel);
});

test('the residual line list is lossless: equal lists exactly when the normalised residual texts are equal', () => {
  const texts = ['a;\nb;', 'b;\na;', 'a;\nb;\n', 'a; b;', 'a;\n\nb;', '`x\ny`;', '`x y`;', ''];
  for (const t of texts) for (const u of texts) {
    assert.equal(JSON.stringify(Contract.residualLines(t)) === JSON.stringify(Contract.residualLines(u)), t === u, JSON.stringify([t, u]));
  }
});
