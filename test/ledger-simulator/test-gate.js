'use strict';

// Proves the known-failure gate's exit status with a small invented stand-in
// invariant, so these tests do not depend on Atlas's current defects staying
// put. These tests run the real gate CLI against invented reports and tiny
// stand-in simulator modules, and check its exit code and message.
//
//   node test/ledger-simulator/test-gate.js

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { casePart, digest, judge, validateLedger, validateCaseList, loadLedger, loadCaseList, keyOf } = require('./gate');
const { discoverGateCases } = require('./gate-cases');
const { effect } = require('./signature');

const GATE = path.join(__dirname, 'gate.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-gate-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

// Stand-in invariant: a published total must equal the sum of its rows.
// Invented worlds, integer cents.
function totalMatchesRows(world) {
  const expected = world.rows.reduce((n, r) => n + r.cents, 0);
  return expected === world.published
    ? []
    : [
        {
          check: 'stand-in-total',
          cause: 'stand-in/' + world.cause,
          figure: 'Invented total',
          habit: world.habit,
          expected,
          actual: world.published,
        },
      ];
}
const brokenA = { cause: 'double-count', habit: 'invented-repeat', rows: [{ cents: 1000 }, { cents: 1500 }], published: 3500 };
const fixedA = { ...brokenA, published: 2500 };
const brokenB = { cause: 'dropped-row', habit: 'invented-late', rows: [{ cents: 700 }, { cents: 300 }], published: 700 };

const RUN = { mode: 'advisory', seeds: [11], days: 3 };
const DAY_MS = 24 * 60 * 60 * 1000;
const todayMs = Date.parse(new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z');
const day = offset => new Date(todayMs + offset * DAY_MS).toISOString().slice(0, 10);
function report(worlds, { seed = 11, day = '2026-10-02', panel = 'stand-in', sample = RUN } = {}) {
  const failures = worlds.flatMap(totalMatchesRows);
  const contents = {
    schema: 2,
    mode: sample.mode,
    seeds: sample.seeds,
    days: sample.days,
    rates: {},
    stats: {},
    consensus: [],
    additional: failures.map((f) => ({ cause: f.cause, witnesses: [{ ...f, seed, day, panel, rows: [] }] })),
  };
  return { ...contents, reportId: digest(contents) };
}
function entry(world, extra = {}) {
  const [f] = totalMatchesRows(world);
  return {
    id: 'stand-in-' + world.cause,
    invariant: f.check,
    cause: f.cause,
    figure: f.figure,
    habit: f.habit,
    effect: effect(f),
    rootCause: 'Invented stand-in defect for the gate tests.',
    witness: { seed: 11, day: '2026-10-02', panel: 'stand-in', fault: null },
    clearedBy: { status: 'unplaced', ref: 'Invented stand-in; nothing to clear' },
    approval: { owner: 'invented-role', reason: 'invented temporary exception', approvedOn: day(0), expiresOn: day(7) },
    ...extra,
  };
}
function ledger(entries, over = {}) {
  return { schema: 1, note: 'Invented ledger for the gate tests.', run: RUN, entries, ...over };
}
let n = 0;
function gate(ledgerValue, reportValue, { rawLedger } = {}) {
  n++;
  const lf = path.join(dir, 'ledger-' + n + '.json'),
    rf = path.join(dir, 'report-' + n + '.json');
  if (rawLedger !== undefined) fs.writeFileSync(lf, rawLedger);
  else if (ledgerValue !== undefined) fs.writeFileSync(lf, JSON.stringify(ledgerValue));
  fs.writeFileSync(rf, typeof reportValue === 'string' ? reportValue : JSON.stringify(reportValue));
  const out = spawnSync(process.execPath, [GATE, '--ledger', lf, '--report', rf], { encoding: 'utf8' });
  return { code: out.status, text: out.stdout + out.stderr };
}
let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('ok ' + passed + ' - ' + name);
}

// The stand-in invariant itself detects its violation and passes when fixed.
test('stand-in invariant detects a wrong total and passes a right one', () => {
  assert.equal(totalMatchesRows(brokenA).length, 1);
  assert.equal(totalMatchesRows(fixedA).length, 0);
});

test('a temporary exception is valid before expiry, and fails on and after the UTC expiry date', () => {
  const e = entry(brokenA, { approval: { owner: 'invented-role', reason: 'invented temporary exception', approvedOn: '2030-12-01', expiresOn: '2030-12-15' } });
  const l = ledger([e]);
  assert.equal(validateLedger(l, { now: new Date('2030-12-14T23:59:59Z') }), l);
  assert.throws(() => validateLedger(l, { now: new Date('2030-12-15T00:00:00Z') }), /expired/);
  assert.throws(() => validateLedger(l, { now: new Date('2030-12-16T12:00:00Z') }), /expired/);
});

test('owner and real bounded approval dates are required', () => {
  const valid = { owner: 'invented-role', reason: 'invented temporary exception', approvedOn: '2032-02-28', expiresOn: '2032-03-13' };
  const check = approval => validateLedger(ledger([entry(brokenA, { approval })]), { now: new Date('2032-03-01T12:00:00Z') });
  assert.doesNotThrow(() => check(valid)); // Leap day is included in the 14-day window.
  for (const approval of [
    { ...valid, owner: '' }, { ...valid, owner: '   ' },
    { ...valid, reason: '' }, { ...valid, reason: 'two\nlines' },
    { ...valid, approvedOn: '2032-02-30' }, { ...valid, expiresOn: '2032-03-14' },
    { ...valid, approvedOn: '2032-03-02' }, { ...valid, expiresOn: '2032-02-28' },
  ]) assert.throws(() => check(approval));
});

test('the actual gate exits closed for an exception expiring today', () => {
  const expired = entry(brokenA, { approval: { owner: 'invented-role', reason: 'invented temporary exception', approvedOn: day(-1), expiresOn: day(0) } });
  const r = gate(ledger([expired]), report([brokenA]));
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /exception expired/);
});

