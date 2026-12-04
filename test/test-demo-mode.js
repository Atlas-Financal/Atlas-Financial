'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, demoPackage } = require('./lib/demo-process');
const fixture = require('./fixtures/figures-inputs/stack-card-summary.json');
const {
  ASSET_FILES, DIGESTS_REL, assetDigest, digestRecordPath, verifyAsset, loadApprovedAssets,
} = require('../scripts/demo-server');
const { packageDemo, prepareAsset, checkDemoPrivacy } = require('../scripts/package-demo');
const DemoDigests = require('../scripts/demo-asset-digests');
const { fingerprintOf, HOUSEHOLD_FINGERPRINTS } = require('../scripts/privacy-guard');

const ROOT = path.join(__dirname, '..');

const preload = ['--require', path.join(__dirname, 'lib', 'demo-preload.js')];
const refusalValue = 'invented-placeholder';
const secretNames = [
  'SITE_PASSWORD', 'SESSION_SECRET', 'LUNCHMONEY_ACCESS_TOKEN', 'LUNCH_MONEY_TOKEN',
  'ATLAS_ASSISTANT_TOKEN', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'ATLAS_TALK_GEMINI_API_KEY',
  'SETTLEMENT_FINANCIAL_DB_PASSWORD', 'SETTLEMENT_AUTH_DB_PASSWORD', 'SETTLEMENT_CUSTODY_DB_PASSWORD',
  'DATABASE_URL', 'PGPASSWORD',
  'UNRECOGNIZED_FUTURE_CREDENTIAL',
];

async function expectRefusal(child, message) {
  try {
    const listening = child.ready.then(() => ({ code: 0, output: child.output }), () => child.closed);
    const result = await Promise.race([child.closed, listening]);
    assert.equal(result.code, 1, 'demo must refuse startup');
    assert.ok(result.output.includes(message), result.output);
    assert.doesNotMatch(result.output, /listening|invented-placeholder/);
  } finally { await child.stop(); }
}

async function withBytes(filename, bytes, check) {
  const original = fs.readFileSync(filename);
  fs.writeFileSync(filename, bytes);
  try { await check(); } finally { fs.writeFileSync(filename, original); }
}

async function checkAssetRefusal(directory) {
  const { label, id, balance } = fixture.data.debts[0];
  const cases = [
    ['public/stack-saved-close.js', label + ' privacy canary', 'alphaspace'],
    ['public/stack-cards.js', id + 'privacycanary', 'alnum'],
    ['public/forecast.js', String(Math.round(balance * 100)).padEnd(9, '7'), 'digit'],
  ];
  for (const [name, canary, cls] of cases) {
    const filename = path.join(directory, name);
    const published = fs.readFileSync(filename);
    const changed = Buffer.concat([published, Buffer.from(`\nglobalThis.demoCanary = ${JSON.stringify(canary)};\n`)]);
    const fingerprints = [...HOUSEHOLD_FINGERPRINTS, { len: canary.length, cls, sha256: fingerprintOf(canary) }];
    assert.doesNotThrow(() => checkDemoPrivacy(name, published, fingerprints));
    assert.throws(() => checkDemoPrivacy(name, changed, fingerprints),
      { message: `Demo asset rejected by privacy guard: ${name}` });
    await withBytes(filename, changed, () => expectRefusal(launch({ ATLAS_DEMO: '1' }, preload, directory),
      `Unexpected demo asset contents: ${name}`));
  }
  const entry = path.join(directory, 'scripts', 'demo-server.js');
  const source = fs.readFileSync(entry, 'utf8').replaceAll('\r\n', '\n');
  const mutant = source.replace('  verifyAsset(name, body);\n', '');
  assert.notEqual(mutant, source, 'mutation must remove asset verification');
  const name = cases[0][0];
  const filename = path.join(directory, name);
  const changed = Buffer.concat([fs.readFileSync(filename), Buffer.from(`\nglobalThis.demoCanary = ${JSON.stringify(label)};\n`)]);
  await withBytes(entry, mutant, () => withBytes(filename, changed, () =>
    assert.rejects(expectRefusal(launch({ ATLAS_DEMO: '1' }, preload, directory), `Unexpected demo asset contents: ${name}`),
      { code: 'ERR_ASSERTION', actual: 0, expected: 1 })));
  console.log('PASS  invented label, account and figure canaries fail privacy and approved-asset checks, including the asset guard mutant');
}

async function withStatementDirectory(directory, name, check) {
  const folder = path.join(directory, name);
  const canary = path.join(folder, 'invented-statement.txt');
  fs.mkdirSync(folder);
  fs.writeFileSync(canary, refusalValue, { flag: 'wx' });
  try { await check(); } finally {
    fs.unlinkSync(canary);
    fs.rmdirSync(folder);
  }
}

