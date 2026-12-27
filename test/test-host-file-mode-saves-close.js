'use strict';
// #2610: the host had set the executable bit on two helper scripts. Their contents were those of the commit, but the check that saved
// history makes of its engine saw a changed file, and no pay period was saved. Here a real git checkout, built as on the host, saves
// a close through both writers with such bits set, and every change of contents still refuses. Invented data only.
// The build step itself, with esbuild, is test-host-build-saves-close.js; here its rewrite and its list are made by hand.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const repo = path.join(__dirname, '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-file-mode-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const at = (...parts) => path.join(root, ...parts);
const base = { PATH: path.dirname(process.execPath) + path.delimiter + process.env.PATH, SystemRoot: process.env.SystemRoot };
const git = (...args) => execFileSync('git', ['-c', 'user.name=Atlas Fixture', '-c', 'user.email=atlas-fixture@example.test',
  '-c', 'commit.gpgsign=false', ...args], { cwd: root, env: base, encoding: 'utf8' }).trim();
const REFUSED = 'history-engine-version-unavailable';
const HELPERS = ['scripts/ci-savings-guard.sh', 'scripts/ci-test.sh'], ENGINE = 'scripts/live-plan.js';

for (const dir of ['public', 'scripts']) fs.cpSync(path.join(repo, dir), at(dir), { recursive: true });
fs.mkdirSync(at('test', 'fixtures'), { recursive: true });
for (const file of ['private-period-history-input.js', 'period-history-pg-double.js']) {
  fs.copyFileSync(path.join(repo, 'test', 'fixtures', file), at('test', 'fixtures', file));
}
for (const file of [...HELPERS, ENGINE]) fs.chmodSync(at(file), 0o644);
git('init', '--quiet');
git('config', 'core.autocrlf', 'false');
git('config', 'core.fileMode', 'true'); // git's own default on the host
git('add', '--', 'public', 'scripts');
git('commit', '--quiet', '-m', 'Invented release');
const commit = git('rev-parse', 'HEAD'), host = { RENDER: 'true', RENDER_GIT_COMMIT: commit };
const hash = (kind, ...parts) => parts.reduce((h, part) => h.update(part), crypto.createHash(kind)).digest('hex');

// One attempt by each writer, in a process of the scratch checkout. Returns their answers and what was saved.
async function child() {
  const Capture = require('./scripts/period-history-refresh-capture');
  const Auto = require('./scripts/period-history-auto-capture');
  const Pg = require('./scripts/private-period-history-postgres');
  const { pgWorld, withClaims, URL_VALUE } = require('./test/fixtures/period-history-pg-double');
  const { START, END, NEXT, input } = require('./test/fixtures/private-period-history-input');
  const { capturedAt, kind, periodStart, ...raw } = input({ day: NEXT, periodStart: START, income: true });
  const saved = [], now = () => new Date(capturedAt), common = { canonical: raw.data, env: {}, buildInput: () => raw, now };
  const open = async () => {
    const world = pgWorld(); withClaims(world.catalog);
    const store = await Pg.openPeriodHistoryPostgres({ env: { [Pg.ENV_NAME]: URL_VALUE }, Client: world.Client });
    return { ...store, append: async row => { saved.push([row.candidate.content.kind, row.candidate.content.engine.commit]); return store.append(row); } };
  };
  const refresh = await Capture.runWorker({ ...common, payload: raw.payload, open });
  const timer = await Auto.runOnce({ ...common, openStore: open, period: { start: START, end: END }, windowStart: NEXT + 'T08:00:00.000Z',
    observe: async () => ({ qualified: true, evidence: { payload: raw.payload } }) });
  process.stdout.write(JSON.stringify({ refresh, timer, saved }));
}
const attempt = () => JSON.parse(execFileSync(process.execPath, ['-e', `(${child})()`], { cwd: root, env: { ...base, ...host }, encoding: 'utf8' }));
function assertSaved(label) {
  assert.deepEqual(attempt(), { refresh: { closing: 'appended', opening: 'appended' }, timer: { closing: 'appended', provider: true },
    saved: [['closing', commit], ['original', commit], ['closing', commit]] }, label);
}
function assertRefused(label) {
  assert.deepEqual(attempt(), { refresh: { closing: REFUSED, opening: REFUSED }, timer: { closing: REFUSED, provider: true }, saved: [] }, label);
}
const changed = () => git('diff', '--name-only', commit, '--', 'scripts').split('\n').filter(Boolean);
const skip = process.platform === 'win32' && 'Windows has no executable bit';

test('the executable bit alone does not stop a save, after the host has built the page files', { skip }, () => {
  // What the build step leaves: every page script rewritten, and the list of what it read and wrote.
  const files = fs.readdirSync(at('public')).filter(name => name.endsWith('.js')).sort().map(name => {
    const source = fs.readFileSync(at('public', name)), output = Buffer.concat([source, Buffer.from('\n')]);
    fs.writeFileSync(at('public', name), output);
    return { path: 'public/' + name, source: hash('sha1', 'blob ' + source.length + '\0', source), output: hash('sha256', output) };
  });
  fs.writeFileSync(at('.git', 'atlas-public-build.json'), JSON.stringify({ commit, files }));
  assertSaved('built, no bit set');
  for (const file of HELPERS) fs.chmodSync(at(file), 0o755);
  assert.deepEqual(changed(), HELPERS, 'git itself calls both files changed');
  assertSaved('built, and the host has set the bit on the two helper scripts');
  fs.chmodSync(at(ENGINE), 0o755);
  assertSaved('and on a file of the engine itself');
  fs.chmodSync(at(ENGINE), 0o644);
});

test('contents still count, with or without the bit', { skip }, () => {
  for (const file of [HELPERS[0], ENGINE]) for (const mode of [0o644, 0o755]) {
    const before = fs.readFileSync(at(file));
    fs.writeFileSync(at(file), Buffer.concat([before, Buffer.from('\n')])); fs.chmodSync(at(file), mode);
    assertRefused(file + ' with one byte more, mode ' + mode.toString(8));
    fs.writeFileSync(at(file), before);
  }
  const [file] = HELPERS, before = fs.readFileSync(at(file));
  fs.renameSync(at(file), at('kept.sh'));
  assertRefused('a helper script missing');
  fs.symlinkSync('../kept.sh', at(file));
  assertRefused('a link to the same contents in its place');
  fs.rmSync(at(file)); fs.writeFileSync(at(file), before, { mode: 0o755 });
  assertSaved('put back');
});