test('an unrecorded invariant failure exits non-zero', () => {
  const r = gate(ledger([entry(brokenB)]), report([brokenA, brokenB]));
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /NEW +stand-in-total\|stand-in\/double-count\|Invented total\|invented-repeat\|too-high/);
  assert.match(r.text, /not in the known-failure ledger/);
});

test('a recorded invariant failure is reported as expected and exits zero', () => {
  const r = gate(ledger([entry(brokenA)]), report([brokenA]));
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /PASS/);
  assert.match(r.text, /expected +stand-in-double-count/);
});

test('a recorded failure that no longer reproduces exits non-zero and says to remove the entry', () => {
  const r = gate(ledger([entry(brokenA), entry(brokenB)]), report([fixedA, brokenB]));
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /STALE +stand-in-double-count no longer reproduces/);
  assert.match(r.text, /remove entry "stand-in-double-count"/);
  assert.match(r.text, /expected +stand-in-dropped-row/);
});

test('a recorded failure whose smallest witness moved exits non-zero with the new witness', () => {
  const r = gate(ledger([entry(brokenA)]), report([brokenA], { day: '2026-10-03' }));
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /MOVED +stand-in-double-count/);
  assert.match(r.text, /"day":"2026-10-03"/);
});

test('a failure with the same cause but a different effect is not covered by the entry', () => {
  const lower = { ...brokenA, published: 2000 };
  const r = gate(ledger([entry(brokenA)]), report([lower]));
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /NEW .*too-low/);
  assert.match(r.text, /STALE +stand-in-double-count/);
});

