'use strict';
// The host's build step rewrites public/*.js in place, and saved history refuses
// an engine whose files differ from the commit. This runs the build step that
// render.yaml names (all of it but the two npm commands) in a scratch checkout,
// takes esbuild away as npm prune does, and saves a close as the two writers do.
// Then each other change to the engine must still refuse. Invented data only.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const repo = path.join(__dirname, '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-host-build-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const at = (...parts) => path.join(root, ...parts);
const base = { PATH: path.dirname(process.execPath) + path.delimiter + process.env.PATH, SystemRoot: process.env.SystemRoot };
const git = (...args) => execFileSync('git', ['-c', 'user.name=Atlas Fixture', '-c', 'user.email=atlas-fixture@example.test',
  '-c', 'commit.gpgsign=false', ...args], { cwd: root, env: base, encoding: 'utf8' }).trim();
const LIST = at('.git', 'atlas-public-build.json');
const REFUSED = 'history-engine-version-unavailable';

for (const dir of ['public', 'scripts']) fs.cpSync(path.join(repo, dir), at(dir), { recursive: true });
fs.copyFileSync(path.join(repo, 'render.yaml'), at('render.yaml'));
fs.mkdirSync(at('test', 'fixtures'), { recursive: true });
for (const file of ['private-period-history-input.js', 'period-history-pg-double.js']) {
  fs.copyFileSync(path.join(repo, 'test', 'fixtures', file), at('test', 'fixtures', file));
}
git('init', '--quiet');
git('config', 'core.autocrlf', 'false');
git('add', '--', 'public', 'scripts', 'render.yaml');
git('commit', '--quiet', '-m', 'Invented release');
const commit = git('rev-parse', 'HEAD');
const host = { RENDER: 'true', RENDER_GIT_COMMIT: commit };
const committed = fs.readFileSync(at('public', 'forecast.js'));

const steps = /^\s*buildCommand:\s*(.+?)\s*$/m.exec(fs.readFileSync(at('render.yaml'), 'utf8'))[1].split(/\s*&&\s*/);
const isNpm = step => /^npm (?:ci|prune)(?: |$)/.test(step);
const modules = path.dirname(path.dirname(require.resolve('esbuild/package.json')));
for (const name of ['esbuild', '@esbuild']) fs.cpSync(path.join(modules, name), at('installed', name), { recursive: true });
// esbuild is there for the build step only. `edit` changes one public file first. Returns the step's error lines.
function build({ file, edit, args = '', env = {} } = {}) {
  if (file) fs.writeFileSync(at(file), edit(fs.existsSync(at(file)) ? fs.readFileSync(at(file)) : null));
  fs.renameSync(at('installed'), at('node_modules'));
  const runs = steps.filter(item => !isNpm(item)).map(step => spawnSync(step + args, { cwd: root, env: { ...base, ...env }, shell: true, encoding: 'utf8' }));
  fs.renameSync(at('node_modules'), at('installed'));
  for (const result of runs) assert.equal(result.status, 0, result.stderr);
  return runs.map(result => result.stderr).join('');
}

