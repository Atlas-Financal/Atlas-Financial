'use strict';
/* The acceptance scoreboard's advisory gate. `node test/test-acceptance-scoreboard-gate.js`
 *
 * The scoreboard (scripts/acceptance-scoreboard.js) always exited 0 and ran in
 * no workflow, so a regression in an adopted acceptance scenario changed
 * nothing. This suite proves, without launching a browser:
 *   - --gate fails on an unmarked failing scenario, a check that failed to
 *     load, a partial run, an empty run and a bad option, and passes when every
 *     failure is marked expected-to-fail (a marked pass is not a failure);
 *   - --check is labelled a PARTIAL RUN and can never pass the gate;
 *   - the real CLI exits 1 under --gate and 0 without it on a run that finds
 *     nothing, so the default scoreboard behaviour is unchanged;
 *   - the advisory workflow runs the gate, privately, and fails on its result.
 * Synthetic check records only.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { scenariosForPart, args, gateFailures, runLabel } = require('../scripts/acceptance-scoreboard.js');

const ROOT = path.join(__dirname, '..');
let failures = 0, checks = 0;
function check(label, fn) {
  checks++;
  try { fn(); console.log(`  PASS  ${label}`); }
  catch (error) { failures++; console.error(`  FAIL  ${label}: ${error.message}`); }
}
const sc = (id, pass, fixedBy = null) => ({ id, name: 'synthetic ' + id, basis: 'spec', pass, fixedBy,
  reason: pass ? null : 'synthetic failure' });
const board = (...scenarios) => [{ check: 1, title: 'synthetic', scenarios }];
const ids = list => list.map(g => g.id);

check('every failure marked expected-to-fail, and a marked pass, keep the gate clear', () => {
  assert.deepEqual(gateFailures(board(sc('1.1', true), sc('1.2', false, 'A6 #726'), sc('1.3', true, 'C7'))), []);
});

check('an unmarked failing scenario fails the gate (a regression)', () => {
  assert.deepEqual(ids(gateFailures(board(sc('1.1', false), sc('1.2', false, 'A6 #726')))), ['1.1']);
});

check('a check that failed to load fails the gate', () => {
  assert.deepEqual(ids(gateFailures(board({ id: '3.?', name: 'check failed to load or run', pass: false,
    fixedBy: null, reason: 'error: synthetic' }))), ['3.?']);
});

check('a partial run, an empty run and an option error never pass the gate', () => {
  assert.deepEqual(ids(gateFailures(board(sc('1.1', true)), { partial: true })), ['run']);
  assert.deepEqual(ids(gateFailures([])), ['run']);
  assert.deepEqual(ids(gateFailures(board(sc('1.1', true)), { errors: ['unknown option --x'] })), ['options']);
});

check('options: --gate, --check n, and malformed or unknown options are reported', () => {
  const ok = args(['--gate', '--check', '2', '--verbose']);
  assert.equal(ok.gate, true); assert.equal(ok.check, 2); assert.deepEqual(ok.errors, []);
  assert.equal(args([]).gate, false); assert.equal(args([]).check, null);
  for (const bad of [['--check'], ['--check', 'x'], ['--check', '0'], ['--check', '-1'], ['--chek', '2']])
    assert(args(bad).errors.length >= 1, bad.join(' '));
});

check('--check is labelled a partial run; a full run carries no label', () => {
  assert.equal(runLabel({ check: null }, true), null);
  assert.match(runLabel({ check: 2 }, true), /^PARTIAL RUN: check 2 only/);
  assert.match(runLabel({ check: 9 }, false), /^PARTIAL RUN: check 9 does not exist/);
});

check('CLI: --gate exits 1 on a run that finds nothing; without --gate the scoreboard still exits 0', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scoreboard-gate-'));
  try {
    const run = extra => spawnSync(process.execPath, ['scripts/acceptance-scoreboard.js', '--check', '999',
      '--json', path.join(dir, 'r.json'), ...extra], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
    const gated = run(['--gate']);
    assert.equal(gated.status, 1, gated.stdout + gated.stderr);
    assert.match(gated.stdout, /PARTIAL RUN: check 999 does not exist/);
    assert.match(gated.stdout, /Gate: FAIL/);
    const report = JSON.parse(fs.readFileSync(path.join(dir, 'r.json'), 'utf8'));
    assert.equal(report.partial, true);
    assert.deepEqual(report.checksRun, []);
    assert(report.gate.includes('run') && report.gate.includes('options'));
    assert.equal(run([]).status, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

check('the four workers partition every discovered check and reject bad part numbers', () => {
  const dir = path.join(ROOT, 'test/acceptance');
  const files = fs.readdirSync(dir).filter(f => /^check-\d+\.js$/.test(f));
  assert(files.length);
  for (const file of files) {
    const { scenarios } = require(path.join(dir, file));
    const all = ['1', '2', '3', '4'].flatMap(part => scenariosForPart(scenarios, args(['--part', part]).part));
    assert.equal(all.length, scenarios.length);
    for (const scenario of scenarios) assert.match(scenario.id, /^\d+\.\d+$/);
    assert.deepEqual(new Set(all), new Set(scenarios));
    assert.deepEqual(scenariosForPart(scenarios), scenarios);
  }
  for (const bad of [[], ['0'], ['5'], ['01'], ['1', '--part', '2']])
    assert(args(['--part', ...bad]).errors.length);
});

check('workflow: the advisory job runs the full gate privately and fails on its result', () => {
  const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/acceptance-scoreboard.yml'), 'utf8')
    .split('\n').filter(line => !/^\s*#/.test(line)).join('\n');
  assert.match(wf, /node scripts\/ci-output\.js --identity acceptance-scoreboard -- \\\n\s+node scripts\/acceptance-scoreboard\.js --gate --json/);
  assert.doesNotMatch(wf, /acceptance-scoreboard\.js[^\n]*--check/, 'the CI run is never partial');
  assert.match(wf, /--gate --json "\$\{report\}" --part "\$PART"/);
  assert.deepEqual([...wf.matchAll(/^      PART: '(\d+)'$/gm)].map(m => m[1]), ['1', '2', '3', '4']);
  assert.equal((wf.match(/^    needs: \[escaping\]\n    if: \$\{\{ !cancelled\(\) && github\.event_name == 'workflow_dispatch' \}\}$/gm) || []).length, 4);
  const summary = /node -e '([^']+)' "\$\{report\}"/.exec(wf)[1];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-summary-'));
  try {
    const report = path.join(dir, 'report.json');
    const publish = row => {
      fs.writeFileSync(report, JSON.stringify(row));
      return spawnSync(process.execPath, ['-e', summary, report], {
        encoding: 'utf8', env: { ...process.env, PART: row.part },
      });
    };
    const scenarios = [sc('1.1', false), sc('1.2', false, 'private'), sc('1.3', true), sc('2.?', false)];
    const row = { part: '1', partial: true, total: 4, passing: 1, specTotal: 4, specPassing: 1,
      checks: board(...scenarios), gate: ids(gateFailures(board(...scenarios))) };
    for (const part of ['1', '2', '3', '4']) {
      const out = publish({ ...row, part });
      assert.equal(out.status, 1);
      assert.equal(out.stdout + out.stderr, 'scenarios passing 1/4; adopted spec 1/4; partial true\ngate failures: 1.1 2.?\n');
    }
    const unsafe = publish({ ...row, gate: ['1.1\nprivate'] });
    assert.equal(unsafe.status, 1);
    assert.equal(unsafe.stdout + unsafe.stderr, '');
    assert.equal(publish({ ...row, gate: [] }).status, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert(wf.includes('needs: [board1, board2, board3, board4, escaping]'));
  assert(wf.includes("if: ${{ always() && github.event_name == 'workflow_dispatch' }}"));
  const command = /node -e '([^']+)'/.exec(wf.split('  acceptance-scoreboard:\n')[1])[1];
  const results = { escaping: { result: 'success' } };
  const status = values => spawnSync(process.execPath, ['-e', command], {
    env: { ...process.env, RESULTS: JSON.stringify(values) },
  }).status;
  for (const part of ['1', '2', '3', '4']) {
    assert.equal(status(results), 1);
    results['board' + part] = { result: 'success', outputs: { completed: part } };
  }
  assert.equal(status(results), 0);
  assert.equal(status({ ...results, board2: results.board1 }), 1);
  assert.equal(status({ ...results, board2: { result: 'failure', outputs: { completed: '2' } } }), 1);
  assert.equal(status({ ...results, escaping: { result: 'skipped' } }), 1);
  assert.doesNotMatch(wf, /--verbose|continue-on-error/);
  assert.match(wf, /exit "\$\{status\}"/);
  assert.match(wf, /playwright@\d+\.\d+\.\d+ /, 'Playwright is pinned to an exact version');
});

check('every scenario now marked expected-to-fail is still failing at its mark (no stale C7 mark on 1.10)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'test/acceptance/check-1.js'), 'utf8');
  const block = src.split("id: '1.10'")[1].split('async run')[0];
  assert.doesNotMatch(block, /fixedBy/);
});

console.log(`\n${checks - failures}/${checks} acceptance scoreboard gate checks passed.`);
process.exitCode = failures ? 1 : 0;