async function checkDemo(directory) {
  const refusedEnv = 'FATAL: demo requires an isolated startup environment.';
  const refusedFile = 'FATAL: demo requires a checkout without local credential files.';
  const refusedHousehold = 'FATAL: demo requires a checkout without household data paths.';
  for (const name of secretNames) {
    // Presence is enough, even when the runtime supplies an empty value.
    const value = name === 'UNRECOGNIZED_FUTURE_CREDENTIAL' ? '' : refusalValue;
    await expectRefusal(launch({ ATLAS_DEMO: '1', [name]: value }, preload, directory), refusedEnv);
    console.log(`PASS  demo refuses ${name}`);
  }

  for (const name of ['.env', '.env.local', '.env.production.local', '.env-test', '.envrc', 'public/.env.local', 'secrets.json', 'lunchmoney.dat',
    'scripts/local-config.json', 'docs/connectivity/provider-account-map.local.json']) {
    const filename = path.join(directory, name);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, name === '.env' ? '' : `DEMO_CANARY=${refusalValue}`, { flag: 'wx' });
    try {
      await expectRefusal(launch({ ATLAS_DEMO: '1' }, preload, directory), refusedFile);
    } finally { fs.unlinkSync(filename); }
    console.log(`PASS  demo refuses a checkout containing ${name}`);
  }
  await checkAssetRefusal(directory);
  for (const name of ['data.json', 'public/periods.json', 'raw', 'derived', 'snapshots']) {
    const filename = path.join(directory, name);
    const file = name.endsWith('.json');
    if (file) fs.writeFileSync(filename, 'forbidden invented canary', { flag: 'wx' });
    else fs.mkdirSync(filename);
    try {
      await expectRefusal(launch({ ATLAS_DEMO: '1' }, preload, directory), refusedHousehold);
    } finally {
      if (file) fs.unlinkSync(filename);
      else fs.rmdirSync(filename);
    }
    console.log(`PASS  demo refuses a checkout containing ${name}`);
  }
  for (const name of ['statements', 'statements-invented', 'public/statements-invented']) {
    await withStatementDirectory(directory, name, () =>
      expectRefusal(launch({ ATLAS_DEMO: '1' }, preload, directory), refusedHousehold));
    console.log(`PASS  demo refuses ${name} without opening it or listing its contents`);
  }

  const demo = launch({ ATLAS_DEMO: '1' }, preload, directory);
  try {
    const base = await demo.ready;
    for (const route of ['/', '/index.html']) {
      const r = await fetch(base + route);
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('set-cookie'), null);
      assert.match(await r.text(), /Demo — made-up numbers, not a real household\./);
    }
    for (const route of ['/data.json', '/data.json?refresh=force&fixture=other']) {
      assert.deepEqual(await (await fetch(base + route)).json(), fixture.data);
    }
    assert.equal(await (await fetch(base + '/periods.json')).json(), fixture.periods);
    const forecast = await (await fetch(base + '/forecast.js')).text();
    assert.match(forecast, /const SEASPAN_CURRENT_ANNUAL = NaN;/);
    assert.match(forecast, /SEASPAN_OBSERVED_SALARY_REGIMES = \[\], SEASPAN_OBSERVED_BONUS_GROSS = \{\}/);
    assert.match(forecast, /isOwnerConfirmedFuelTransaction\(tx\) \{ return tx\?\.ownerConfirmedFuel === true; \}/);
    assert.match(forecast, /isOwnerConfirmedSpotifyTransaction\(tx\) \{ return tx\?\.ownerConfirmedSpotify === true; \}/);
    assert.match(forecast, /isOwnerConfirmedNobleOccurrence\(tx\) \{ return tx\?\.ownerConfirmedNobleOccurrence === true; \}/);
    assert.doesNotMatch(await (await fetch(base + '/stack-saved-close.js')).text(), /TELUS IS CLOSED/);
    for (const route of ['/login', '/public/periods.json', '/%70eriods.json', '/data.json::%24DATA',
      '/raw/', '/derived/', '/snapshots/', '/balance-history.json', '/test/fixtures/figures-inputs/card-paid-clear.json',
      '/settlement/capability', '/assistant/current', '/assistant/mcp', '/talk/context']) {
      assert.equal((await fetch(base + route)).status, 404, route);
    }
    for (const route of ['/data.json', '/login', '/assistant/mcp', '/settlement/confirm', '/talk/ask', '/client-timing']) {
      const r = await fetch(base + route, { method: 'POST', body: '{}' });
      assert.equal(r.status, 405, route);
    }
    assert.doesNotMatch(demo.output, /Unexpected I\/O/);
    console.log('PASS  demo returns only the fixed invented data, skips login, and refuses write and provider routes');
  } finally { await demo.stop(); }

  const sourcePath = path.join(directory, 'scripts', 'demo-server.js');
  const source = fs.readFileSync(sourcePath, 'utf8').replaceAll('\r\n', '\n');
  const fileMutant = source.replace("if (privatePath === 'credential')", 'if (false)');
  assert.notEqual(fileMutant, source, 'mutation must remove the credential-file refusal');
  const dotenv = path.join(directory, '.env');
  fs.writeFileSync(dotenv, `DEMO_CANARY=${refusalValue}`, { flag: 'wx' });
  try {
    await withBytes(sourcePath, fileMutant, () =>
      assert.rejects(expectRefusal(launch({ ATLAS_DEMO: '1' }, preload, directory), refusedFile),
        { code: 'ERR_ASSERTION', actual: 0, expected: 1 }));
  } finally { fs.unlinkSync(dotenv); }
  console.log('PASS  dotenv guard mutant is caught by the same refusal assertion');
  const statementMutant = source.replace("if (/^statements(?:$|-)/i.test(entry.name)) return 'household';",
    'if (/^statements(?:$|-)/i.test(entry.name)) continue;');
  assert.notEqual(statementMutant, source, 'mutation must skip the statement directory refusal');
  await withBytes(sourcePath, statementMutant, () => withStatementDirectory(directory, 'statements-invented', () =>
    assert.rejects(expectRefusal(launch({ ATLAS_DEMO: '1' }, preload, directory), refusedHousehold),
      { code: 'ERR_ASSERTION', actual: 0, expected: 1 })));
  console.log('PASS  statement directory guard mutant is caught by the same refusal assertion');
  const listMutant = source.replace("if (/^statements(?:$|-)/i.test(entry.name)) return 'household';",
    "if (/^statements(?:$|-)/i.test(entry.name)) { fs.readdirSync(path.join(directory, entry.name)); return 'household'; }");
  assert.notEqual(listMutant, source, 'mutation must list a statement directory before refusing');
  await withBytes(sourcePath, listMutant, () => withStatementDirectory(directory, 'statements-invented', () =>
    expectRefusal(launch({ ATLAS_DEMO: '1' }, preload, directory), 'Unexpected I/O in demo proof')));
  console.log('PASS  the I/O tripwire catches a mutant that lists statement contents before refusing');
  const mutant = source.replace(' || Object.keys(environment).some(key => !BOOT_ENV.has(key.toUpperCase()))', '');
  assert.notEqual(mutant, source, 'mutation must remove the environment refusal');
  fs.writeFileSync(sourcePath, mutant);
  await assert.rejects(expectRefusal(launch({ ATLAS_DEMO: '1', SITE_PASSWORD: refusalValue }, preload, directory),
    refusedEnv), { code: 'ERR_ASSERTION', actual: 0, expected: 1 });
  console.log('PASS  environment guard mutant is caught by the same refusal assertion');
}

