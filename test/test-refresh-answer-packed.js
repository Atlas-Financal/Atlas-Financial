'use strict';
/* The answer to pressing Refresh is sent packed.
 *
 * Pressing Refresh asks GET /data.json?refresh=force. While a refresh runs the
 * server answers 202 with the full picture as its body (server.js), and the
 * phone reads that body even though it then keeps showing the older picture:
 * at 1.6 Mbit/s 1.1-1.4 MB uncompressed is 5-7 seconds before the phone knows
 * the refresh state. Compression allowlisted only 200s, so that 202 went out
 * in plain text.
 *
 * Failure this detects: a compressed 202 decoding to different bytes than the
 * plain 202 (a figure the household reads would change), the Refresh-State
 * header lost to compression, Vary dropped on the 202, any other status or
 * route newly compressed, or a small or cookied 202 compressed. Invented
 * bodies only, driven through the real middleware in a small Express app.
 * Release decision: any failure blocks.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const zlib = require('node:zlib');
const express = require('express');
const { compressAllowlisted } = require('../scripts/response-compression.js');

const BIG = JSON.stringify({ invented: 'refresh answer '.repeat(4000), rows: [1, 2, 3] });
const SMALL = JSON.stringify({ invented: 'tiny' });
const app = express();
app.use(compressAllowlisted);
app.get('/data.json', (_req, res) => res.type('json').send(BIG));
app.get('/refresh.json', (_req, res) => {
  res.set('X-Atlas-Refresh-State', 'running');
  return res.status(202).type('json').send(BIG);
});
app.get('/small-refresh.json', (_req, res) => res.status(202).type('json').send(SMALL));
app.get('/cookied-refresh.json', (_req, res) => {
  res.set('Set-Cookie', 'synthetic=1');
  return res.status(202).type('json').send(BIG);
});
app.get('/error.json', (_req, res) => res.status(503).type('json').send(BIG));
app.get('/login', (_req, res) => res.status(202).type('json').send(BIG));

let server, port;
before(async () => {
  server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  port = server.address().port;
});
after(() => server.close());

function request(p, headers = {}) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers,
        raw: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}
function decode(r) {
  if (r.headers['content-encoding'] === 'br') return zlib.brotliDecompressSync(r.raw).toString();
  if (r.headers['content-encoding'] === 'gzip') return zlib.gunzipSync(r.raw).toString();
  assert.equal(r.headers['content-encoding'], undefined);
  return r.raw.toString();
}
const varies = r => String(r.headers.vary || '').split(',')
  .map(s => s.trim().toLowerCase()).includes('accept-encoding');

test('the 202 Refresh answer is packed (br, then gzip), bytes and headers intact', async () => {
  const br = await request('/refresh.json', { 'Accept-Encoding': 'br' });
  assert.equal(br.status, 202);
  assert.equal(br.headers['content-encoding'], 'br');
  assert.equal(br.headers['x-atlas-refresh-state'], 'running',
    'the phone still learns the refresh state from the packed answer');
  assert.ok(varies(br), 'the 202 varies by Accept-Encoding');
  assert.equal(Number(br.headers['content-length']), br.raw.length);
  assert.equal(decode(br), BIG, 'packed 202 decodes to the plain 202 byte for byte');
  assert.ok(br.raw.length < BIG.length / 4, 'the packed answer is far smaller');

  const gz = await request('/refresh.json', { 'Accept-Encoding': 'gzip' });
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.equal(decode(gz), BIG);
});

test('only the allowlisted 202 packs: identity, errors, small and cookied stay plain', async () => {
  const plain = await request('/refresh.json');
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(decode(plain), BIG);
  assert.ok(varies(plain), 'even uncompressed, the 202 varies by encoding');

  for (const p of ['/small-refresh.json', '/cookied-refresh.json', '/error.json', '/login']) {
    const r = await request(p, { 'Accept-Encoding': 'br' });
    assert.equal(r.headers['content-encoding'], undefined, p + ' is never packed');
  }
  const ok = await request('/data.json', { 'Accept-Encoding': 'br' });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['content-encoding'], 'br', 'ordinary 200 answers still pack');
  assert.equal(decode(ok), BIG);
});