// Fail closed: every corrupted or empty ledger exits 2, before any judgement.
const closed = [
  ['missing ledger file', { ledger: undefined }],
  ['empty ledger file', { rawLedger: '' }],
  ['ledger that is not JSON', { rawLedger: '{"schema":1,' }],
  ['ledger with entries missing', { ledger: { schema: 1, note: 'x', run: RUN } }],
  ['ledger whose entries is null', { ledger: ledger(null) }],
  ['ledger whose entries is not a list', { ledger: ledger({}) }],
  ['ledger with the wrong schema', { ledger: ledger([entry(brokenA)], { schema: 2 }) }],
  ['entry with no clearing item', { ledger: ledger([{ ...entry(brokenA), clearedBy: undefined }]) }],
  ['entry with no approval', { ledger: ledger([{ ...entry(brokenA), approval: undefined }]) }],
  ['entry with a blank accountable role', { ledger: ledger([entry(brokenA, { approval: { owner: '', reason: 'invented temporary exception', approvedOn: day(0), expiresOn: day(7) } })]) }],
  ['entry with a blank clearing ref', { ledger: ledger([entry(brokenA, { clearedBy: { status: 'backlog', ref: ' ' } })]) }],
  ['entry with an unknown clearing status', { ledger: ledger([entry(brokenA, { clearedBy: { status: 'soon', ref: 'x' } })]) }],
  ['entry with an extra field', { ledger: ledger([{ ...entry(brokenA), extra: 1 }]) }],
  ['entry with a bad witness day', { ledger: ledger([entry(brokenA, { witness: { seed: 11, day: '10/02', panel: 'p', fault: null } })]) }],
  ['duplicate entry ids', { ledger: ledger([entry(brokenA), entry(brokenB, { id: 'stand-in-double-count' })]) }],
  ['two entries for one failure', { ledger: ledger([entry(brokenA), entry(brokenA, { id: 'stand-in-again' })]) }],
  ['ledger run that is not the report sample', { ledger: ledger([entry(brokenA)], { run: { ...RUN, seeds: [12] } }) }],
];
for (const [name, c] of closed)
  test('fails closed: ' + name, () => {
    const r = gate(c.ledger, report([brokenA]), { rawLedger: c.rawLedger });
    assert.equal(r.code, 2, r.text);
    assert.match(r.text, /fails closed/);
  });

// An explicit empty list records that no known failure remains (the last exception was retired). It is valid only
// while the sample reproduces nothing: every failure is then NEW, in either report section, so retiring the last
// exception does not weaken what the gate catches.
function consensusReport(worlds) {
  const { reportId, additional, ...rest } = report(worlds);
  const contents = { ...rest, consensus: additional, additional: [] };
  return { ...contents, reportId: digest(contents) };
}

test('an explicit empty ledger passes when the sample reproduces nothing', () => {
  const r = gate(ledger([]), report([fixedA]));
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /PASS/);
  assert.match(r.text, /0 known failure\(s\) reproduced/);
  assert.doesNotMatch(r.text, /NEW|STALE|MOVED/);
});

test('an explicit empty ledger fails on a reproducing additional witness', () => {
  const r = gate(ledger([]), report([brokenA]));
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /NEW +stand-in-total\|stand-in\/double-count\|Invented total\|invented-repeat\|too-high/);
  assert.match(r.text, /not in the known-failure ledger/);
});

test('an explicit empty ledger fails on a reproducing consensus witness', () => {
  const r = gate(ledger([]), consensusReport([brokenA, brokenB]));
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /NEW +stand-in-total\|stand-in\/double-count/);
  assert.match(r.text, /NEW +stand-in-total\|stand-in\/dropped-row/);
});

test('an explicit empty ledger is not an empty file, and a non-list still fails closed beside a clean sample', () => {
  for (const [name, c] of [
    ['empty file', { rawLedger: '' }],
    ['blank file', { rawLedger: '  \n' }],
    ['missing file', { ledger: undefined }],
    ['entries missing', { ledger: { schema: 1, note: 'x', run: RUN } }],
    ['entries null', { ledger: ledger(null) }],
    ['entries an object', { ledger: ledger({}) }],
    ['entries a string', { ledger: ledger('none') }],
    ['wrong schema', { ledger: ledger([], { schema: 2 }) }],
    ['run that is not the report sample', { ledger: ledger([], { run: { ...RUN, seeds: [12] } }) }],
  ]) {
    const r = gate(c.ledger, report([fixedA]), { rawLedger: c.rawLedger });
    assert.equal(r.code, 2, name + ': ' + r.text);
    assert.match(r.text, /fails closed/, name);
  }
});

test('an explicit empty ledger still rejects a tampered report', () => {
  const rep = report([fixedA]);
  rep.mode = 'other';
  const r = gate(ledger([]), rep);
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /report identity mismatch/);
});

