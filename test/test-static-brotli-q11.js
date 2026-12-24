'use strict';
/* Static page files are served at Brotli quality 11 (a content-addressed cache filled at server start and on first use,
 * node:zlib only; what the build step already packed is test-page-files-packed-at-build.js), everything else exactly as before.
 *
 * Failure this detects: a static body served from the cache that is not the encoding of the exact bytes being sent (a
 * stale or wrong script), the best level used for dynamic JSON, for a gzip or identity client, or for a path outside
 * the static allowlist, a missing Vary or a wrong Content-Length, the cache growing without bound, and a protected
 * route answering a signed-out visitor differently than before. Release decision: any failure blocks the merge.
 * Invented bodies and synthetic credentials only.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const express = require('express');
const Compression = require('../scripts/response-compression.js');

const ROOT = path.join(__dirname, '..');
const AE_BR = { 'accept-encoding': 'br, gzip' };
const status = () => Compression.staticCacheStatus();

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(err => (err ? reject(err) : resolve(p))); });
    s.on('error', reject);
  });
}
function request(port, { method = 'GET', path: p, headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, raw: Buffer.concat(chunks) }));
    });
    req.setTimeout(20000, () => req.destroy(new Error('request timed out')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
const decode = r => (r.headers['content-encoding'] === 'br' ? zlib.brotliDecompressSync(r.raw)
  : r.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(r.raw) : r.raw);
const varies = r => String(r.headers.vary || '').toLowerCase().includes('accept-encoding');
const at = (body, quality) => zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: quality, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length } });
async function settled() { for (let i = 0; i < 400 && status().pending > 0; i++) await new Promise(r => setTimeout(r, 25)); assert.equal(status().pending, 0, 'background fills finished'); }

// A realistic compressible body: enough varied text that quality 11 is clearly smaller than quality 4.
const lines = Array.from({ length: 1500 }, (_, i) => `function invented${i}(a, b) { return a * ${i % 17} + b - ${(i * 7) % 13}; } // note ${i % 29}`);
const SCRIPT_A = Buffer.from(lines.join('\n'));
const SCRIPT_B = Buffer.from(lines.map(l => l.replace('invented', 'changed')).join('\n'));
const JSON_BODY = Buffer.from(JSON.stringify({ rows: lines.map((l, i) => ({ i, l })) }));
assert.ok(at(SCRIPT_A, 11).length < at(SCRIPT_A, 4).length * 0.97, 'invented script: q11 is meaningfully smaller than q4');

let app, miniPort, miniServer, current = SCRIPT_A;
before(async () => {
  app = express();
  app.use(Compression.compressAllowlisted);
  app.get('/page.js', (_req, res) => res.type('js').send(current));
  app.get('/page.css', (_req, res) => res.type('css').send(current));
  app.get('/data.json', (_req, res) => res.type('json').send(JSON_BODY));
  app.get('/static-like.json', (_req, res) => res.type('json').send(JSON_BODY));
  miniPort = await freePort();
  await new Promise(r => { miniServer = app.listen(miniPort, '127.0.0.1', r); });
});
after(() => { try { miniServer.close(); } catch { /* gone */ } });

test('first request is the fast level, the next is the best level, both decode to the exact bytes with the right headers', async () => {
  const first = await request(miniPort, { path: '/page.js', headers: AE_BR });
  assert.equal(first.headers['content-encoding'], 'br');
  assert.ok(decode(first).equals(SCRIPT_A));
  assert.equal(first.raw.length, at(SCRIPT_A, 4).length, 'first response: the fast level, as today');
  await settled();
  const second = await request(miniPort, { path: '/page.js', headers: AE_BR });
  assert.equal(second.headers['content-encoding'], 'br');
  assert.ok(decode(second).equals(SCRIPT_A), 'decoded bytes identical');
  assert.equal(second.raw.length, at(SCRIPT_A, 11).length, 'second response: the best level');
  assert.ok(second.raw.length < first.raw.length);
  assert.equal(Number(second.headers['content-length']), second.raw.length, 'Content-Length matches');
  assert.ok(varies(second), 'Vary: Accept-Encoding');
});