async function checkLosslessAssetProtection(directory) {
  const approved = loadApprovedAssets(path.join(directory, DIGESTS_REL));
  const textAsset = 'public/forecast.js';
  const textPath = path.join(directory, textAsset);
  const original = fs.readFileSync(textPath);
  const text = original.toString('utf8');
  const lines = text.split('\n');
  assert.ok(lines.length > 50, 'prepared forecast.js must have multiple lines');
  const pivot = lines.findIndex((line, i) => i > 10 && line.trim().length > 5);
  assert.ok(pivot > 10, 'must find a non-empty line to mutate');
  const swapped = [...lines];
  [swapped[pivot], swapped[pivot + 1]] = [swapped[pivot + 1], swapped[pivot]];
  const mutations = [
    ['edited byte', Buffer.from(text.replace(lines[pivot], lines[pivot] + ' '))],
    ['added line', Buffer.from([...lines.slice(0, pivot), 'void 0;', ...lines.slice(pivot)].join('\n'))],
    ['deleted line', Buffer.from([...lines.slice(0, pivot), ...lines.slice(pivot + 1)].join('\n'))],
    ['reordered lines', Buffer.from(swapped.join('\n'))],
    ['duplicated line', Buffer.from([...lines.slice(0, pivot + 1), lines[pivot], ...lines.slice(pivot + 1)].join('\n'))],
    ['trailing newline flip', text.endsWith('\n') ? original.subarray(0, original.length - 1) : Buffer.concat([original, Buffer.from('\n')])],
    ['CRLF injection', Buffer.from(text.replace('\n', '\r\n'))],
  ];
  for (const [label, mutated] of mutations) {
    assert.notDeepEqual(mutated, original, `${label} must change bytes`);
    assert.throws(() => verifyAsset(textAsset, mutated, approved),
      { message: `Unexpected demo asset contents: ${textAsset}` }, label);
  }
  await withBytes(textPath, mutations[0][1], () => expectRefusal(
    launch({ ATLAS_DEMO: '1' }, preload, directory), `Unexpected demo asset contents: ${textAsset}`));

  const binaryAsset = 'public/icon-192.png';
  const binaryPath = path.join(directory, binaryAsset);
  const binaryOriginal = fs.readFileSync(binaryPath);
  const binaryMutated = Buffer.from(binaryOriginal);
  binaryMutated[binaryMutated.length - 1] ^= 0xff;
  assert.throws(() => verifyAsset(binaryAsset, binaryMutated, approved),
    { message: `Unexpected demo asset contents: ${binaryAsset}` });
  await withBytes(binaryPath, binaryMutated, () => expectRefusal(
    launch({ ATLAS_DEMO: '1' }, preload, directory), `Unexpected demo asset contents: ${binaryAsset}`));
  console.log('PASS  whole-file SHA-256 digests catch every text and binary byte mutation');
}