test('the pure judgement of an empty ledger passes only a sample with no failure', () => {
  const empty = validateLedger(ledger([]));
  const clean = judge(report([fixedA]), empty);
  assert.deepEqual(
    { verdict: clean.verdict, expected: clean.expected, stale: clean.stale, unrecorded: clean.unrecorded.length, drifted: clean.drifted.length },
    { verdict: 'PASS', expected: [], stale: [], unrecorded: 0, drifted: 0 }
  );
  const dirty = judge(report([brokenA, brokenB]), empty);
  assert.equal(dirty.verdict, 'FAIL');
  assert.equal(dirty.unrecorded.length, 2);
});

test('fails closed on a tampered report', () => {
  const rep = report([brokenA]);
  rep.additional[0].witnesses[0].actual = 2500;
  const r = gate(ledger([entry(brokenA)]), rep);
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /report identity mismatch/);
});

test('fails closed on an unreadable report', () => {
  const r = gate(ledger([entry(brokenA)]), 'not json');
  assert.equal(r.code, 2, r.text);
});

test('the pure judgement matches the command', () => {
  const v = judge(report([fixedA, brokenB]), validateLedger(ledger([entry(brokenA), entry(brokenB)])));
  assert.deepEqual(
    { verdict: v.verdict, expected: v.expected, stale: v.stale, unrecorded: v.unrecorded.length },
    { verdict: 'FAIL', expected: ['stand-in-dropped-row'], stale: ['stand-in-double-count'], unrecorded: 0 }
  );
});

// Exercise the production discovery and gate together in a small isolated
// copy. Make directory order deliberately backwards and record when each
// module loads and when its asynchronous proof completes.
function gateWithCases({ part, registrations = {}, modules = {}, sample = report([brokenA]), useReport = false, entries = [entry(brokenA)], setAside = [], caseList = JSON.stringify({ schema: 1, note: 'Invented case list for the gate tests.', entries: setAside }) } = {}) {
  const fixture = fs.mkdtempSync(path.join(dir, 'discovery-'));
  const registry = path.join(fixture, 'gate-cases');
  fs.mkdirSync(registry);
  for (const name of ['gate.js', 'gate-cases.js', 'signature.js'])
    fs.copyFileSync(path.join(__dirname, name), path.join(fixture, name));
  for (const [name, phase] of Object.entries(registrations))
    fs.writeFileSync(path.join(registry, name + '.json'), JSON.stringify({ phase, export: 'prove' }));
  for (const [name, code] of Object.entries(modules))
    fs.writeFileSync(path.join(fixture, name + '.js'), code);

  const trace = path.join(fixture, 'trace.txt');
  fs.writeFileSync(trace, '');
  fs.writeFileSync(path.join(fixture, 'record.js'), `
    module.exports = (event) => require('node:fs').appendFileSync(${JSON.stringify(trace)}, event + '\\n');
  `);
  fs.writeFileSync(path.join(fixture, 'run.js'), `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const record = require('./record');
    const readdir = fs.readdirSync;
    fs.readdirSync = (...args) => readdir(...args).sort().reverse();
    exports.options = (args) => {
      assert.deepEqual(args, ['--advisory']);
      return { mode: 'advisory' };
    };
    exports.run = (opts) => {
      assert.deepEqual(opts, { mode: 'advisory', tolerateMissingConsensus: true });
      record('sample');
      return require('./sample.json');
    };
  `);
  const sampleFile = path.join(fixture, 'sample.json');
  const output = path.join(fixture, 'output.json');
  const verdict = path.join(fixture, 'verdict.json');
  fs.writeFileSync(path.join(fixture, 'known-failures.json'), JSON.stringify(ledger(entries)));
  if (caseList !== null) fs.writeFileSync(path.join(fixture, 'known-case-failures.json'), caseList);
  fs.writeFileSync(sampleFile, JSON.stringify(sample));
  const args = [path.join(fixture, 'gate.js'), '--output', output, '--verdict', verdict];
  if (part) args.push('--part', part);
  if (useReport) args.push('--report', sampleFile);
  const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
  return {
    code: result.status,
    text: result.stdout + result.stderr,
    events: fs.readFileSync(trace, 'utf8').split('\n').filter(Boolean),
    receipt: part && fs.existsSync(verdict) ? JSON.parse(fs.readFileSync(verdict, 'utf8')) : null,
    wroteReport: fs.existsSync(output),
    wroteVerdict: fs.existsSync(verdict),
  };
}