// Runs in a child process of the scratch checkout: one attempt per case. A case
// names the host variables and may change one file (bytes: base64, null deletes
// it), which is put back after its attempt; then the refresh writer alone tries.
// `during` changes the file by one byte at the first reading in the attempt:
// 'after' it, or for that reading 'only'.
async function child(cases) {
  const fs = require('node:fs');
  const Capture = require('./scripts/period-history-refresh-capture');
  const Auto = require('./scripts/period-history-auto-capture');
  const Pg = require('./scripts/private-period-history-postgres');
  const { pgWorld, withClaims, URL_VALUE } = require('./test/fixtures/period-history-pg-double');
  const { START, END, NEXT, input } = require('./test/fixtures/private-period-history-input');
  const { capturedAt, kind, periodStart, ...raw } = input({ day: NEXT, periodStart: START, income: true });
  const now = () => new Date(capturedAt), out = [];
  const read = fs.readFileSync;
  for (const { env, file, bytes, during } of cases) {
    const before = file && fs.readFileSync(file);
    if (file && bytes === null) fs.unlinkSync(file); else if (file) fs.writeFileSync(file, Buffer.from(bytes, 'base64'));
    for (const name of ['RENDER', 'RENDER_GIT_COMMIT']) { delete process.env[name]; if (name in env) process.env[name] = env[name]; }
    const open = async () => {
      const world = pgWorld(); withClaims(world.catalog);
      const store = await Pg.openPeriodHistoryPostgres({ env: { [Pg.ENV_NAME]: URL_VALUE }, Client: world.Client });
      return { ...store, append: async row => { saved.push(row.candidate.content); return store.append(row); } };
    };
    const saved = [], common = { canonical: raw.data, env: {}, buildInput: () => raw, now };
    if (during) fs.readFileSync = (name, ...rest) => {
      if (name !== file) return read(name, ...rest);
      fs.readFileSync = read;
      if (during === 'after') fs.appendFileSync(file, '\n');
      return during === 'after' ? before : Buffer.concat([before, Buffer.from('\n')]);
    };
    const refresh = await Capture.runWorker({ ...common, payload: raw.payload, open });
    const scheduled = file ? null : await Auto.runOnce({ ...common, openStore: open, period: { start: START, end: END }, windowStart: NEXT + 'T08:00:00.000Z',
      observe: async () => ({ qualified: true, evidence: { payload: raw.payload } }) });
    if (file) fs.writeFileSync(file, before);
    out.push({ refresh, scheduled, saved: saved.map(({ kind, engine }) => ({ kind, engine })) });
  }
  process.stdout.write(JSON.stringify(out));
}
const run = cases => {
  fs.writeFileSync(at('cases.json'), JSON.stringify(cases));
  return JSON.parse(execFileSync(process.execPath, ['-e', `(${child})(JSON.parse(require('node:fs').readFileSync('cases.json', 'utf8')))`],
    { cwd: root, env: base, encoding: 'utf8', maxBuffer: 1 << 26 }));
};
const attempt = (...envs) => run(envs.map(env => ({ env })));
function assertSaved(result, label) {
  assert.deepEqual(result.refresh, { closing: 'appended', opening: 'appended' }, label);
  if (result.scheduled) assert.deepEqual(result.scheduled, { closing: 'appended', provider: true }, label);
}
function assertRefused(result, label) {
  assert.deepEqual(result.refresh, { closing: REFUSED, opening: REFUSED }, label);
  if (result.scheduled) assert.deepEqual(result.scheduled, { closing: REFUSED, provider: true }, label);
  assert.equal(result.saved.length, 0, label + ': nothing is saved');
}

test('the build command is the known one: install, own steps, prune', () => {
  assert.deepEqual(steps.filter(isNpm), ['npm ci --include=dev', 'npm prune --omit=dev']);
  assert.ok(isNpm(steps[0]) && isNpm(steps.at(-1)) && steps.length > 2, steps.join(' | '));
});

test('a clean checkout saves with and without the host variables', () => {
  for (const result of attempt({}, host)) assertSaved(result, 'before the build step');
});

test('after the real build step the host saves the close, recording the bytes it serves', () => {
  build();
  assert.ok(!fs.readFileSync(at('public', 'forecast.js')).equals(committed), 'the build step rewrote the script');
  assert.equal(git('status', '--porcelain', '--untracked-files=all', '--', 'public', 'scripts', '.git').split('\n').every(row => /^ ?M public\/[^/]+\.js$/.test(row)), true,
    'only public scripts differ from the commit');
  const [result] = attempt(host);
  assertSaved(result, 'after the build step');
  assert.deepEqual(result.saved.map(row => row.kind), ['closing', 'original', 'closing']);
  for (const { engine } of result.saved) {
    assert.equal(engine.commit, commit);
    assert.ok(engine.files.some(file => file.path === 'public/forecast.js') && engine.files.some(file => file.path.startsWith('scripts/')));
    for (const file of engine.files) {
      assert.equal(file.sha256, crypto.createHash('sha256').update(fs.readFileSync(at(file.path))).digest('hex'), file.path);
    }
  }
});