async function checkDigestDirectoryFailClosed(directory) {
  const digestsDir = path.join(directory, DIGESTS_REL);
  const sampleName = 'public/display-name.js';
  const sampleDigestPath = path.join(digestsDir, sampleName + '.sha256');
  const sampleOriginal = fs.readFileSync(sampleDigestPath);

  // Missing digest file fails startup.
  fs.unlinkSync(sampleDigestPath);
  try {
    await expectRefusal(launch({ ATLAS_DEMO: '1' }, preload, directory), `Missing demo asset digest: ${sampleName}`);
  } finally { fs.writeFileSync(sampleDigestPath, sampleOriginal); }

  // Stray non-digest file fails startup.
  const strayText = path.join(digestsDir, 'stray.txt');
  fs.writeFileSync(strayText, 'invented\n', { flag: 'wx' });
  try {
    await expectRefusal(launch({ ATLAS_DEMO: '1' }, preload, directory), 'Unexpected demo digest file: stray.txt');
  } finally { fs.unlinkSync(strayText); }

  // Stray unknown asset digest file fails startup.
  const strayDigest = path.join(digestsDir, 'public', 'unknown.js.sha256');
  fs.writeFileSync(strayDigest, 'a'.repeat(64) + '\n', { flag: 'wx' });
  try {
    await expectRefusal(launch({ ATLAS_DEMO: '1' }, preload, directory),
      'Unexpected demo digest file: public/unknown.js.sha256');
  } finally { fs.unlinkSync(strayDigest); }

  // Malformed hash fails startup.
  await withBytes(sampleDigestPath, Buffer.from('not-a-sha256\n'), () =>
    expectRefusal(launch({ ATLAS_DEMO: '1' }, preload, directory),
      `Malformed demo asset digest: ${sampleName}.sha256`));

  // Multi-line digest files (text and binary alike) fail startup.
  for (const name of [sampleName, 'public/icon-192.png']) {
    const digestPath = path.join(digestsDir, name + '.sha256');
    const originalText = fs.readFileSync(digestPath, 'utf8');
    await withBytes(digestPath, Buffer.from(originalText + originalText), () =>
      expectRefusal(launch({ ATLAS_DEMO: '1' }, preload, directory),
        `Malformed demo asset digest: ${name}.sha256`));
  }

  // Tampered hash fails startup.
  const tampered = sampleOriginal.toString('utf8').replace(/^[0-9a-f]{64}/, '0'.repeat(64));
  await withBytes(sampleDigestPath, Buffer.from(tampered), () =>
    expectRefusal(launch({ ATLAS_DEMO: '1' }, preload, directory),
      `Unexpected demo asset contents: ${sampleName}`));

  for (const asset of ['public/forecast.js']) {
    const approvedHash = loadApprovedAssets(digestsDir).get(asset);
    const record = digestRecordPath(asset, approvedHash);
    assert.equal(record, `${asset}/${approvedHash}.sha256`);
    const digest = path.join(digestsDir, record);
    const original = fs.readFileSync(digest);
    const alternateHash = '1'.repeat(64);
    const reject = message => expectRefusal(launch({ ATLAS_DEMO: '1' }, preload, directory), message);
    await withBytes(digest, Buffer.from(`${alternateHash}\n`), () =>
      reject(`Malformed demo asset digest: ${record}`));
    const extraRecord = path.join(digestsDir, digestRecordPath(asset, alternateHash));
    fs.writeFileSync(extraRecord, `${alternateHash}\n`, { flag: 'wx' });
    try {
      await reject(`Multiple demo asset digests: ${asset}`);
    } finally { fs.unlinkSync(extraRecord); }
    fs.unlinkSync(digest);
    try {
      await reject(`Missing demo asset digest: ${asset}`);
      const retiredRecord = path.join(digestsDir, `${asset}.sha256`);
      fs.writeFileSync(retiredRecord, original, { flag: 'wx' });
      try {
        await reject(`Unexpected demo digest file: ${asset}.sha256`);
      } finally { fs.unlinkSync(retiredRecord); }
    } finally { fs.writeFileSync(digest, original); }
  }
  console.log('PASS  missing, stray, malformed, multi-line and tampered digest files fail closed at startup');
}