function caseModule(name) {
  return `
    const record = require('./record');
    record('load ${name}');
    exports.prove = async () => {
      await Promise.resolve();
      record('run ${name}');
    };
  `;
}

test('discovers independent cases in filename order within their gate phases', () => {
  const r = gateWithCases({
    registrations: {
      'z-last': 'after-report-validation',
      'm-early': 'before-sample',
      'a-first': 'after-report-validation',
    },
    modules: { 'z-last': caseModule('z-last'), 'm-early': caseModule('m-early'), 'a-first': caseModule('a-first') },
  });
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(r.events, [
    'load m-early', 'run m-early', 'sample', 'load a-first', 'run a-first', 'load z-last', 'run z-last',
  ]);
  assert.ok(r.wroteReport && r.wroteVerdict);
});

test('holds post-validation cases when the in-process report is invalid', () => {
  const r = gateWithCases({
    registrations: { early: 'before-sample', late: 'after-report-validation' },
    modules: { early: caseModule('early'), late: caseModule('late') },
    sample: { ...report([brokenA]), reportId: 'wrong-digest' },
  });
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /report identity mismatch/);
  assert.deepEqual(r.events, ['load early', 'run early', 'sample']);
  assert.ok(r.wroteReport && !r.wroteVerdict);
});

test('a supplied report can be judged without discovering or running cases', () => {
  const r = gateWithCases({ useReport: true });
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(r.events, []);
  assert.ok(!r.wroteReport && r.wroteVerdict);
});

test('fails closed when there are no simulator case registrations', () => {
  const r = gateWithCases();
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /HARNESS OR COVERAGE FAILURE.*No simulator case registrations found/);
  assert.deepEqual(r.events, []);
  assert.ok(!r.wroteReport && !r.wroteVerdict);
});

test('fails closed when a registered simulator case module is missing', () => {
  const r = gateWithCases({ registrations: { missing: 'after-report-validation' } });
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /HARNESS OR COVERAGE FAILURE.*Missing registered simulator case module: missing\.js/);
  assert.deepEqual(r.events, ['sample']);
  assert.ok(r.wroteReport && !r.wroteVerdict);
});

test('fails closed when a registered simulator case module throws on load', () => {
  const r = gateWithCases({
    registrations: { broken: 'before-sample' },
    modules: { broken: "throw new Error('invented simulator module load error');" },
  });
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /HARNESS OR COVERAGE FAILURE.*invented simulator module load error/);
  assert.deepEqual(r.events, []);
  assert.ok(!r.wroteReport && !r.wroteVerdict);
});

// The whole gate with an explicit empty ledger: the independent cases still run and still decide the exit status.
test('an empty ledger runs the independent cases around a clean sample and passes', () => {
  const r = gateWithCases({
    entries: [],
    sample: report([fixedA]),
    registrations: { early: 'before-sample', late: 'after-report-validation' },
    modules: { early: caseModule('early'), late: caseModule('late') },
  });
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(r.events, ['load early', 'run early', 'sample', 'load late', 'run late']);
  assert.ok(r.wroteReport && r.wroteVerdict);
});

test('an empty ledger fails when an independent case fails beside a clean sample', () => {
  const r = gateWithCases({
    entries: [],
    sample: report([fixedA]),
    registrations: { broken: 'after-report-validation' },
    modules: { broken: "exports.prove = async () => { throw new Error('invented independent case failure'); };" },
  });
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /HARNESS OR COVERAGE FAILURE.*invented independent case failure/);
  assert.ok(!r.wroteVerdict);
});

test('an empty ledger fails the whole gate when the sample reproduces a failure', () => {
  const r = gateWithCases({
    entries: [],
    sample: report([brokenA]),
    registrations: { late: 'after-report-validation' },
    modules: { late: caseModule('late') },
  });
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /NEW +stand-in-total/);
  assert.ok(r.wroteVerdict);
});

test('an empty ledger still fails closed with no simulator case registrations', () => {
  const r = gateWithCases({ entries: [], sample: report([fixedA]) });
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /No simulator case registrations found/);
});

