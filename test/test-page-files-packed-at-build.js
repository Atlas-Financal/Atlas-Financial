'use strict';
/* The build step (scripts/minify-public.js) leaves the static page files packed at Brotli's best level, and the server
 * takes them from there after a start instead of packing them again.
 *
 * Failure this detects: a start that still packs what the build packed (seconds of the host's half processor, in front
 * of the first answers), a packed file used for other bytes than it was made from, a missing, damaged, half-written or
 * foreign store that gives a wrong or failed answer, any byte or header of a page file that differs from what a server
 * without the store sends, packed files that git or the web can see, and a build that stops or goes on wrongly because
 * of them. Release decision: any failure blocks the merge. Page code and invented bodies only.
 */
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const express = require('express');

const repo = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-packed-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const env = { PATH: path.dirname(process.execPath) + path.delimiter + process.env.PATH, SystemRoot: process.env.SystemRoot };
const STATIC = /\.(?:js|css|html|svg|webmanifest)$/;
const best = body => zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length } });

// A scratch checkout holds the page files and scripts; `bare` is the same folder without a git directory.
const root = path.join(tmp, 'checkout'), bare = path.join(tmp, 'bare');
const at = (...parts) => path.join(root, ...parts);
const STORE = at('.git', 'atlas-public-packed');
const git = (...args) => execFileSync('git', ['-c', 'user.name=Atlas Fixture', '-c', 'user.email=atlas-fixture@example.test',
  '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: root, env, encoding: 'utf8' }).trim();
fs.cpSync(path.join(repo, 'scripts'), at('scripts'), { recursive: true });
fs.mkdirSync(at('public'));
for (const e of fs.readdirSync(path.join(repo, 'public'), { withFileTypes: true })) {
  if (e.isFile() && STATIC.test(e.name)) fs.copyFileSync(path.join(repo, 'public', e.name), at('public', e.name));
}
git('init', '--quiet');
git('add', '--', 'public', 'scripts');
git('commit', '--quiet', '-m', 'Invented release');
const modules = path.dirname(path.dirname(require.resolve('esbuild/package.json')));
fs.symlinkSync(modules, at('node_modules'), 'junction');
const build = ({ dir = root, args = [], extra = {} } = {}) => spawnSync(process.execPath, [path.join(dir, 'scripts', 'minify-public.js'), ...args],
  { cwd: dir, env: { ...env, ...extra }, encoding: 'utf8' });

// Counts what is packed at the best level in this process: the work the build is to take away from a start.
const compress = zlib.brotliCompress;
let packings = 0;
zlib.brotliCompress = (body, options, done) => {
  if (options.params[zlib.constants.BROTLI_PARAM_QUALITY] === 11) packings++;
  return compress(body, options, done);
};
after(() => { zlib.brotliCompress = compress; });
const running = new Set();
const stop = server => new Promise(resolve => { running.delete(server); server.closeAllConnections(); server.close(resolve); });
after(() => Promise.all([...running].map(stop)));
// One start of a server on `dir`: its own copy of the module, so an empty cache, on the real middleware and page folder.
async function start(dir, pages = path.join(dir, 'public')) {
  const file = require.resolve(path.join(dir, 'scripts', 'response-compression.js'));
  delete require.cache[file];
  const Compression = require(file), app = express();
  app.use(Compression.compressAllowlisted);
  app.use(express.static(pages, { dotfiles: 'allow' }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  running.add(server);
  packings = 0;
  return {
    warm: () => Compression.warmStatic(pages),
    settled: async () => { while (Compression.staticCacheStatus().pending) await new Promise(r => setTimeout(r, 5)); },
    status: () => Compression.staticCacheStatus(),
    stop: () => stop(server),
    get: (name, coding = 'br, gzip') => new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: server.address().port, path: '/' + name, headers: { 'accept-encoding': coding } }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c)).on('error', reject)
          .on('end', () => { const { date, ...headers } = res.headers; resolve({ status: res.statusCode, headers, raw: Buffer.concat(chunks) }); });
      }).on('error', reject);
    }),
  };
}
const sha = body => crypto.createHash('sha256').update(body).digest('hex');
const packed = body => path.join(STORE, sha(body) + '.br');