test('only a brotli client gets the cached body: gzip and identity clients are untouched, even when the cache is warm', async () => {
  await request(miniPort, { path: '/page.js', headers: AE_BR });
  const gz = await request(miniPort, { path: '/page.js', headers: { 'accept-encoding': 'gzip' } });
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.ok(decode(gz).equals(SCRIPT_A));
  assert.ok(gz.raw.equals(zlib.gzipSync(SCRIPT_A, { level: 6 })), 'gzip path is today\'s level 6');
  const plain = await request(miniPort, { path: '/page.js' });
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.ok(plain.raw.equals(SCRIPT_A));
  assert.ok(varies(plain), 'identity still carries Vary');
  const refused = await request(miniPort, { path: '/page.js', headers: { 'accept-encoding': 'br;q=0, gzip' } });
  assert.equal(refused.headers['content-encoding'], 'gzip');
});

test('dynamic JSON never uses the best level and is never cached', async () => {
  const before = status();
  for (let i = 0; i < 3; i++) {
    const r = await request(miniPort, { path: '/data.json', headers: AE_BR });
    assert.equal(r.headers['content-encoding'], 'br');
    assert.ok(decode(r).equals(JSON_BODY));
    assert.equal(r.raw.length, at(JSON_BODY, 4).length, 'dynamic JSON stays at the fast level');
  }
  await settled();
  assert.deepEqual(status(), before, 'no cache entry for dynamic JSON');
  const odd = await request(miniPort, { path: '/static-like.json', headers: AE_BR });
  await settled();
  assert.equal(odd.raw.length, at(JSON_BODY, 4).length, 'an allowlisted .json file stays at the fast level');
  assert.deepEqual(status(), before, 'and is not cached');
});

test('the cache is keyed by the exact bytes: a changed file at the same path is never served the old encoding', async () => {
  current = SCRIPT_B;
  const r1 = await request(miniPort, { path: '/page.js', headers: AE_BR });
  assert.ok(decode(r1).equals(SCRIPT_B), 'the new body, not the cached old one');
  assert.equal(r1.raw.length, at(SCRIPT_B, 4).length, 'a new body starts at the fast level');
  await settled();
  const r2 = await request(miniPort, { path: '/page.js', headers: AE_BR });
  assert.ok(decode(r2).equals(SCRIPT_B));
  assert.equal(r2.raw.length, at(SCRIPT_B, 11).length);
  current = SCRIPT_A;
  const r3 = await request(miniPort, { path: '/page.css', headers: AE_BR });
  assert.ok(decode(r3).equals(SCRIPT_A), 'the same bytes under another static name share the entry and still decode right');
});

test('the cache is bounded', async () => {
  assert.ok(status().bytes > 0 && status().bytes <= 8 * 1024 * 1024, 'cache bytes within the cap: ' + status().bytes);
});

test('warmStatic precomputes the static files of a directory, skips small and non-static files, and serves the best level at once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-warm-'));
  const warmBody = Buffer.from(lines.map(l => l.replace('invented', 'warmed')).join('\n'));
  fs.writeFileSync(path.join(dir, 'warm.js'), warmBody);
  fs.writeFileSync(path.join(dir, 'tiny.js'), 'x');
  fs.writeFileSync(path.join(dir, 'data.json'), JSON_BODY);
  fs.writeFileSync(path.join(dir, 'pic.avif'), Buffer.alloc(4096, 7));
  const before = status().entries;
  const warmed = await Compression.warmStatic(dir);
  assert.equal(warmed, 1, 'only the one eligible file');
  assert.equal(status().entries, before + 1);
  current = warmBody;
  const first = await request(miniPort, { path: '/page.js', headers: AE_BR });
  assert.ok(decode(first).equals(warmBody));
  assert.equal(first.raw.length, at(warmBody, 11).length, 'served at the best level on the very first request');
  current = SCRIPT_A;
  assert.equal(await Compression.warmStatic(path.join(dir, 'missing')), 0, 'a missing directory is not an error');
  fs.rmSync(dir, { recursive: true, force: true });
});

/* ------------------------------ real server ------------------------------ */