test('one variable missing or wrong refuses', () => {
  const envs = [{}, { RENDER: 'true' }, { RENDER_GIT_COMMIT: commit }, { ...host, RENDER: 'false' }, { ...host, RENDER_GIT_COMMIT: commit.slice(0, 7) },
    { ...host, RENDER_GIT_COMMIT: commit + '\n' }, { ...host, RENDER_GIT_COMMIT: commit.toUpperCase() }, { ...host, RENDER_GIT_COMMIT: 'a'.repeat(40) }];
  attempt(...envs).forEach((result, i) => assertRefused(result, JSON.stringify(envs[i])));
});

const F = 'public/forecast.js', S = 'public/forecast-savings.js';
const plus = text => bytes => Buffer.concat([bytes, Buffer.from(text)]);
const list = edit => bytes => { const value = JSON.parse(bytes); edit(value.files, value); return JSON.stringify(value); };
const entry = (files, name) => files.find(row => row.path === name);
test('any other change to the built checkout refuses', () => {
  const changes = [
    ['a changed scripts/ file', 'scripts/live-plan.js', plus('\n')],
    ['a changed build script', 'scripts/minify-public.js', plus('\n')],
    ['one byte added to a rewritten script', F, plus('\n')],
    ['one word changed in a rewritten script', F, text => String(text).replace('"estimated"', '"calculated"')],
    ['another engine script changed', S, plus(' ')],
    ['a page script outside the engine changed', 'public/app.js', plus(' ')],
    ['a page script missing', 'public/app.js', null],
    ['the committed source with an edit in place of the rewrite', F, () => plus('\n')(committed)],
    ['one script put back to its source: half a build', F, () => committed],
    ['no list', LIST, null],
    ['a list cut short', LIST, bytes => bytes.subarray(0, bytes.length >> 1)],
    ['an empty list', LIST, () => '{}'],
    ['a list that is not one', LIST, () => 'null'],
    ['a list of another commit', LIST, list((files, value) => { value.commit = 'a'.repeat(40); })],
    ['a list without one script', LIST, list(files => { files.splice(files.indexOf(entry(files, F)), 1); })],
    ['a list with one script more', LIST, list(files => { files.push({ ...entry(files, F), path: 'public/zz-extra.js' }); })],
    ['a list with one script twice', LIST, list(files => { files.push({ ...entry(files, F) }); })],
    ['a list with a scripts/ file', LIST, list(files => { files.push({ ...entry(files, F), path: 'scripts/live-plan.js' }); })],
    ['a list with a disguised path', LIST, list(files => { entry(files, F).path = 'public/../public/forecast.js'; })],
    ['a list naming another source', LIST, list(files => { entry(files, F).source = 'b'.repeat(40); })],
    ['a list naming another output', LIST, list(files => { entry(files, F).output = 'b'.repeat(64); })],
    ['a list with two scripts swapped', LIST, list(files => { const x = entry(files, F), y = entry(files, S); [x.output, y.output] = [y.output, x.output]; })],
    ['nothing changed', LIST, bytes => bytes],
  ];
  const results = run(changes.map(([label, name, edit]) => {
    const file = path.resolve(root, name), before = fs.readFileSync(file), bytes = edit && Buffer.from(edit(before));
    assert.equal(!!bytes && bytes.equals(before), label === 'nothing changed', label + ': the case changes the file');
    return { env: host, file, bytes: bytes && bytes.toString('base64') };
  }));
  results.forEach((result, i) => (changes[i][0] === 'nothing changed' ? assertSaved : assertRefused)(result, changes[i][0]));
});

test('a script that changes while the close is being saved refuses', () => {
  const file = fs.realpathSync(at(F)), bytes = fs.readFileSync(file).toString('base64');
  const [after, only] = run(['after', 'only'].map(during => ({ env: host, file, bytes, during })));
  assertRefused(after, 'changed after its first reading');
  assert.deepEqual(only.refresh, { closing: REFUSED, opening: 'appended' }, 'changed for the first reading alone');
  assertSaved(attempt(host)[0], 'put back');
});

