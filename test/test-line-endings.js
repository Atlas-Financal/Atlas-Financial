'use strict';
/* B88 — source-inspection tests must not depend on checkout line endings.
 * `node test/test-line-endings.js`
 *
 * The architecture assertions still bite: a missing function, a missing
 * closing brace, or an LF-only boundary against CRLF still fails. What must
 * not fail is the same logical source represented as LF versus CRLF.
 */
const { readForecastEngineSource, readForecastLedgerReadingSource, readForecastLedgerReadingFunction,
  readForecastTrajectorySource, readForecastTrajectoryFunction, extractFactoryFunction,
  readForecastPageProbe, exposeForecastPageProbe } = require('./lib/engine-source');
const { sourceText } = require('./test-source-text');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`);
};

const MISSION_BOUNDARY = /\n  function mission\(advice, debtProj, opts\) \{[\s\S]*?\n  \}\n/;
const FENCE = /^```evidence-ids[ \t]*\n([\s\S]*?)^```/gm;

function missionIds(src) {
  const m = MISSION_BOUNDARY.exec(src);
  if (!m) return null;
  return [...new Set([...m[0].matchAll(/\bid: '([A-Za-z]+)'/g)].map(x => x[1]))].sort();
}

const FIXTURE = [
  'const before = 1;',
  '  function mission(advice, debtProj, opts) {',
  "    return { parts: [{ id: 'coverGap' }, { id: 'holdSpending' }] };",
  '  }',
  'const after = 2;',
  '',
].join('\n');
const FIXTURE_CRLF = FIXTURE.replace(/\n/g, '\r\n');
const MALFORMED = FIXTURE.replace('\n  }\n', '\n');
const EXPECTED = ['coverGap', 'holdSpending'];

console.log('=== helper ===');
ok(sourceText('a\r\nb\nc\rd') === 'a\nb\nc\nd',
  'CRLF, LF, and lone CR all become LF');
ok(sourceText(FIXTURE) === FIXTURE && sourceText(sourceText(FIXTURE_CRLF)) === FIXTURE,
  'LF is unchanged and CRLF normalizes to the same logical text');

console.log('\n=== representative function boundary, both encodings ===');
const lfIds = missionIds(sourceText(FIXTURE));
const crlfIds = missionIds(sourceText(FIXTURE_CRLF));
ok(Array.isArray(lfIds) && lfIds.join(',') === EXPECTED.join(','),
  'LF source yields the mission block', lfIds ? lfIds.join(',') : 'null');
ok(Array.isArray(crlfIds) && crlfIds.join(',') === EXPECTED.join(','),
  'the same source as CRLF yields the same block', crlfIds ? crlfIds.join(',') : 'null');
ok(JSON.stringify(lfIds) === JSON.stringify(crlfIds),
  'both encodings extract the same ids');

console.log('\n=== old LF-only boundary still fails on CRLF ===');
ok(MISSION_BOUNDARY.exec(FIXTURE) && !MISSION_BOUNDARY.exec(FIXTURE_CRLF),
  'the pre-B88 `\\n}\\n` extractor matches LF and misses CRLF');

console.log('\n=== malformed source still fails ===');
ok(missionIds(sourceText(MALFORMED)) == null,
  'a function with no closing brace is still unreadable after normalization');
ok(missionIds(sourceText('const x = 1;\n')) == null,
  'unrelated source is not a match');

console.log('\n=== trailing-newline split and evidence fence ===');
const DISC = "        .filter(s => s.type === 'discretionary')\n";
const discLf = 'prefix\n' + DISC + 'suffix\n';
const discCrlf = discLf.replace(/\n/g, '\r\n');
ok(sourceText(discLf).split(DISC).length - 1 === 1,
  'LF source still splits on a trailing LF needle');
ok(sourceText(discCrlf).split(DISC).length - 1 === 1,
  'CRLF source splits on the same needle after normalization');
ok(discCrlf.split(DISC).length - 1 === 0,
  'without normalization the trailing-LF needle misses CRLF');

const fenceLf = '```evidence-ids\nEMP-001\nEMP-002\n```\n';
const fenceCrlf = fenceLf.replace(/\n/g, '\r\n');
const idsFrom = (src) => {
  const re = new RegExp(FENCE.source, 'gm');
  const m = re.exec(src);
  return m ? m[1].trim().split('\n').filter(Boolean) : null;
};
ok(JSON.stringify(idsFrom(sourceText(fenceLf))) === JSON.stringify(['EMP-001', 'EMP-002']),
  'LF evidence-ids fence parses');
ok(JSON.stringify(idsFrom(sourceText(fenceCrlf))) === JSON.stringify(['EMP-001', 'EMP-002']),
  'CRLF evidence-ids fence parses to the same ids');
ok(idsFrom(fenceCrlf) == null,
  'the pre-B88 `\\n` fence opener misses CRLF');

console.log('\n=== live forecast.js, both encodings ===');
const live = readForecastEngineSource();
const liveLf = sourceText(live);
const liveCrlf = liveLf.replace(/\n/g, '\r\n');
const liveIds = missionIds(liveLf);
const liveCrlfIds = missionIds(sourceText(liveCrlf));
ok(Array.isArray(liveIds) && liveIds.length === 9 && liveIds.includes('nearBoundary')
  && liveIds.includes('infeasible'),
  'normalized live forecast.js still yields nine mission ids',
  liveIds ? liveIds.join(',') : 'null');
ok(JSON.stringify(liveIds) === JSON.stringify(liveCrlfIds),
  'live LF and live CRLF extract the same mission ids');
ok(!MISSION_BOUNDARY.exec(liveCrlf),
  'un-normalized live CRLF still misses the old LF-only boundary');

console.log('\n=== real reading authority, forced LF and forced CRLF files (#1927) ===');
// These cases drive the shipped readers (readEngineSource and everything that
// flows through it) with the file bytes forced to each line ending, so the
// result does not depend on how this checkout was written. Removing the
// normalization in readEngineSource makes every CRLF case below throw or
// differ, on LF and CRLF checkouts alike.
const fs = require('node:fs');
const path = require('node:path');
const { FORECAST_LEDGER_READING_SCRIPT, FORECAST_TRAJECTORY_SCRIPT } = require('./lib/engine-scripts');
const realRead = fs.readFileSync;
const PUBLIC = path.join(__dirname, '..', 'public');
const SCRIPTS = path.join(__dirname, '..', 'scripts');
const isProductSource = file => {
  const full = path.resolve(String(file));
  return full.startsWith(PUBLIC + path.sep) || full.startsWith(SCRIPTS + path.sep);
};
function withLineEndings(eol, fn) {
  fs.readFileSync = function patched(file, ...rest) {
    const text = realRead.call(this, file, ...rest);
    return typeof text === 'string' && isProductSource(file) ? text.replace(/\r\n?|\n/g, eol) : text;
  };
  try { return fn(); } finally { fs.readFileSync = realRead; }
}
const diskText = name => sourceText(realRead(path.join(PUBLIC, name), 'utf8'));
const ENCODINGS = [['LF', '\n'], ['CRLF', '\r\n']];
const FUNCTIONS = [
  ['pendingPostedDuplicateIdSet', FORECAST_LEDGER_READING_SCRIPT, readForecastLedgerReadingFunction, 'forecast-ledger-reading.js'],
  ['classifyCurrentPeriodTransactionCore', FORECAST_LEDGER_READING_SCRIPT, readForecastLedgerReadingFunction, 'forecast-ledger-reading.js'],
  ['baselineTrajectory', FORECAST_TRAJECTORY_SCRIPT, readForecastTrajectoryFunction, 'forecast-trajectory.js'],
];
for (const [label, eol] of ENCODINGS) {
  for (const [name, script, readFunction, owner] of FUNCTIONS) {
    // The expectation comes from the checked-out text normalized independently here.
    const expected = extractFactoryFunction(diskText(script), name, owner);
    const body = withLineEndings(eol, () => readFunction(name));
    ok(expected.length > 1000 && body === expected,
      `${label} files: the real reader extracts the full ${name} body`, `${body.length}/${expected.length}`);
  }
  const wholeModule = withLineEndings(eol, () => readForecastLedgerReadingSource());
  ok(wholeModule === diskText(FORECAST_LEDGER_READING_SCRIPT) && !wholeModule.includes('\r'),
    `${label} files: the real reader returns LF-only module text`);
}

console.log('\n=== factory-exposure anchors through the real reader, both encodings ===');
{
  const lfExposed = withLineEndings('\n', () => exposeForecastPageProbe(readForecastPageProbe(), 'probe'));
  const crlfExposed = withLineEndings('\r\n', () => exposeForecastPageProbe(readForecastPageProbe(), 'probe'));
  ok(JSON.stringify(lfExposed) === JSON.stringify(crlfExposed) && lfExposed.forecast.includes('probe, billPaidState'),
    'CRLF files expose the same factory text as LF files through the real reader');
}

console.log('\n=== pre-fix extraction lost the body on CRLF (#1927 mutation) ===');
// The old extractor accepted the declaration start on CRLF but searched a
// closing brace followed by LF alone: end === -1, and slice(start + 1, 3) is
// empty. Reproduce that logic on CRLF module text and require the loss, while
// the shipped extractor returns the full body from the same text.
{
  const moduleText = readForecastLedgerReadingSource().replace(/\n/g, '\r\n');
  const name = 'pendingPostedDuplicateIdSet';
  const start = moduleText.indexOf('\n  function ' + name + '(');
  const end = moduleText.indexOf('\n  }\n', start);
  const oldBody = moduleText.slice(start + 1, end + 4);
  ok(start >= 0 && end === -1 && oldBody === '',
    'the pre-fix LF-only anchors find the declaration but lose the body on CRLF');
  const fixedBody = extractFactoryFunction(sourceText(moduleText), name, 'forecast-ledger-reading.js');
  ok(fixedBody === readForecastLedgerReadingFunction(name) && fixedBody.length > 0,
    'the shipped extractor returns the full body from the same CRLF text', String(fixedBody.length));
}

console.log('\n=== incomplete and ambiguous ranges are rejected ===');
{
  const moduleText = readForecastLedgerReadingSource();
  const name = 'pendingPostedDuplicateIdSet';
  const full = extractFactoryFunction(moduleText, name, 'forecast-ledger-reading.js');
  const truncated = 'const before = 1;\n  function ' + name + '(packet) {\n    return packet;\nconst after = 2;\n';
  let incomplete = null;
  try { extractFactoryFunction(truncated, name, 'probe'); } catch (e) { incomplete = e; }
  ok(incomplete && /incomplete function/.test(incomplete.message),
    'a function with no closing brace throws instead of returning a slice');
  let ambiguous = null;
  try { extractFactoryFunction(moduleText + '\n' + full, name, 'probe'); } catch (e) { ambiguous = e; }
  ok(ambiguous && /ambiguous function/.test(ambiguous.message),
    'a duplicated declaration throws instead of returning the first match');
  let missing = null;
  try { extractFactoryFunction(moduleText, 'noSuchFunctionHere', 'probe'); } catch (e) { missing = e; }
  ok(missing && /has no function/.test(missing.message),
    'an unknown name still throws');
}

console.log('\n=== seeded content mutation on the real body, both encodings ===');
// The control inspects real body content (the pairing key map the ledger
// duplicate guard relies on), not the declaration string used to extract it.
// One seeded removal of that content must fail the control on both encodings.
{
  const name = 'pendingPostedDuplicateIdSet';
  const control = body => body.startsWith('  function ' + name + '(') && body.length > 1000 && /pendingByKey/.test(body);
  for (const [label, eol] of ENCODINGS) {
    const body = withLineEndings(eol, () => readForecastLedgerReadingFunction(name));
    const mutant = body.split('pendingByKey').join('removedByKey');
    ok(control(body), `${label} files: the content control passes on the real body`);
    ok(mutant !== body && !control(mutant), `${label} files: the seeded content removal fails the control`);
  }
}

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' CHECK(S) FAILED'}`);
process.exit(failures === 0 ? 0 : 1);