test('after the build a start packs nothing, and sends byte for byte what a server without the store sends', async () => {
  const built = build();
  assert.equal(built.status, 0, built.stderr);
  assert.equal(built.stderr, '');
  assert.ok(fs.existsSync(at('.git', 'atlas-public-build.json')), 'the build list is left as before');
  assert.ok(git('status', '--porcelain', '--untracked-files=all', '--', 'public', 'scripts').split('\n').every(row => /^ ?M public\/[^/]+\.js$/.test(row)), 'git sees the rewritten scripts only');
  fs.cpSync(at('scripts'), path.join(bare, 'scripts'), { recursive: true });
  fs.cpSync(at('public'), path.join(bare, 'public'), { recursive: true, preserveTimestamps: true });

  const names = fs.readdirSync(at('public')).filter(name => fs.statSync(at('public', name)).size >= 1024);
  assert.ok(names.length > 20 && names.some(name => name.endsWith('.js')) && names.some(name => name.endsWith('.css')) && names.includes('index.html'));
  const before = await start(bare);
  assert.equal(await before.warm(), names.length);
  assert.equal(packings, names.length, 'without the store every file is packed at the start');
  const now = await start(root);
  assert.equal(await now.warm(), names.length, 'as many files are ready');
  assert.equal(packings, 0, 'nothing is packed at the start');
  assert.deepEqual(now.status(), before.status(), 'the same entries and bytes are held in memory');
  for (const name of names) {
    for (const coding of ['br, gzip', 'gzip', 'identity']) {
      const [was, is] = [await before.get(name, coding), await now.get(name, coding)];
      assert.deepEqual(is.headers, was.headers, name + ' ' + coding + ': the same headers');
      assert.ok(is.status === 200 && was.status === 200 && is.raw.equals(was.raw), name + ' ' + coding + ': the same bytes');
      if (coding !== 'br, gzip') continue;
      assert.equal(is.headers['content-encoding'], 'br');
      assert.ok(zlib.brotliDecompressSync(is.raw).equals(fs.readFileSync(at('public', name))), name + ': unpacks to the file');
    }
  }
  assert.equal(packings, 0, 'and nothing is packed later');
  const one = path.relative(root, packed(fs.readFileSync(at('public', 'styles.css')))).split(path.sep).join('/');
  assert.equal((await now.get(one)).status, 404, 'the store cannot be asked for');
  assert.equal((await now.get('../' + one)).status, 404);
  await Promise.all([before.stop(), now.stop()]);
});

test('a page file asked for before the start has read the store is not packed either', async () => {
  const server = await start(root), body = fs.readFileSync(at('public', 'forecast.js'));
  const first = await server.get('forecast.js');
  assert.ok(zlib.brotliDecompressSync(first.raw).equals(body) && first.raw.length > fs.statSync(packed(body)).size, 'the first answer is the fast level, as before');
  await server.settled();
  assert.ok((await server.get('forecast.js')).raw.equals(fs.readFileSync(packed(body))), 'the next is the packed file');
  assert.equal(packings, 0);
  await server.stop();
});