// Cases set aside by name. The stand-in case goes red on its line 4, the entry below records exactly that.
const redCase = ({ before = '', shown = '3500', wanted = '2500' } = {}) => `const assert = require('node:assert/strict');
exports.prove = async () => {
  ${before}
  assert.equal(${shown}, ${wanted}, 'invented total');
};`;
const asideEntry = (extra = {}) => ({
  case: 'red',
  at: 'red.js:4',
  shown: '3500',
  wanted: '2500',
  reason: 'Invented stand-in reason.',
  clearedBy: { status: 'backlog', ref: 'Invented stand-in; nothing to clear' },
  approval: { owner: 'invented-role', reason: 'Invented limit.', approvedOn: day(0), expiresOn: day(14) },
  ...extra,
});
// Runs the listed case first and an ordinary case after it, so a run that goes on is visible in the events.
const aside = (red, over = {}) => gateWithCases({
  registrations: { red: 'before-sample', unlisted: 'after-report-validation' },
  modules: { red, unlisted: caseModule('unlisted') },
  setAside: [asideEntry()],
  ...over,
});
function stopsBeforeVerdict(r, message) {
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, message);
  assert.doesNotMatch(r.text, /SET ASIDE/);
  assert.deepEqual(r.events, []);
  assert.ok(!r.wroteVerdict);
}

test('a listed case that goes red exactly as recorded is set aside, and the gate goes on', () => {
  const r = aside(redCase());
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /^SET ASIDE red: Invented stand-in reason\. Invented limit\.$/m);
  assert.deepEqual(r.events, ['sample', 'load unlisted', 'run unlisted']);
  assert.ok(r.wroteVerdict);
});

test('a listed case stays red when another line fails first', () => {
  stopsBeforeVerdict(aside(redCase({ before: 'assert.equal(3500, 2500);' })), /MOVED red: at is red\.js:3, recorded red\.js:4/);
});

test('a listed case stays red when the same line shows or wants another value', () => {
  stopsBeforeVerdict(aside(redCase({ shown: '3501' })), /MOVED red: shown is 3501, recorded 3500/);
  stopsBeforeVerdict(aside(redCase({ wanted: '2501' })), /MOVED red: wanted is 2501, recorded 2500/);
  stopsBeforeVerdict(aside(redCase({ shown: "'3500'" })), /MOVED red: shown is '3500', recorded 3500/);
});

test('a listed case stays red when it crashes or fails without a comparison', () => {
  stopsBeforeVerdict(aside(redCase({ before: 'null.invented;' })), /HARNESS OR COVERAGE FAILURE TypeError/);
  stopsBeforeVerdict(aside(redCase({ before: "assert.fail('invented stop');" })), /HARNESS OR COVERAGE FAILURE.*invented stop/);
  stopsBeforeVerdict(aside("throw new Error('invented load error');"), /HARNESS OR COVERAGE FAILURE.*invented load error/);
});

test('a listed case that turns green stops the gate until its entry is removed', () => {
  stopsBeforeVerdict(aside(redCase({ shown: '2500' })), /STALE red is green\. Remove its entry/);
});

test('an entry that names no registered case stops the gate', () => {
  stopsBeforeVerdict(aside(redCase(), { setAside: [asideEntry(), asideEntry({ case: 'gone' })] }), /fails closed.*case entry gone: no registered simulator case/);
});

test('a case that is not on the list still fails beside one that is', () => {
  const r = aside(redCase(), { modules: { red: redCase(), unlisted: redCase() } });
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /SET ASIDE red/);
  assert.match(r.text, /HARNESS OR COVERAGE FAILURE.*invented total/);
  assert.ok(!r.wroteVerdict);
});

test('a red line in a helper is recorded with the line of the case that called it', () => {
  const helped = (call) => `const { same } = require('./helper');
exports.prove = async () => {
  ${call === 3 ? 'same(3500, 2500);' : ''}
  same(3500, 2500);
};`;
  const over = (call) => ({
    modules: { red: helped(call), unlisted: caseModule('unlisted'), helper: "exports.same = (a, b) => require('node:assert/strict').equal(a, b);" },
    setAside: [asideEntry({ at: 'helper.js:1 < red.js:4' })],
  });
  const r = aside(null, over(4));
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /SET ASIDE red/);
  stopsBeforeVerdict(aside(null, over(3)), /MOVED red: at is helper\.js:1 < red\.js:3/);
});

