'use strict';
/* Mechanical coverage guard for the named financial-authority surfaces.
 *
 * This deliberately does NOT claim to discover every place financial authority
 * could ever appear. B75 established that such a claim would itself be a false
 * green. Instead, this guard covers the mechanically enumerable surfaces the
 * repository has already named:
 *
 *   1. Forecast exports — every export must be either an explicitly classified
 *      non-authority helper or named in ARCHITECTURE.md's incumbent table.
 *   2. data.json plan policy keys — actions, nextDollar, decisionPosture, payrollPlanningAssumptions and budget.
 *   3. the calculators that used to live in public/app.js, the shared page core:
 *      each must be defined in the engine and absent from the page.
 *   4. the named artifact-writing scripts already named as financial
 *      authorities: periods.js, calendar-ics.js, snapshot-balances.js.
 *   5. the named read-only assistant projection: assistant-packet.js.
 *
 * Page scripts that decide rather than render remain the B73 review class because
 * there is no closed mechanical signature for them. This guard does not pretend
 * otherwise.
 */

const fs = require('fs');
const path = require('path');
const data = require('../data.json');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`);
};
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const architecture = read('ARCHITECTURE.md');
const tableStart = architecture.indexOf('| Concept | Incumbent authority |');
const tableEnd = architecture.indexOf('**The table is not a closed list', tableStart);
const incumbentTable = tableStart >= 0 && tableEnd > tableStart
  ? architecture.slice(tableStart, tableEnd)
  : '';

ok(!!incumbentTable,
  'ARCHITECTURE.md contains the incumbent financial-authority table');

const FORECAST_NON_AUTHORITY = new Set([
  'HOUSEHOLD_TIMEZONE',
  'financialDate',
  'addDays',
  'diffDays',
  'businessDaysAfter',
  'bankHoliday', // A date only: whether the banks are closed that day. No amount, no paid state.
  'occurrences',
  'commitmentSettledOn',
  'commitmentSettledBy',
  'commitmentNeed',
  'cardStatementDateForDue', // A date only: the statement day that closes before a card's due date. No amount, no paid state.
  'viewRange',
  'billIsHouseholdObligation',
  'billAffectsJointCash',
  'recommendWeekly',
  'budgetSettlementIndependentFacts', // Read-only page disclosure of already-qualified receipt and category facts.
  'publishedSpendType',
  'rollupSpending',
  'withCardNoteReads', // Says how long a card note's text is remembered: one observation. No amount, no card, no paid state.
  'EPSILON',
  'STEP',
  'startingCashAmount',
  'postedHouseholdChequingCash',
  'resolveFundingSources',
  'resolveActions',
]);

// Forecast's public object is assembled from the module registry (A3 step 6a):
// the names public/forecast.js registers as public, plus the names each module
// declares in its own `factory.publicExports` line.
// Every module is found by its file name, not from a list kept here (#1921): a module added by a later split step
// (6c and after) is read the day it lands. The registry itself registers nothing.
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const defaultModuleFiles = () => fs.readdirSync(PUBLIC_DIR)
  .filter(file => /^forecast-[a-z0-9-]+\.js$/.test(file) && file !== 'forecast-registry.js').sort();
const defaultReadModule = file => fs.readFileSync(path.join(PUBLIC_DIR, file), 'utf8');
function forecastExportsFrom(source, moduleFiles = defaultModuleFiles, readModule = defaultReadModule) {
  // The public block is the registry.provide({...}, { public: true }) call; the
  // internal block before it is shared with the modules only.
  const closing = source.indexOf('}, { public: true });');
  const opening = closing < 0 ? -1 : source.lastIndexOf('registry.provide({', closing);
  if (opening < 0) return null;
  const block = [null, source.slice(opening + 'registry.provide({'.length, closing)];
  const names = [];
  // Every getter in the block, also a second one on the same line: a name the reader misses escapes the guard.
  const getter = /(?:^|[,{}])\s*get ([A-Za-z_$][A-Za-z0-9_$]*)\(\)/gm;
  for (let m; (m = getter.exec(block[1])); ) names.push(m[1]);
  // A name put on the published object by direct assignment (`Forecast.name = …`, after the registry's object is
  // built) bypasses both the registry block and a module's declaration; it is a public export all the same (#1921).
  for (const m of source.matchAll(/^\s*Forecast\.([A-Za-z_$][A-Za-z0-9_$]*)\s*=(?!=)/gm)) names.push(m[1]);
  for (const file of moduleFiles()) {
    // A module that publishes nothing carries no declaration. A declaration that is present but not a plain list of
    // names is unreadable, and unreadable fails the guard rather than passing as "nothing public".
    const text = readModule(file);
    if (!/factory\.publicExports\b/.test(text)) continue;
    const decl = /factory\.publicExports = \[([^\]]*)\]/.exec(text);
    if (!decl) return null;
    for (const m of decl[1].matchAll(/'([A-Za-z_$][A-Za-z0-9_$]*)'/g)) names.push(m[1]);
  }
  return names;
}

function forecastCoverageProblems(source, table, moduleFiles, readModule) {
  const exports = forecastExportsFrom(source, moduleFiles, readModule);
  if (!exports) return ['<unreadable-export-object>'];
  return exports.filter(name =>
    !FORECAST_NON_AUTHORITY.has(name)
    && !new RegExp(`Forecast\\.${name}\\b`).test(table));
}

console.log('\n=== Forecast export coverage ===');
const { readForecastSource } = require('./lib/engine-source');
const forecastSource = readForecastSource();
const forecastExports = forecastExportsFrom(forecastSource);
ok(!!forecastExports, 'Forecast export object is mechanically readable');

for (const name of forecastExports || []) {
  if (FORECAST_NON_AUTHORITY.has(name)) {
    ok(true, `Forecast.${name} is explicitly classified as a non-authority helper`);
    continue;
  }
  ok(new RegExp(`Forecast\\.${name}\\b`).test(incumbentTable),
    `Forecast.${name} is named in the incumbent authority table`);
}

ok((forecastExports || []).length > 0,
  'Forecast export enumeration found at least one export',
  (forecastExports || []).join(', '));

// The enumeration is also held to what Forecast really publishes (#1921): a module or an export the static reader
// cannot see shows up as a name Forecast publishes that the guard did not read, so it can no longer escape unclassified.
const runtimePublicNames = Object.keys(require('../public/forecast.js')).sort();
const enumeratedNames = [...new Set(forecastExports || [])].sort();
const unread = runtimePublicNames.filter(name => !enumeratedNames.includes(name));
const phantom = enumeratedNames.filter(name => !runtimePublicNames.includes(name));
ok(unread.length === 0 && phantom.length === 0,
  'the enumerated exports are exactly the names Forecast publishes at runtime',
  unread.length || phantom.length ? `not read: ${unread.join(', ')}; not published: ${phantom.join(', ')}` : `${runtimePublicNames.length} names`);
ok(defaultModuleFiles().includes('forecast-ledger-reading.js') && enumeratedNames.includes('pendingHoldReleases'),
  'the ledger-reading module is read, and its declared export is in the inventory');

console.log('\n=== guard bite proof ===');
// EVERY mention, not just the first. The guard's predicate is "is this export
// named in the table at all", so removing one of two mentions does not model
// the violation — and `Forecast.recommend` is now named twice, once for the
// weekly cap and once for the funding result the per-source verdicts come from.
// Replacing only the first left a surviving mention and the guard, correctly,
// did not fire.
const withoutRecommend = incumbentTable.replace(/Forecast\.recommend\b/g, 'Forecast.REMOVED_recommend');
const missingRowProblems = forecastCoverageProblems(forecastSource, withoutRecommend);
ok(missingRowProblems.includes('recommend'),
  'removing an incumbent Forecast row makes the guard fail',
  missingRowProblems.join(', '));

const withNewExport = forecastSource.replace('}, { public: true });',
  '  get newFinancialAuthority() { return newFinancialAuthority; },\n  }, { public: true });');
const newExportProblems = forecastCoverageProblems(withNewExport, incumbentTable);
ok(newExportProblems.includes('newFinancialAuthority'),
  'adding a new Forecast export without an authority row makes the guard fail',
  newExportProblems.join(', '));

const secondOnLine = forecastSource.replace('get cardStatementDateForDue() { return cardStatementDateForDue; },',
  'get cardStatementDateForDue() { return cardStatementDateForDue; }, get newSecondAuthority() { return newSecondAuthority; },');
const secondOnLineProblems = forecastCoverageProblems(secondOnLine, incumbentTable);
ok(secondOnLineProblems.length === 1 && secondOnLineProblems[0] === 'newSecondAuthority',
  'a new Forecast export behind another one on the same line without an authority row makes the guard fail',
  secondOnLineProblems.join(', '));

// Module bite proofs (#1921). Each mutation is made on an in-memory copy of a module; the repository is not edited.
const withModule = (file, transform) => readFile => name => (name === file ? transform(readFile(name)) : readFile(name));
const addPublicName = (text, name) => text.replace(/factory\.publicExports = \[/, `factory.publicExports = ['${name}', `);
const ledgerBogus = forecastCoverageProblems(forecastSource, incumbentTable, defaultModuleFiles,
  withModule('forecast-ledger-reading.js', text => addPublicName(text, 'bogusLedgerExport'))(defaultReadModule));
ok(ledgerBogus.includes('bogusLedgerExport'),
  'a new public export in the ledger-reading module without an authority row makes the guard fail',
  ledgerBogus.join(', '));
const everyModule = defaultModuleFiles().filter(file => /factory\.publicExports\b/.test(defaultReadModule(file)));
for (const file of everyModule) {
  const bogus = 'bogusExportFor' + file.replace(/\.js$/, '').replace(/(^|-)([a-z0-9])/g, (_, a, b) => b.toUpperCase());
  const found = forecastCoverageProblems(forecastSource, incumbentTable, defaultModuleFiles,
    withModule(file, text => addPublicName(text, bogus))(defaultReadModule));
  ok(found.includes(bogus), `a new public export in ${file} without an authority row makes the guard fail`, found.join(', '));
}
const directAssignment = forecastCoverageProblems(
  forecastSource.replace('  Forecast.billPaidState = billPaidState;', '  Forecast.billPaidState = billPaidState;\n  Forecast.newDirectAuthority = newDirectAuthority;'),
  incumbentTable);
ok(directAssignment.includes('newDirectAuthority'),
  'a new export put on Forecast by direct assignment without an authority row makes the guard fail',
  directAssignment.join(', '));
// billPaidState is published by direct assignment and feeds bill history's paidConfirmed and the bill sheet's amount
// rule, so it is a bill authority export, not a presentation helper (review of #1924): it is read, it is NOT exempt,
// and it is recorded in the incumbent table under the existing bill authority.
const directExports = forecastExportsFrom(forecastSource) || [];
ok(directExports.includes('billPaidState') && !FORECAST_NON_AUTHORITY.has('billPaidState')
  && /Forecast\.billPaidState\b/.test(incumbentTable),
  'the existing direct assignment (billPaidState) is read, is not exempted, and is named in the incumbent authority table');
const withoutBillPaidState = forecastCoverageProblems(forecastSource,
  incumbentTable.replace(/Forecast\.billPaidState\b/g, 'Forecast.REMOVED_billPaidState'));
ok(withoutBillPaidState.includes('billPaidState'),
  'removing the billPaidState row from the incumbent table makes the guard fail',
  withoutBillPaidState.join(', '));
const futureModule = forecastCoverageProblems(forecastSource, incumbentTable,
  () => [...defaultModuleFiles(), 'forecast-zz-future.js'],
  file => (file === 'forecast-zz-future.js'
    ? "factory.publicExports = ['futureModuleExport'];" : defaultReadModule(file)));
ok(futureModule.includes('futureModuleExport'),
  'a module added later is read without being listed here, and its unclassified export fails the guard',
  futureModule.join(', '));
const unreadableDeclaration = forecastCoverageProblems(forecastSource, incumbentTable,
  () => [...defaultModuleFiles(), 'forecast-zz-broken.js'],
  file => (file === 'forecast-zz-broken.js' ? 'factory.publicExports = computedNames();' : defaultReadModule(file)));
ok(unreadableDeclaration.includes('<unreadable-export-object>'),
  'a module whose declaration cannot be read as a plain list fails the guard instead of passing as empty');
const withoutLedger = forecastExportsFrom(forecastSource, () => defaultModuleFiles().filter(file => file !== 'forecast-ledger-reading.js'));
ok((withoutLedger || []).filter(name => !runtimePublicNames.includes(name)).length === 0
  && runtimePublicNames.filter(name => !(withoutLedger || []).includes(name)).includes('pendingHoldReleases'),
  'an enumeration that skips a module no longer equals the runtime surface (the same gap as #1921, caught by the equality check)');

// The page-core check has to bite on a REINSTATED calculator, not only on the
// absence of one — an assertion that nothing is there passes trivially while it
// is looking in the wrong place.
const pageCalculatorReturns = src => {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  return /function\s+payoff\s*\(/.test(code) || /(const|let|var)\s+monthlyRate\s*=/.test(code);
};
ok(pageCalculatorReturns(read('public/app.js')
  + '\nconst monthlyRate = annualPct => (annualPct / 100) * 30 / 365;\n'),
'putting a payoff rate back into the page core makes the guard fail');
ok(!pageCalculatorReturns(read('public/app.js')),
  'and the real page core does not trip it');

console.log('\n=== data.json plan policy coverage ===');
for (const key of ['actions', 'nextDollar', 'decisionPosture', 'payrollPlanningAssumptions', 'budget']) {
  ok(Object.prototype.hasOwnProperty.call(data.plan || {}, key),
    `data.json plan.${key} exists`);
  ok(new RegExp(`plan\\.${key}\\b`).test(incumbentTable),
    `plan.${key} is named in the incumbent authority table`);
}

console.log('\n=== public/app.js calculator coverage ===');
// The payoff and renewal calculators that once lived in the shared page core
// have been retired from the engine altogether, so no live calculator of theirs
// remains anywhere.
//
// This checks they did not come BACK. `public/app.js` is loaded by all four
// pages, so a calculation reinstated here reaches the household from every one
// of them at once and no suite can reach it from any of them. The names are
// checked as definitions, not mentions, so a comment explaining why they left
// does not read as their return.
const appSource = read('public/app.js');
const appCode = appSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
for (const fn of ['payoff', 'monthlyRate', 'amortisedPayment']) {
  ok(!new RegExp(`function\\s+${fn}\\s*\\(`).test(appCode)
    && !new RegExp(`(const|let|var)\\s+${fn}\\s*=`).test(appCode),
  `${fn}() is not a page-core calculator`);
}

console.log('\n=== artifact-writer coverage ===');
for (const script of ['scripts/periods.js', 'scripts/calendar-ics.js', 'scripts/snapshot-balances.js']) {
  ok(fs.existsSync(path.join(__dirname, '..', script)), `${script} exists`);
  const short = path.basename(script);
  ok(incumbentTable.includes(script) || incumbentTable.includes(short),
    `${script} is named in the incumbent authority table`);
}

console.log('\n=== read-only assistant projection coverage ===');
{
  const script = 'scripts/assistant-packet.js';
  ok(fs.existsSync(path.join(__dirname, '..', script)), `${script} exists`);
  ok(incumbentTable.includes(script) || incumbentTable.includes('assistant-packet.js'),
    `${script} is named in the incumbent authority table`);
  const src = read(script);
  ok(!/writeFileSync|writeFile\(/.test(src),
    'assistant-packet.js does not write files');
}

console.log('\n=== hard-gate protection ===');
const mergeCard = read('.github/workflows/merge-card-check.yml');
ok(/authority-coverage/.test(mergeCard),
  'changing this guard is mechanically high-risk and cannot claim NOT REQUIRED');

console.log('\n=== declared coverage boundary ===');
ok(/Page scripts that decide rather than render remain the B73 review class/.test(
  fs.readFileSync(__filename, 'utf8')),
  'the guard states its non-mechanical B73 boundary rather than claiming completeness');

console.log('\n' + '═'.repeat(60));
if (failures) {
  console.log(`FAILED — ${failures} authority coverage check(s)`);
  process.exit(1);
}
console.log('ALL NAMED AUTHORITY SURFACES ARE MECHANICALLY COVERED');
