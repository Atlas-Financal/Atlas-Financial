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

console.log('\n=== ledger and trajectory extractors, both encodings (#1927) ===');
// The shared extractor normalizes once at the reading authority, so the
// declaration and closing-brace anchors see LF on either checkout. Feed the
// same live module text as LF and as CRLF and prove identical bodies.
const LEDGER_CASES = [
  ['pendingPostedDuplicateIdSet', readForecastLedgerReadingSource, readForecastLedgerReadingFunction],
  ['classifyCurrentPeriodTransactionCore', readForecastLedgerReadingSource, readForecastLedgerReadingFunction],
  ['baselineTrajectory', readForecastTrajectorySource, readForecastTrajectoryFunction],
];
for (const [name, readModule, readFunction] of LEDGER_CASES) {
  const lfBody = readFunction(name);
  const crlfModule = sourceText(readModule()).replace(/\n/g, '\r\n');
  const crlfBody = extractFactoryFunction(sourceText(crlfModule), name,
    name.startsWith('baseline') ? 'forecast-trajectory.js' : 'forecast-ledger-reading.js');
  ok(typeof lfBody === 'string' && lfBody.length > 0 && lfBody.startsWith('  function ' + name + '('),
    `LF checkout extracts a non-empty ${name} body`, String(lfBody.length));
  ok(crlfBody === lfBody,
    `the same module as CRLF extracts the identical ${name} body`, String(crlfBody.length));
}
ok(/pendingByKey/.test(readForecastLedgerReadingFunction('pendingPostedDuplicateIdSet')),
  'ledger duplicate-guard body carries its pairing logic for the merchant-name control');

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

console.log('\n=== factory-exposure anchors, both encodings ===');
// The stack probes expose a private publication through multiline factory
// anchors. On CRLF those anchors threw before the probe executed; normalized
// once at the reading authority they match, identically on both encodings.
{
  const live = readForecastPageProbe();
  const crlfSources = {
    forecast: live.forecast.replace(/\n/g, '\r\n'),
    publication: live.publication.replace(/\n/g, '\r\n'),
  };
  let threw = null;
  try { exposeForecastPageProbe(crlfSources, 'probe'); } catch (e) { threw = e; }
  ok(threw && /anchor not found/.test(threw.message),
    'the pre-fix multiline anchors throw on raw CRLF sources');
  const lfExposed = exposeForecastPageProbe(live, 'probe');
  const crlfExposed = exposeForecastPageProbe(
    { forecast: sourceText(crlfSources.forecast), publication: sourceText(crlfSources.publication) }, 'probe');
  ok(JSON.stringify(crlfExposed) === JSON.stringify(lfExposed),
    'normalized CRLF sources expose the same factory text as LF');
}

console.log('\n=== same controls and seeded mutation on both line endings ===');
// The extracted bodies must carry the same assertion power either way: the
// passing control holds on both, and one seeded removal inside the body fails
// on both.
{
  const marker = 'pendingPostedDuplicateIdSet';
  const lfBody = readForecastLedgerReadingFunction(marker);
  const crlfBody = extractFactoryFunction(sourceText(readForecastLedgerReadingSource().replace(/\n/g, '\r\n')),
    marker, 'forecast-ledger-reading.js');
  const control = body => body.includes('  function ' + marker + '(') && body.length > 1000;
  ok(control(lfBody) && control(crlfBody),
    'the body control passes on LF and on CRLF');
  const mutantLf = lfBody.replace('  function ' + marker + '(', '  function removed(');
  const mutantCrlf = crlfBody.replace('  function ' + marker + '(', '  function removed(');
  ok(!control(mutantLf) && !control(mutantCrlf),
    'the seeded mutation inside the body fails on LF and on CRLF');
}

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' CHECK(S) FAILED'}`);
process.exit(failures === 0 ? 0 : 1);