test('a long value is recorded as its hash and still has to match', () => {
  const page = 'invented page text '.repeat(20);
  const hash = 'sha256:' + createHash('sha256').update("'" + page + "'").digest('hex');
  const over = { setAside: [asideEntry({ shown: hash })] };
  const r = aside(redCase({ shown: JSON.stringify(page) }), over);
  assert.equal(r.code, 0, r.text);
  stopsBeforeVerdict(aside(redCase({ shown: JSON.stringify(page + 'x') }), over), /MOVED red: shown is sha256:/);
});

test('an expired, over-long or missing approval stops the gate before any case runs', () => {
  const approval = asideEntry().approval;
  for (const [over, message] of [
    [{ approval: { ...approval, approvedOn: day(-14), expiresOn: day(0) } }, /case entry red: exception expired/],
    [{ approval: { ...approval, expiresOn: day(15) } }, /within 14 days/],
    [{ approval: { ...approval, owner: ' ' } }, /approval owner/],
    [{ approval: undefined }, /missing keys \[approval\]/],
  ]) stopsBeforeVerdict(aside(redCase(), { setAside: [asideEntry(over)] }), message);
});

test('two cases by name may run to March 31, 2027 (#2534), and nothing else gets more than 14 days', () => {
  const names = ['savings-remaining-goal-less-spent', 'unpooled-share-stays-funded'];
  const check = (name, expiresOn, now, approvedOn = '2026-12-30') => () => validateCaseList({ schema: 1, note: 'x', entries: [
    asideEntry({ case: name, approval: { ...asideEntry().approval, approvedOn, expiresOn } })] }, [...names, 'red'], { now: new Date(now) });
  for (const name of names) {
    assert.doesNotThrow(check(name, '2027-03-31', '2027-01-07T12:00:00Z'));
    assert.doesNotThrow(check(name, '2027-03-31', '2027-03-30T23:59:59Z'));
    assert.throws(check(name, '2027-03-31', '2027-03-31T00:00:00Z'), /exception expired/);
    for (const other of ['2027-01-14', '2027-03-30', '2027-04-01']) assert.throws(check(name, other, '2027-01-07T12:00:00Z'), /within 14 days/);
    assert.doesNotThrow(check(name, '2027-01-13', '2027-01-07T12:00:00Z'));
  }
  assert.throws(check('red', '2027-03-31', '2027-01-07T12:00:00Z'), /within 14 days/);
  const approval = { ...asideEntry().approval, approvedOn: '2026-12-30', expiresOn: '2027-03-31' };
  assert.throws(() => validateLedger(ledger([entry(brokenA, { approval })]), { now: new Date('2027-01-07T12:00:00Z') }), /within 14 days/);
});

test('a missing or malformed case list stops the gate before any case runs', () => {
  const list = (over) => JSON.stringify({ schema: 1, note: 'x', entries: [], ...over });
  for (const caseList of [null, '', '{"schema":1,', '[]', list({ schema: 2 }), list({ note: '' }), list({ entries: null }), list({ entries: undefined }), list({ extra: 1 })])
    stopsBeforeVerdict(aside(redCase(), { caseList }), /fails closed/);
  for (const over of [{ at: 'red.js' }, { at: '../../public/forecast.js:4' }, { shown: 3500 }, { wanted: '' }, { reason: 'two\nlines' }, { clearedBy: { status: 'soon', ref: 'x' } }, { extra: 1 }])
    stopsBeforeVerdict(aside(redCase(), { setAside: [asideEntry(over)] }), /fails closed.*case entry red/);
  stopsBeforeVerdict(aside(redCase(), { setAside: [asideEntry(), asideEntry()] }), /duplicate case entry red/);
});