test('a store that is missing, damaged, half-written or foreign is not used: the server packs, and answers as before', async () => {
  const pages = path.join(tmp, 'pages'), name = 'styles.css';
  fs.mkdirSync(pages);
  const body = fs.readFileSync(at('public', name)), file = packed(body), good = fs.readFileSync(file), want = best(body);
  fs.writeFileSync(path.join(pages, name), body);
  assert.ok(good.equals(want), 'the build packs with the very settings of the server');
  const flipped = Buffer.from(good); flipped[good.length >> 1] ^= 1;
  const put = bytes => () => fs.writeFileSync(file, bytes);
  for (const [label, change, uses = 1] of [
    ['nothing changed', () => {}, 0],
    ['the file is missing', () => fs.rmSync(file)],
    ['an empty file', put('')],
    ['a file cut short', put(good.subarray(0, good.length >> 1))],
    ['a file short of its last byte', put(good.subarray(0, -1))],
    ['one bit changed', put(flipped)],
    ['something behind the packed bytes', put(Buffer.concat([good, Buffer.from('x')]))],
    ['the packed bytes twice', put(Buffer.concat([good, good]))],
    ['another page file\'s packed bytes', put(fs.readFileSync(packed(fs.readFileSync(at('public', 'app.js')))))],
    ['the page file with one letter changed, well packed', put(best(Buffer.from(String(body).replace('a', 'b'))))],
    ['the page file cut short, well packed', put(best(body.subarray(0, -1)))],
    ['bytes that unpack to far more than the page file', put(best(Buffer.alloc(1 << 22)))],
    ['a file as large as the page file', put(body)],
    ['a directory in its place', () => { fs.rmSync(file); fs.mkdirSync(file); }],
    ['no store', () => fs.rmSync(STORE, { recursive: true })],
    ['a file in place of the store', () => { fs.rmSync(STORE, { recursive: true }); fs.writeFileSync(STORE, ''); }],
  ]) {
    const kept = path.join(tmp, 'kept');
    fs.cpSync(STORE, kept, { recursive: true });
    change();
    const server = await start(root, pages);
    assert.equal(await server.warm(), 1, label);
    assert.equal(packings, uses, label + ': packed at the start or not');
    const answer = await server.get(name);
    assert.ok(answer.status === 200 && answer.headers['content-encoding'] === 'br' && answer.raw.equals(want), label + ': the same bytes as ever');
    await server.stop();
    fs.rmSync(STORE, { recursive: true, force: true });
    fs.renameSync(kept, STORE);
  }
  const changed = Buffer.from(String(body) + '\n/* changed after the build */\n');
  fs.writeFileSync(path.join(pages, name), changed);
  const server = await start(root, pages);
  assert.equal(await server.warm(), 1);
  assert.ok(packings === 1 && (await server.get(name)).raw.equals(best(changed)), 'a page file changed after the build is packed as it now is');
  await server.stop();
});

test('a build that cannot leave the packed files says so and goes on; a refused build leaves everything', () => {
  const kept = fs.readdirSync(STORE).sort(), list = fs.readFileSync(at('.git', 'atlas-public-build.json'));
  const app = fs.readFileSync(at('public', 'app.js'));
  git('checkout', '--quiet', '--', 'public');
  const source = fs.readFileSync(at('public', 'app.js'));

  fs.writeFileSync(at('public', 'zz-broken.js'), 'function (( {');
  const refused = build();
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /^minify-public: REFUSED: /);
  assert.ok(fs.readFileSync(at('public', 'app.js')).equals(source), 'nothing is rewritten');
  assert.deepEqual(fs.readdirSync(STORE).sort(), kept, 'nothing is packed or removed');
  fs.rmSync(at('public', 'zz-broken.js'));

  const elsewhere = build({ args: ['--out', path.join(tmp, 'elsewhere')] });
  assert.equal(elsewhere.status, 0, elsewhere.stderr);
  assert.deepEqual(fs.readdirSync(STORE).sort(), kept, 'a copy written elsewhere is not packed');

  fs.writeFileSync(at('.git', 'deny.js'), `const fs = require('fs'), write = fs.writeFileSync;
fs.writeFileSync = (name, ...rest) => { if (String(name).includes('atlas-public-packed')) throw Object.assign(new Error('invented'), { code: 'ENOSPC' }); return write(name, ...rest); };\n`);
  const full = build({ extra: { NODE_OPTIONS: '--require ./.git/deny.js' } });
  assert.equal(full.status, 0);
  assert.match(full.stderr, /^minify-public: the packed page files could not be left \(no space left\), so the server packs them after every start\r?\n$/);
  assert.ok(fs.readFileSync(at('public', 'app.js')).equals(app) && fs.readFileSync(at('.git', 'atlas-public-build.json')).equals(list), 'the scripts and the build list are the same all the same');
  assert.deepEqual(fs.readdirSync(STORE), [], 'no half file is left');

  fs.symlinkSync(modules, path.join(bare, 'node_modules'), 'junction');
  const folder = build({ dir: bare });
  assert.equal(folder.status, 0);
  assert.match(folder.stderr, /^minify-public: the packed page files could not be left \(ENOENT\), so the server packs them after every start\r?\n$/);
  assert.ok(!fs.existsSync(path.join(bare, '.git')), 'a folder that is no checkout does not get a git directory');

  fs.writeFileSync(path.join(STORE, 'a'.repeat(64) + '.br'), 'of an earlier build');
  assert.equal(build().stderr, '');
  assert.deepEqual(fs.readdirSync(STORE).sort(), kept, 'the next build leaves its own files, and only those');
});