test('what was changed before the build step refuses, although its list is whole', () => {
  const kept = fs.readFileSync(LIST);
  const fresh = () => { git('checkout', '--quiet', '--', 'public'); fs.rmSync(at('public', 'zz-extra.js'), { force: true }); };
  for (const [label, change] of [
    ['a comment added, which the step removes again', { file: F, edit: plus('\n// invented\n') }],
    ['one script more', { file: 'public/zz-extra.js', edit: () => 'void 0;\n' }],
  ]) {
    fresh(); build(change);
    assertRefused(attempt(host)[0], label);
  }
  build();
  assertRefused(attempt(host)[0], 'the step run again on its own output');
  fresh(); build({ args: ' --out ' + JSON.stringify(at('elsewhere')) });
  assertSaved(attempt(host)[0], 'written elsewhere: the checkout is clean');
  build();
  assert.ok(fs.readFileSync(LIST).equals(kept), 'the same commit gives the same list');
  assertSaved(attempt(host)[0], 'every change undone');
});

test('a build that cannot leave its list goes on, and saves nothing', () => {
  const kept = fs.readFileSync(LIST), rewritten = fs.readFileSync(at(F));
  fs.writeFileSync(at('deny.js'), `const fs = require('fs'), write = fs.writeFileSync;
fs.writeFileSync = (name, ...rest) => { if (String(name).includes('atlas-public-build')) throw Object.assign(new Error('invented'), { code: process.env.DENY }); return write(name, ...rest); };\n`);
  const denied = code => ({ NODE_OPTIONS: '--require ./deny.js', DENY: code });
  const refuses = (label, reason, options) => {
    git('checkout', '--quiet', '--', 'public');
    const said = /^minify-public: no build list could be written \((.+)\), so saved history will refuse this build\r?\n$/.exec(build(options));
    assert.match(said ? said[1] : '', reason, label);
    const now = fs.readFileSync(at(F));
    assert.ok(now.length < committed.length && String(now).trim() === String(rewritten).trim(), label + ': the script is rewritten all the same');
    assertRefused(attempt(host)[0], label);
  };
  refuses('the list cannot be written, the list of an earlier build is still there', /^no permission$/, { env: denied('EACCES') });
  refuses('the same, with a comment added that the step removes', /^no space left$/, { env: denied('ENOSPC'), file: F, edit: plus('\n// invented\n') });
  refuses('git is missing, the list of an earlier build is still there', /^no git$/, { env: { GIT_DIR: at('nowhere') } });
  assert.ok(fs.readFileSync(LIST).equals(kept), 'the earlier list was never touched');
  fs.rmSync(LIST); fs.mkdirSync(LIST);
  refuses('a directory stands in the place of the list', /^(?:no permission|E[A-Z]+)$/);
  fs.rmdirSync(LIST);
  git('checkout', '--quiet', '--', 'public');
  assert.equal(build(), '');
  assert.ok(fs.readFileSync(LIST).equals(kept));
  assertSaved(attempt(host)[0], 'the next build leaves its list again');
});

test('another commit refuses, also when the variables follow it', () => {
  git('commit', '--quiet', '--allow-empty', '-m', 'Invented later commit');
  const later = git('rev-parse', 'HEAD');
  attempt(host, { ...host, RENDER_GIT_COMMIT: later }).forEach((result, i) => assertRefused(result, 'later commit ' + i));
  git('reset', '--quiet', '--soft', commit);
  assertSaved(attempt(host)[0], 'HEAD is the deployed commit again');
});

test('without a checkout the deployed commit alone names the engine, as before', () => {
  fs.rmSync(at('.git'), { recursive: true, force: true });
  const [saved, refused] = attempt(host, { RENDER: 'true' });
  assertSaved(saved, 'no checkout');
  assert.ok(saved.saved.every(row => row.engine.commit === commit));
  assertRefused(refused, 'no checkout and no commit');
});