test('CI partitions both real phases exactly once and runs the sample once', () => {
  const cases = discoverGateCases();
  const parts = ['early1', 'early2', 'early3', 'early4', 'early5', 'late1', 'late2'];
  const names = rows => rows.map(c => c.name).sort();
  for (const [phase, prefix] of [['before-sample', 'early'], ['after-report-validation', 'late']]) {
    const rows = parts.filter(p => p.startsWith(prefix)).flatMap(p => casePart(cases, p));
    assert.deepEqual(names(rows), names(cases[phase]));
    assert.equal(new Set(names(rows)).size, rows.length);
  }
  const registrations = Object.fromEntries(parts.map(p =>
    [p, p.startsWith('early') ? 'before-sample' : 'after-report-validation']));
  const modules = Object.fromEntries(parts.map(p => [p, caseModule(p)]));
  const events = [...parts, 'replay'].flatMap(part => {
    const result = gateWithCases({ registrations, modules, part });
    assert.equal(result.code, 0, result.text);
    assert.ok(result.wroteVerdict);
    assert.equal(result.wroteReport, part === 'replay');
    return result.events.filter(event => !event.startsWith('load '));
  });
  assert.deepEqual(events, [...parts.map(p => 'run ' + p), 'sample']);
  assert.equal(gateWithCases({ registrations, modules, part: 'early6' }).code, 2);
  assert.equal(gateWithCases({ registrations, modules: {}, part: 'early1' }).code, 2);
  assert.equal(gateWithCases({ registrations, modules, part: 'early1', setAside: [asideEntry()] }).code, 2);
  const red = { registrations: { red: 'before-sample' }, modules: { red: redCase() }, part: 'early1' };
  assert.equal(gateWithCases(red).code, 2);
  assert.equal(gateWithCases({ ...red, setAside: [asideEntry()] }).code, 0);
  assert.equal(gateWithCases({ ...red, modules: { red: caseModule('red') }, setAside: [asideEntry()] }).code, 2);
});

test('a red case does not hide the next red and only fixed signatures become public', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  const registrations = Object.fromEntries(ids.map(id => [id, 'before-sample']));
  const modules = { a: redCase(), f: 'exports.prove = () => { throw new Error("private detail"); };' };
  const result = gateWithCases({ registrations, modules, part: 'early1' });
  assert.equal(result.code, 2);
  const wf = fs.readFileSync(path.resolve(__dirname, '../../.github/workflows/ledger-simulator.yml'), 'utf8');
  const command = /node -e '([^']+)' "\$receipt"/.exec(wf)[1];
  const file = path.join(dir, 'receipt.json');
  const publish = receipt => {
    fs.writeFileSync(file, JSON.stringify(receipt));
    return spawnSync(process.execPath, ['-e', command, file], { encoding: 'utf8', env: { ...process.env, PART: 'early1' } });
  };
  const out = publish(result.receipt);
  assert.equal(out.status, 2);
  assert.equal(out.stdout + out.stderr, '  NEW  a\n  NEW  f\n');
  assert.equal(publish({ part: 'early1', failures: [] }).status, 0);
  const invalid = publish({ part: 'early1', failures: [{ name: 'a\nprivate detail', kind: 'NEW' }] });
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stdout + invalid.stderr, '');
  const red = { registrations: { red: 'before-sample' }, part: 'early1', setAside: [asideEntry()] };
  for (const [code, kind] of [[caseModule('red'), 'STALE'], [redCase({ shown: '77' }), 'MOVED']]) {
    const r = gateWithCases({ ...red, modules: { red: code } });
    assert.equal(r.code, 2);
    assert.equal(publish(r.receipt).stdout, '  ' + kind + '  red\n');
  }
});

test('the checked-in list of cases set aside is valid today and names registered cases', () => {
  const registered = Object.values(discoverGateCases()).flat().map((c) => c.name);
  for (const e of loadCaseList(path.join(__dirname, 'known-case-failures.json'), registered)) {
    assert.ok(e.clearedBy.ref.length > 10, e.case);
    assert.match(e.approval.reason, /Red lines behind the first when recorded: \d+\.$/, e.case + ' states what is not checked');
  }
});

// The checked-in ledger is well formed and names the fixed CI sample.
test('the checked-in known-failure ledger is valid and names a clearing item for every entry', () => {
  const real = loadLedger(path.join(__dirname, 'known-failures.json'));
  assert.deepEqual(real.run, { mode: 'advisory', seeds: [73], days: 7 });
  for (const e of real.entries) assert.ok(e.clearedBy.ref.length > 10, e.id);
  // No check here that particular causes stay recorded: a fixed cause must be
  // removable, and whether the sample still reproduces each entry is the
  // gate's own STALE check against the real run.
  assert.equal(new Set(real.entries.map(keyOf)).size, real.entries.length);
});

console.log('known-failure gate: ' + passed + ' checks passed');
