'use strict';
/* A long suite split into parts (test/lib/suite-parts.js) still runs every
 * case exactly once, and a split that would drop a case cannot turn green.
 * `node test/test-suite-parts.js`
 *
 * Failure this guards: the G1 figures-coverage cases now run as seven part
 * files, and the Savings consumer contract cases as five, so the standard
 * shards can run them at once. If a case were assigned
 * to no part, to two parts, or a part file were left out of the manifest, a
 * protected check would silently stop running. Synthetic cases modules prove
 * the helper fails closed; the real assignment is read in list mode (no
 * figures are built) and checked against the part files and the manifest.
 * Suites with their own list of cases are split by test/lib/case-share.js.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { suites, SHARD_SECONDS } = require('./test');

const HELPER = path.join(__dirname, 'lib/suite-parts.js');
let checks = 0;
let failures = 0;
function check(label, fn) {
  checks++;
  try { fn(); console.log(`  PASS  ${label}`); } catch (error) {
    failures++;
    console.log(`  FAIL  ${label}  — ${error.message}`);
  }
}

// Run a snippet in a fresh process, so each run gets its own helper state.
function run(code, cwd = __dirname) {
  const result = spawnSync(process.execPath, ['-e', code], { cwd, encoding: 'utf8', timeout: 60000 });
  return { status: result.status, out: result.stdout, err: result.stderr };
}

console.log('=== suite parts: every case in exactly one part, fail closed ===');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-suite-parts-'));
try {
  // A synthetic cases module: each case appends its name to a log file.
  const casesModule = (assignment, names) => {
    const file = path.join(dir, `cases-${Math.random().toString(36).slice(2)}.js`);
    fs.writeFileSync(file, [
      `const fs = require('fs');`,
      `const test = require(${JSON.stringify(HELPER)}).testFor('synthetic', 3, ${JSON.stringify(assignment)});`,
      ...names.map(name => `test(${JSON.stringify(name)}, () => { fs.appendFileSync(process.env.LOG, ${JSON.stringify(name)} + '\\n'); });`),
    ].join('\n'));
    return file;
  };
  const partRun = (file, part) => {
    const log = path.join(dir, `log-${part}-${Math.random().toString(36).slice(2)}`);
    fs.writeFileSync(log, '');
    const code = `process.env.LOG = ${JSON.stringify(log)};
      const p = require(${JSON.stringify(HELPER)}); p.select('synthetic', ${JSON.stringify(part)});
      require(${JSON.stringify(file)}); p.verify();`;
    const result = run(code);
    return { ...result, ran: fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) };
  };
  const good = { a: 1, b: 2, c: 3, d: 1 };

  check('each part runs exactly its own cases; together they run every case once', () => {
    const file = casesModule(good, ['a', 'b', 'c', 'd']);
    const ran = [1, 2, 3].map(part => partRun(file, part));
    for (const r of ran) assert.strictEqual(r.status, 0, r.err);
    assert.deepStrictEqual(ran.map(r => r.ran), [['a', 'd'], ['b'], ['c']]);
    assert.deepStrictEqual(ran.flatMap(r => r.ran).sort(), ['a', 'b', 'c', 'd']);
  });

  check('a case assigned to no part fails every part before any case runs', () => {
    const file = casesModule(good, ['a', 'b', 'c', 'd', 'new case']);
    for (const part of [1, 2, 3]) {
      const r = partRun(file, part);
      assert.notStrictEqual(r.status, 0);
      assert.match(r.err, /case is assigned to no part: new case/);
      assert.deepStrictEqual(r.ran, []);
    }
  });

  check('an assigned case that is never registered fails the part', () => {
    const r = partRun(casesModule(good, ['a', 'b', 'c']), 2);
    assert.notStrictEqual(r.status, 0);
    assert.match(r.err, /assigned case never registered: d/);
  });

  check('a case registered twice fails the part', () => {
    const r = partRun(casesModule(good, ['a', 'b', 'c', 'd', 'a']), 3);
    assert.notStrictEqual(r.status, 0);
    assert.match(r.err, /registered twice/);
  });

  check('a part with no case, an out-of-range part, or no selected part is refused', () => {
    const empty = partRun(casesModule({ a: 1, b: 1, c: 2 }, ['a', 'b', 'c']), 1);
    assert.notStrictEqual(empty.status, 0);
    assert.match(empty.err, /part 3 has no case/);
    const outOfRange = partRun(casesModule(good, ['a', 'b', 'c', 'd']), 4);
    assert.notStrictEqual(outOfRange.status, 0);
    assert.match(outOfRange.err, /invalid part count/);
    const badPart = run(`const p = require(${JSON.stringify(HELPER)}); p.select('synthetic', 1);
      require(${JSON.stringify(casesModule({ a: 1, b: 2, c: 9 }, ['a', 'b', 'c']))});`);
    assert.notStrictEqual(badPart.status, 0);
    assert.match(badPart.err, /invalid part for case: c/);
    const direct = run(`require(${JSON.stringify(casesModule(good, ['a']))});`);
    assert.notStrictEqual(direct.status, 0);
    assert.match(direct.err, /run only through their part files/);
  });
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

check('the real figures-coverage split: every case in one part, every part file registered', () => {
  const listed = run(`const p = require('./lib/suite-parts'); p.select('figures-coverage', 'list');
    require('./lib/figures-coverage-cases.js'); process.stdout.write(JSON.stringify(p.verify()));`);
  assert.strictEqual(listed.status, 0, listed.err);
  const { parts, registered, assignment } = JSON.parse(listed.out);
  assert.deepStrictEqual([...registered].sort(), Object.keys(assignment).sort(), 'assignment is exactly the registered cases');
  assert.ok(registered.length >= 22, 'no case was lost from the cases module');
  const manifest = suites.map(([, file]) => file);
  const partFiles = fs.readdirSync(__dirname).filter(file => /^test-figures-coverage-part-\d+\.js$/.test(file)).sort();
  assert.deepStrictEqual(partFiles, Array.from({ length: parts }, (_, i) => `test-figures-coverage-part-${i + 1}.js`));
  for (let part = 1; part <= parts; part++) {
    const file = `test-figures-coverage-part-${part}.js`;
    assert.ok(manifest.includes(file), `${file} is in the npm test manifest`);
    assert.ok(Object.values(assignment).includes(part), `part ${part} has a case`);
    assert.ok(SHARD_SECONDS[file] > 20, `${file} has its seconds in SHARD_SECONDS (test/test.js)`);
    assert.strictEqual(fs.readFileSync(path.join(__dirname, file), 'utf8'), [
      `'use strict';`,
      `// Part ${part} of the G1 figures-check coverage cases (test/lib/figures-coverage-cases.js).`,
      `const parts = require('./lib/suite-parts');`,
      `parts.select('figures-coverage', ${part});`,
      `require('./lib/figures-coverage-cases.js');`,
      `parts.verify();`, ''].join('\n'), `${file} selects only its own part and verifies the split`);
  }
  assert.ok(!fs.existsSync(path.join(__dirname, 'test-figures-coverage.js')), 'no unsplit copy runs the cases twice');
});

check('the real Savings consumer contract split: every case in one part, every part file registered, the pinned file runs only through them', () => {
  const listed = run(`const p = require('./lib/suite-parts'); p.select('savings-consumer-contract', 'list');
    require('./test-savings-consumer-contract.js'); process.stdout.write(JSON.stringify(p.verify()));`);
  assert.strictEqual(listed.status, 0, listed.err);
  const { parts, registered, assignment } = JSON.parse(listed.out);
  assert.deepStrictEqual([...registered].sort(), Object.keys(assignment).sort(), 'assignment is exactly the registered cases');
  assert.ok(registered.length >= 13, 'no case was lost from the contract file');
  const manifest = suites.map(([, file]) => file);
  const partFiles = fs.readdirSync(__dirname).filter(file => /^test-savings-consumer-contract-part-\d+\.js$/.test(file)).sort();
  assert.deepStrictEqual(partFiles, Array.from({ length: parts }, (_, i) => `test-savings-consumer-contract-part-${i + 1}.js`));
  for (let part = 1; part <= parts; part++) {
    const file = `test-savings-consumer-contract-part-${part}.js`;
    assert.ok(manifest.includes(file), `${file} is in the npm test manifest`);
    assert.ok(Object.values(assignment).includes(part), `part ${part} has a case`);
    assert.strictEqual(fs.readFileSync(path.join(__dirname, file), 'utf8'), [
      `'use strict';`,
      `// Part ${part} of the Savings consumer contract cases (test/test-savings-consumer-contract.js).`,
      `const parts = require('./lib/suite-parts');`,
      `parts.select('savings-consumer-contract', ${part});`,
      `require('./test-savings-consumer-contract.js');`,
      `parts.verify();`, ''].join('\n'), `${file} selects only its own part and verifies the split`);
  }
  // The contract file keeps its pinned path, so it is the cases module itself:
  // it is not a manifest row (the parts run it), and run directly it refuses.
  assert.ok(!manifest.includes('test-savings-consumer-contract.js'), 'the cases are not run a second time unsplit');
  const direct = run(`require('./test-savings-consumer-contract.js');`);
  assert.notStrictEqual(direct.status, 0);
  assert.match(direct.err, /run only through their part files/);
});

// The suites that go through their own list of cases (test/lib/case-share.js): the split is computed there, and proved here on the real lists.
const SHARE = path.join(__dirname, 'lib/case-share.js');
const SHARED = { 'close-waits-for-known-purchase': 3, 'late-purchase-finished-period': 3, 'late-purchase-new-server': 2, 'one-payment-one-job': 2, 'page-waits-for-saved-periods': 3, 'second-pay-late-or-in-parts': 2,
  'settlement-evidence-confirmation': 2, 'saved-period-keeps-figures': 3 };
// They were divided because they are long: without its seconds a part starts last and its shard ends late.
const timed = file => assert.ok(SHARD_SECONDS[file] > 20, `${file} has its seconds in SHARD_SECONDS (test/test.js)`);
check('case share: the parts run every case once, a new case joins one part, and what could lose a case is red', () => {
  const cases = n => JSON.stringify(Array.from({ length: n }, (_, i) => ['case ' + i]));
  const share = (part, parts, n, before = '') => run(`const s = require(${JSON.stringify(SHARE)}); ${part ? `s.select(${JSON.stringify(part)}, ${parts});` : ''} ${before}
    process.stdout.write(JSON.stringify(s.share(${cases(n)}).map(row => row[0])));`);
  for (const n of [3, 7, 8, 9]) {
    const ran = [1, 2, 3].map(part => { const r = share(part, 3, n); assert.strictEqual(r.status, 0, r.err); return JSON.parse(r.out); });
    assert.deepStrictEqual(ran.flat().sort(), JSON.parse(cases(n)).map(row => row[0]).sort(), n + ' cases');
    assert.ok(Math.max(...ran.map(r => r.length)) - Math.min(...ran.map(r => r.length)) <= 1, 'even parts');
  }
  assert.strictEqual(JSON.parse(share(null, 0, 5).out).length, 5, 'loaded by itself a suite runs every case');
  const silent = run(`require(${JSON.stringify(SHARE)}).select(1, 2); process.exit(0);`);
  assert.strictEqual(silent.status, 1, 'a suite that never asks would run everything in every part');
  assert.match(silent.err, /never asked/);
  for (const [r, why] of [[share(1, 3, 2), /a part would have no case/], [share(1, 2, 4, 's.share([[1], [2]]);'), /handed over twice/],
    [share(3, 2, 4), /invalid case share/], [share(0.5, 2, 4), /invalid case share/], [share(1, 1, 4), /invalid case share/], [share(1, 2, 4, 's.select(2, 2);'), /already selected/]]) {
    assert.notStrictEqual(r.status, 0);
    assert.match(r.err, why);
  }
});
check('case share for a node:test suite: every test(...) is a case, its options and helpers stay, and what could lose a case is red', () => {
  const suite = (part, n) => run(`const s = require(${JSON.stringify(SHARE)}); s.select(${JSON.stringify(part)}, 2); const test = s.nodeTest(require('node:test'));
    if (typeof test.mock !== 'object') throw new Error('helpers are gone');
    for (let i = 0; i < ${n}; i++) test('case ' + i, { timeout: 5000 }, () => { require('node:fs').writeSync(2, 'ran ' + i + ';'); });`);
  const ran = [1, 2].map(part => { const r = suite(part, 5); assert.strictEqual(r.status, 0, r.err); return r.err.match(/ran \d/g); });
  assert.deepStrictEqual(ran, [['ran 0', 'ran 2', 'ran 4'], ['ran 1', 'ran 3']]);
  const listed = suite('list', 5);
  assert.strictEqual(listed.err, '', 'listing runs nothing');
  assert.strictEqual(JSON.parse(listed.out).all.length, 5);
  const none = suite(2, 1);
  assert.strictEqual(none.status, 1);
  assert.match(none.err, /a part would have no case/);
});
for (const [name, parts] of Object.entries(SHARED)) check(`the real ${name} split: every case in one part, every part file registered, the cases file runs only through them`, () => {
  const manifest = suites.map(([, file]) => file);
  const partFiles = fs.readdirSync(__dirname).filter(file => file.startsWith(`test-${name}-part-`)).sort();
  assert.deepStrictEqual(partFiles, Array.from({ length: parts }, (_, i) => `test-${name}-part-${i + 1}.js`));
  for (const [i, file] of partFiles.entries()) {
    assert.ok(manifest.includes(file), `${file} is in the npm test manifest`);
    timed(file);
    assert.strictEqual(fs.readFileSync(path.join(__dirname, file), 'utf8'), [
      `'use strict';`,
      `// Part ${i + 1} of ${parts} of test/test-${name}.js (test/lib/case-share.js).`,
      `require('./lib/case-share').select(${i + 1}, ${parts});`,
      `require('./test-${name}.js');`, ''].join('\n'), `${file} selects only its own part`);
  }
  assert.ok(!manifest.includes(`test-${name}.js`), 'the cases are not run a second time unsplit');
  const listed = run(`require('./lib/case-share').select('list', ${parts}); require('./test-${name}.js');`);
  assert.strictEqual(listed.status, 0, listed.err);
  const { all, parts: shares } = JSON.parse(listed.out);
  assert.ok(all.length >= parts);
  if (name === 'saved-period-keeps-figures') assert.ok(all.length >= 8, 'no original saved-period case was lost');
  assert.deepStrictEqual(shares.flat().sort(), [...all].sort(), 'together the parts run exactly the cases of the suite');
});
check('every suite split by case share is proved above', () => {
  const split = fs.readdirSync(__dirname).filter(file => file.endsWith('.js') && /require\('\.\/lib\/case-share'\)\.select\(\d/.test(fs.readFileSync(path.join(__dirname, file), 'utf8')))
    .map(file => file.replace(/^test-|-part-\d+\.js$/g, ''));
  assert.deepStrictEqual([...new Set(split)].sort(), Object.keys(SHARED).sort());
});

console.log(`\n${checks - failures}/${checks} suite-part checks passed.`);
process.exitCode = failures ? 1 : 0;