function copyDemoSourceTree(destination) {
  const approved = loadApprovedAssets(path.join(ROOT, DIGESTS_REL));
  const files = [
    'server.js', 'package.json', 'package-lock.json', 'scripts/demo-server.js',
    ...ASSET_FILES,
    ...ASSET_FILES.map(name => `${DIGESTS_REL}/${digestRecordPath(name, approved.get(name))}`),
  ];
  for (const name of files) {
    const target = path.join(destination, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(ROOT, name), target);
  }
}

function cleanGitEnv() {
  const env = { ...process.env };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) delete env[key];
  return env;
}

function runDemoDigests(root, args, extraDeps = {}) {
  const lines = [];
  const code = DemoDigests.main(args, { root, ...extraDeps }, line => lines.push(line));
  return { code, out: lines.join('\n') };
}

function checkDigestScriptAndGitMerges() {
  assert.ok(!fs.existsSync(path.join(ROOT, 'scripts/demo-asset-digests.json')),
    'retired single-file scripts/demo-asset-digests.json must not exist');
  for (const file of fs.readdirSync(path.join(ROOT, '.github/workflows'))) {
    const body = fs.readFileSync(path.join(ROOT, '.github/workflows', file), 'utf8');
    assert.doesNotMatch(body, /demo-asset-digests\.js.*--write/, `${file} must never auto-write demo digests`);
  }
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'), /demo-asset-digests\.js.*--write/);

  const repoCheck = runDemoDigests(ROOT, ['--check']);
  assert.equal(repoCheck.code, 0, repoCheck.out);
  const approved = loadApprovedAssets(path.join(ROOT, DIGESTS_REL));
  for (const name of ASSET_FILES) {
    const hash = approved.get(name);
    const record = digestRecordPath(name, hash);
    const raw = fs.readFileSync(path.join(ROOT, DIGESTS_REL, record), 'utf8').replaceAll('\r\n', '\n');
    assert.match(raw, /^[0-9a-f]{64}\n$/, `${record} must hold one whole-file SHA-256`);
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-demo-digests-'));
  try {
    const tree = path.join(tmp, 'repo');
    fs.mkdirSync(tree);
    copyDemoSourceTree(tree);
    // These copies stand in for the trusted main history in the invented repository.
    for (const name of ['demo-asset-digests', 'package-demo', 'js-scan', 'privacy-guard']) {
      fs.copyFileSync(path.join(ROOT, 'scripts', name + '.js'), path.join(tree, 'scripts', name + '.js'));
    }
    const gitEnv = cleanGitEnv();
    const git = (...args) => spawnSync('git', [
      '-c', 'core.hooksPath=/dev/null', '-c', 'core.autocrlf=false',
      '-c', 'user.name=invented', '-c', 'user.email=invented@example.invalid',
      '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main',
      ...args,
    ], { cwd: tree, env: gitEnv, encoding: 'utf8' });
    const preflight = (main, head, expected, cwd = tree) => {
      const rev = ref => {
        const result = spawnSync('git', ['rev-parse', ref], { cwd, env: gitEnv, encoding: 'utf8' });
        assert.equal(result.status, 0);
        return result.stdout.trim();
      };
      const args = [path.join(ROOT, 'scripts/demo-digest-preflight.js'), rev(main), rev(head)];
      const result = spawnSync(process.execPath, args,
        { cwd, env: gitEnv, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stdout || String(result.error));
      assert.match(result.stdout, expected);
    };
    assert.equal(git('init', '-q').status, 0);
    assert.equal(git('add', '-A').status, 0);
    assert.equal(git('commit', '-q', '-m', 'base').status, 0);

    // 1. Unapproved edit fails --check and packageDemo without writing; privacy hit blocks --write.
    const displayPath = path.join(tree, 'public/display-name.js');
    const displayBefore = fs.readFileSync(displayPath, 'utf8');
    const digestBefore = fs.readFileSync(path.join(tree, DIGESTS_REL, 'public/display-name.js.sha256'), 'utf8');
    const canary = 'invented privacy canary';
    fs.writeFileSync(displayPath, displayBefore + `\nconst demoCheckNote = ${JSON.stringify(canary)};\n`);
    const unapprovedCheck = runDemoDigests(tree, ['--check']);
    assert.equal(unapprovedCheck.code, 1, 'unapproved edit must fail --check');
    assert.match(unapprovedCheck.out, /CHANGED {2}public\/display-name\.js/);
    assert.match(unapprovedCheck.out, /Fix: node scripts\/catch-up-records\.js/, 'a stale record names the one fix command');
    const unapprovedHead = git('stash', 'create');
    assert.equal(unapprovedHead.status, 0);
    preflight('main', unapprovedHead.stdout.trim(), /::warning::.*PR head already fails/);
    assert.equal(fs.readFileSync(path.join(tree, DIGESTS_REL, 'public/display-name.js.sha256'), 'utf8'),
      digestBefore, '--check must not write');
    assert.throws(() => packageDemo(path.join(tmp, 'pkg-unapproved'), tree),
      { message: 'Unexpected demo asset contents: public/display-name.js' });
    const blockedFingerprints = [...HOUSEHOLD_FINGERPRINTS,
      { len: canary.length, cls: 'alphaspace', sha256: fingerprintOf(canary) }];
    assert.throws(() => runDemoDigests(tree, ['--write'], { fingerprints: blockedFingerprints }),
      { message: 'Demo asset rejected by privacy guard: public/display-name.js' });
    assert.equal(fs.readFileSync(path.join(tree, DIGESTS_REL, 'public/display-name.js.sha256'), 'utf8'),
      digestBefore, 'privacy failure must leave digest files untouched');
    fs.writeFileSync(displayPath, displayBefore);

    // 2. Two PRs touching different demo assets merge cleanly and pass --check and packageDemo.
    assert.equal(git('checkout', '-q', '-b', 'diff-a', 'main').status, 0);
    fs.writeFileSync(displayPath, displayBefore + '\nconst demoBranchA = 1;\n');
    const writeA = runDemoDigests(tree, ['--write']);
    assert.equal(writeA.code, 0, writeA.out);
    assert.match(writeA.out, /CHANGED {2}public\/display-name\.js/);
    assert.match(writeA.out, /Wrote 1 file under scripts\/demo-asset-digests\/: public\/display-name\.js\./);
    assert.equal(git('add', '-A').status, 0);
    assert.equal(git('commit', '-q', '-m', 'diff-a').status, 0);

    assert.equal(git('checkout', '-q', '-b', 'diff-b', 'main').status, 0);
    const cssPath = path.join(tree, 'public/atlas-toolbar.css');
    fs.writeFileSync(cssPath, fs.readFileSync(cssPath, 'utf8') + '\n.demo-branch-b { opacity: 1; }\n');
    const writeB = runDemoDigests(tree, ['--write']);
    assert.equal(writeB.code, 0, writeB.out);
    assert.match(writeB.out, /CHANGED {2}public\/atlas-toolbar\.css/);
    assert.match(writeB.out, /Wrote 1 file under scripts\/demo-asset-digests\/: public\/atlas-toolbar\.css\./);
    assert.equal(git('add', '-A').status, 0);
    assert.equal(git('commit', '-q', '-m', 'diff-b').status, 0);

    assert.equal(git('checkout', '-q', 'diff-a').status, 0);
    preflight('diff-a', 'diff-b', /::notice::.*Head and combined tree [0-9a-f]{40} pass/);
    const mergeDiff = git('merge', '-q', '--no-edit', 'diff-b');
    assert.equal(mergeDiff.status, 0, 'different demo assets must merge cleanly: ' + mergeDiff.stderr);
    assert.equal(runDemoDigests(tree, ['--check']).code, 0);
    packageDemo(path.join(tmp, 'pkg-diff-merged'), tree);

    // Negative control: the retired single-file JSON manifest conflicts when two PRs edit adjacent assets.
    const control = path.join(tmp, 'old-manifest');
    fs.mkdirSync(control);
    const gitOld = (...args) => spawnSync('git', [
      '-c', 'core.hooksPath=/dev/null', '-c', 'core.autocrlf=false',
      '-c', 'user.name=invented', '-c', 'user.email=invented@example.invalid',
      '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main',
      ...args,
    ], { cwd: control, env: gitEnv, encoding: 'utf8' });
    const writeSingleManifest = (cardHash, forecastHash) => {
      fs.writeFileSync(path.join(control, 'demo-asset-digests.json'), JSON.stringify({
        'public/forecast-card-period.js': cardHash,
        'public/forecast.js': forecastHash,
      }, null, 2) + '\n');
    };
    assert.equal(gitOld('init', '-q').status, 0);
    writeSingleManifest('1'.repeat(64), '2'.repeat(64));
    assert.equal(gitOld('add', '-A').status, 0);
    assert.equal(gitOld('commit', '-q', '-m', 'base').status, 0);
    assert.equal(gitOld('checkout', '-q', '-b', 'a').status, 0);
    writeSingleManifest('a'.repeat(64), '2'.repeat(64));
    assert.equal(gitOld('add', '-A').status, 0);
    assert.equal(gitOld('commit', '-q', '-m', 'a').status, 0);
    assert.equal(gitOld('checkout', '-q', '-b', 'b', 'main').status, 0);
    writeSingleManifest('1'.repeat(64), 'b'.repeat(64));
    assert.equal(gitOld('add', '-A').status, 0);
    assert.equal(gitOld('commit', '-q', '-m', 'b').status, 0);
    assert.equal(gitOld('checkout', '-q', 'a').status, 0);
    const oldMerge = gitOld('merge', '-q', '--no-edit', 'b');
    assert.notEqual(oldMerge.status, 0, 'control: old single-file manifest conflicts on adjacent asset edits');
    assert.equal(gitOld('diff', '--name-only', '--diff-filter=U').stdout.trim(), 'demo-asset-digests.json');
    preflight('a', 'b', /::warning::.*Git merge conflict/, control);

    // 3. Both approvals survive a conflict-free Git merge. Whole-file approval
    // must still refuse the combined asset until it has been reviewed.
    const insertBefore = (text, lineNumber) => {
      const lines = text.split('\n');
      lines.splice(lineNumber - 1, 0, '  ');
      return lines.join('\n');
    };
    const digestsDir = path.join(tree, DIGESTS_REL);
    for (const [asset, lineA, lineB] of [
      ['public/forecast.js', 601, 8101],
    ]) {
      assert.equal(git('checkout', '-q', 'main').status, 0);
      const branchName = path.basename(asset, '.js');
      const assetPath = path.join(tree, asset);
      const records = () => fs.readdirSync(path.join(digestsDir, asset)).sort();
      const recordPath = hash => path.join(digestsDir, digestRecordPath(asset, hash));
      const approvedHash = () => loadApprovedAssets(digestsDir).get(asset);
      const base = fs.readFileSync(assetPath, 'utf8').replaceAll('\r\n', '\n');
      assert.ok(base.split('\n').length >= lineB + 100, `${asset} must span both reviewer edit sites`);

      const parentHashes = [];
      for (const [suffix, line] of [['a', lineA], ['b', lineB]]) {
        const branch = `same-${branchName}-${suffix}`;
        assert.equal(git('checkout', '-q', '-b', branch, 'main').status, 0);
        fs.writeFileSync(assetPath, insertBefore(base, line));
        assert.equal(runDemoDigests(tree, ['--check']).code, 1);
        const write = runDemoDigests(tree, ['--write']);
        assert.equal(write.code, 0, write.out);
        assert.ok(write.out.includes(`CHANGED  ${asset} `), write.out);
        assert.equal(runDemoDigests(tree, ['--check']).code, 0);
        parentHashes.push(approvedHash());
        assert.equal(git('add', '-A').status, 0);
        assert.equal(git('commit', '-q', '-m', branch).status, 0);
      }

      assert.equal(git('checkout', '-q', `same-${branchName}-a`).status, 0);
      if (asset === 'public/forecast.js') {
        preflight(`same-${branchName}-a`, `same-${branchName}-b`,
          /::warning::.*Head passes\. Combined tree [0-9a-f]{40} has stale or missing approvals/);
        assert.deepEqual(records(), [parentHashes[0] + '.sha256'], 'preflight preserves the original head approval');
        assert.equal(git('status', '--porcelain').stdout, '', 'preflight leaves the source checkout untouched');
      }
      const merge = git('merge', '-q', '--no-edit', `same-${branchName}-b`);
      assert.equal(merge.status, 0, 'same-asset digest records must merge cleanly: ' + merge.stderr);
      assert.equal(git('diff', '--name-only', '--diff-filter=U').stdout.trim(), '');
      assert.equal(fs.readFileSync(assetPath, 'utf8'), insertBefore(insertBefore(base, lineB), lineA));
      const parentRecords = parentHashes.map(hash => `${hash}.sha256`).sort();
      assert.deepEqual(records(), parentRecords);
      assert.equal(runDemoDigests(tree, ['--check']).code, 1);
      assert.deepEqual(records(), parentRecords, '--check must leave both records untouched');
      assert.throws(() => packageDemo(path.join(tmp, `pkg-duplicate-${branchName}`), tree),
        { message: `Multiple demo asset digests: ${asset}` });

      // Keeping either parent hash still cannot approve the combined bytes.
      const combinedPrepared = prepareAsset(asset, fs.readFileSync(assetPath), fixture);
      const combinedHash = createHash('sha256').update(combinedPrepared).digest('hex');
      for (const hash of parentHashes) {
        assert.notEqual(combinedHash, hash);
        fs.unlinkSync(recordPath(hash));
        const staleCheck = runDemoDigests(tree, ['--check']);
        assert.equal(staleCheck.code, 1, `combined ${asset} must fail --check against either parent digest`);
        assert.ok(staleCheck.out.includes(`CHANGED  ${asset} `), staleCheck.out);
        assert.throws(() => packageDemo(path.join(tmp, 'pkg-kept-side-' + randomUUID()), tree),
          { message: `Unexpected demo asset contents: ${asset}` });
        fs.writeFileSync(recordPath(hash), `${hash}\n`, { flag: 'wx' });
      }

      // A canary blocks the writer before it removes either approval.
      const combinedSource = fs.readFileSync(assetPath, 'utf8');
      fs.writeFileSync(assetPath, combinedSource + `\nconst demoMergeNote = ${JSON.stringify(canary)};\n`);
      assert.throws(() => runDemoDigests(tree, ['--write'], { fingerprints: blockedFingerprints }),
        { message: `Demo asset rejected by privacy guard: ${asset}` });
      assert.deepEqual(records(), parentRecords);
      fs.writeFileSync(assetPath, combinedSource);

      const writeCombined = runDemoDigests(tree, ['--write']);
      assert.equal(writeCombined.code, 0, writeCombined.out);
      assert.ok(writeCombined.out.includes(`CHANGED  ${asset} `), writeCombined.out);
      assert.ok(writeCombined.out.includes(`Wrote 3 files under ${DIGESTS_REL}/: ${asset}.`), writeCombined.out);
      assert.deepEqual(records(), [`${combinedHash}.sha256`]);
      assert.equal(fs.readFileSync(recordPath(combinedHash), 'utf8'), combinedHash + '\n');
      assert.equal(runDemoDigests(tree, ['--check']).code, 0);
      const reapprovedPackage = path.join(tmp, `pkg-reapproved-${branchName}`);
      packageDemo(reapprovedPackage, tree);
      assert.deepEqual(fs.readFileSync(path.join(reapprovedPackage, asset)), combinedPrepared);

      // Even with the correct approval present an extra record is refused.
      const [parentHash] = parentHashes;
      fs.writeFileSync(recordPath(parentHash), `${parentHash}\n`, { flag: 'wx' });
      assert.equal(runDemoDigests(tree, ['--check']).code, 1);
      assert.throws(() => packageDemo(path.join(tmp, `pkg-valid-and-extra-${branchName}`), tree),
        { message: `Multiple demo asset digests: ${asset}` });
      assert.equal(runDemoDigests(tree, ['--write']).code, 0);
      assert.deepEqual(records(), [`${combinedHash}.sha256`]);

      fs.unlinkSync(recordPath(combinedHash));
      assert.equal(runDemoDigests(tree, ['--check']).code, 1);
      assert.throws(() => packageDemo(path.join(tmp, `pkg-missing-${branchName}`), tree),
        { message: `Missing demo asset digest: ${asset}` });
      fs.writeFileSync(recordPath(combinedHash), `${parentHash}\n`, { flag: 'wx' });
      assert.throws(() => runDemoDigests(tree, ['--check']), /Malformed demo asset digest/);
      assert.throws(() => packageDemo(path.join(tmp, `pkg-mismatched-${branchName}`), tree), /Malformed demo asset digest/);

      fs.writeFileSync(recordPath(combinedHash), combinedHash + '\n');
      assert.equal(git('add', '-A').status, 0);
      assert.equal(git('commit', '-q', '-m', `approve merged ${branchName} fixture`).status, 0);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log('PASS  per-asset whole-file digests merge cleanly across assets and require explicit re-approval for a combined asset');
}

async function main() {
  checkDigestScriptAndGitMerges();
  const { directory, clean } = demoPackage();
  try {
    await checkLosslessAssetProtection(directory);
    await checkDigestDirectoryFailClosed(directory);
    await checkDemo(directory);
  } finally { clean(); }

  // Real composition, isolated with invented test login values. No request
  // in this test authenticates or reads canonical household data.
  const password = randomUUID();
  const sessionSecret = randomUUID();
  const production = launch({ ATLAS_DEMO: 'true', SITE_PASSWORD: password, SESSION_SECRET: sessionSecret }, preload);
  try {
    const base = await production.ready;
    const headers = { 'X-Atlas-Demo': '1', ATLAS_DEMO: '1',
      Cookie: 'ATLAS_DEMO=1; atlas_demo=1; demo=1; hfd_session=invented-invalid' };
    const query = '?ATLAS_DEMO=1&atlas_demo=1&demo=1';
    let r = await fetch(base + '/' + query, { headers, redirect: 'manual' });
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('location'), '/login');
    r = await fetch(base + '/data.json' + query, { headers, redirect: 'manual' });
    assert.equal(r.status, 401);
    assert.doesNotMatch(await r.text(), /stack-card-summary|Synthetic Budget surface/);
    r = await fetch(base + '/login' + query, { headers });
    assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
    const login = await r.text();
    assert.match(login, /Password/);
    assert.doesNotMatch(login, /made-up numbers/);
    console.log('PASS  an inexact startup flag and request query, headers and cookies leave production gated');
  } finally { await production.stop(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