const PASS = ['synthetic', 'site', 'password'].join('-');
const SECRET = ['synthetic', 'session', 'secret', '0123456789'].join('-');
let child = null, port = 0, cookie = '', serverStderr = '';
before(async () => {
  port = await freePort();
  const env = { ...process.env, SITE_PASSWORD: PASS, SESSION_SECRET: SECRET, PORT: String(port) };
  for (const k of Object.keys(env)) if (/^(ATLAS_|LUNCHMONEY_)/.test(k)) delete env[k];
  delete env.NODE_ENV;
  child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', c => { stderr += c; serverStderr += c; });
  const deadline = Date.now() + 30000;
  for (;;) {
    try { if ((await request(port, { path: '/healthz' })).status === 200) break; } catch { /* not up yet */ }
    if (child.exitCode !== null) throw new Error(`server exited ${child.exitCode}\n${stderr}`);
    if (Date.now() > deadline) throw new Error(`server start timeout\n${stderr}`);
    await new Promise(r => setTimeout(r, 200));
  }
  const login = await request(port, { method: 'POST', path: '/login',
    headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'password=' + encodeURIComponent(PASS) });
  assert.equal(login.status, 302, 'synthetic login');
  cookie = login.headers['set-cookie'][0].split(';')[0];
});
after(() => {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 2000).unref();
});

test('server: signed out, every protected route answers exactly as before and nothing is encoded', async () => {
  for (const p of ['/', '/index.html', '/data.json', '/app.js', '/forecast.js', '/early-data.js', '/stack-shell.js', '/balance-history.json', '/periods.json']) {
    const plain = await request(port, { path: p });
    const asked = await request(port, { path: p, headers: AE_BR });
    assert.ok([302, 401].includes(asked.status), `${p}: still refused (${asked.status})`);
    assert.equal(asked.status, plain.status, `${p}: same status`);
    assert.equal(asked.headers['content-encoding'], undefined, `${p}: not encoded`);
    assert.equal(asked.headers.location, plain.headers.location, `${p}: same redirect`);
    assert.ok(asked.raw.equals(plain.raw), `${p}: same body`);
    assert.ok(!varies(asked), `${p}: no Vary added`);
  }
});

test('server: signed in, scripts decode to the exact file bytes, reach the best level once warm, and cookies, CSP and gate headers do not change', async () => {
  const files = ['forecast.js', 'app.js', 'stack-shell.js'];
  for (const f of files) {
    const disk = fs.readFileSync(path.join(ROOT, 'public', f));
    const plain = await request(port, { path: '/' + f, headers: { cookie } });
    assert.equal(plain.status, 200);
    assert.ok(plain.raw.equals(disk), `${f}: identity bytes are the file`);
    let r;
    for (let i = 0; i < 160; i++) {   // the start-up warm-up fills the cache in the background
      r = await request(port, { path: '/' + f, headers: { cookie, ...AE_BR } });
      if (r.raw.length === at(disk, 11).length) break;
      await new Promise(res => setTimeout(res, 250));
    }
    assert.equal(r.headers['content-encoding'], 'br', `${f}: br`);
    assert.ok(decode(r).equals(disk), `${f}: decodes to the file bytes`);
    assert.equal(r.raw.length, at(disk, 11).length, `${f}: reached the best level`);
    assert.ok(r.raw.length < at(disk, 4).length, `${f}: smaller than the fast level`);
    for (const h of ['content-security-policy', 'cache-control', 'x-content-type-options', 'x-frame-options', 'referrer-policy', 'etag', 'set-cookie']) {
      assert.equal(r.headers[h], plain.headers[h], `${f}: ${h} unchanged`);
    }
    assert.ok(varies(r), `${f}: Vary`);
  }
  // The start-up warm-up must not take the server down (a thrown error in the start callback once did).
  assert.equal(child.exitCode, null, 'the server process is still running');
  assert.ok(!/FATAL/.test(serverStderr), 'no start-up failure on stderr: ' + serverStderr);
  assert.equal((await request(port, { path: '/healthz' })).status, 200, 'and still healthy');
  const data = await request(port, { path: '/data.json', headers: { cookie, ...AE_BR } });
  assert.equal(data.status, 200);
  assert.ok(decode(data).equals((await request(port, { path: '/data.json', headers: { cookie } })).raw), 'data.json decodes to its identity bytes');
});
