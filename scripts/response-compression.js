'use strict';
// Response compression for an explicit allowlist of page and data responses.
//
// Purpose: the Budget page ships several large scripts and stylesheets and a
// large data.json on every load (Cache-Control is no-store), so the transfer
// size dominates load time on a slow connection. Compressing those bodies
// cuts the bytes without changing a single byte the browser decodes.
//
// Scope is an allowlist, not a blanket middleware. Only these may compress:
//   GET /data.json, GET /balance-history.json, GET / and /index.html, and
//   GET of a public .html/.js/.css/.json/.svg/.webmanifest file.
// Everything else is untouched: login, logout, sessions, the auth gate's
// 401/redirect (it answers before this runs), /assistant/*, OAuth metadata,
// /settlement/*, /healthz, redirects and every error status. A response is
// compressed only when its status is 200 - or 202, the answer
// GET /data.json?refresh=force gives while a refresh runs (server.js), whose
// body is the very body its 200 form sends - it carries no Content-Encoding of
// its own, it sets no cookie, and its body is at least MIN_BYTES.
//
// Built-in zlib only: Brotli (quality 4, a fast level; quality 11 for static
// page files from a content-addressed cache filled at start and on first use,
// with what the build step already packed)
// when the client accepts it, else gzip, else identity. Every allowlisted 200, whether
// compressed or not, carries Vary: Accept-Encoding so a shared cache never
// serves one encoding to a client that asked for another. No other header
// is changed; Content-Length is restated for the encoded body.
//
// BREACH (a compression side-channel) needs a secret and attacker-reflected
// input in the same compressed body. The allowlisted bodies reflect no
// request input (data.json validates its one query option and echoes
// nothing), and no session token or CSRF value is ever in them.

const zlib = require('zlib');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MIN_BYTES = 1024;
const STATIC_EXTENSIONS = /\.(?:html|js|css|json|svg|webmanifest)$/i;
const ROUTES = new Set(['/', '/index.html', '/data.json', '/balance-history.json']);
const EXCLUDED_PREFIXES = /^\/(?:login|logout|healthz|assistant|settlement|\.well-known)(?:[\/.]|$)/i;
const COMPRESSIBLE_TYPE = /^(?:text\/|application\/(?:json|javascript|manifest\+json)|image\/svg\+xml)/i;

// Static page files (scripts, stylesheets, HTML, SVG, the web manifest) are the same bytes on every request, so a
// slower, smaller Brotli level is worth computing once. The cache is CONTENT-ADDRESSED: its key is the sha-256 of
// the exact decoded body about to be sent, so a hit can only ever be the encoding of those very bytes (a changed
// file, or a response that happens to differ, simply misses and is sent as before). Dynamic JSON never uses it.
const STATIC_QUALITY = 11;
const FAST_QUALITY = 4;
const STATIC_CACHEABLE = /\.(?:js|css|html|svg|webmanifest)$/i;
const MAX_CACHE_BYTES = 8 * 1024 * 1024;
const staticBrotli = new Map();   // sha-256 hex of the decoded body -> Buffer encoded at STATIC_QUALITY
const staticPending = new Set();  // keys being computed now
const staticNoGain = new Set();  // keys whose best-level encoding was not smaller: never retried
let staticBytes = 0;

function bodyKey(body) { return crypto.createHash('sha256').update(body).digest('hex'); }

function brotliAt(body, quality, done) {
  return zlib.brotliCompress(body, {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: quality,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length,
    },
  }, done);
}

// The page files are the same after every start of one build, so the build step (scripts/minify-public.js) packs them once
// and leaves them in the git directory, beside its list of rewritten scripts: outside public/, never committed, untouched
// by npm prune. One file per encoding, named by the key above.
const STORE = path.join(__dirname, '..', '.git', 'atlas-public-packed');
const storeFile = key => path.join(STORE, key + '.br');

// The build's encoding of this body, or null. The name is not trusted: the file counts only if it unpacks, whole and with
// nothing behind it, to these very bytes.
async function readPacked(key, body) {
  try {
    const stat = await fs.promises.stat(storeFile(key));
    if (!stat.isFile() || stat.size >= body.length) return null;
    const encoded = await fs.promises.readFile(storeFile(key));
    return await new Promise(resolve => zlib.brotliDecompress(encoded, { maxOutputLength: body.length, rejectGarbageAfterEnd: true },
      (err, plain) => resolve(!err && plain.equals(body) ? encoded : null)));
  } catch (_) { return null; }
}

// One body at the best level: from the build where that fits, else (no store, a damaged, half-written or foreign one)
// packed here, as without a build.
function bestLevel(key, body, done) {
  readPacked(key, body).then(encoded => (encoded ? done(null, encoded) : brotliAt(body, STATIC_QUALITY, done))).catch(done);
}

// The build's half: pack every static page file of `dir` as it now stands on disk, and leave nothing else in the store.
// Returns how many were left. Fails when the store cannot be written; what is there by then is good, the server packs the rest.
async function writePacked(dir, writeFile) {
  fs.rmSync(STORE, { recursive: true, force: true });
  fs.mkdirSync(STORE);
  let left = 0;
  await Promise.all((await staticFiles(dir)).map(async name => {
    const body = await fs.promises.readFile(path.join(dir, name));
    if (body.length < MIN_BYTES) return;
    const encoded = await new Promise((resolve, reject) => brotliAt(body, STATIC_QUALITY, (err, out) => (err ? reject(err) : resolve(out))));
    if (encoded.length >= body.length) return;
    writeFile(storeFile(bodyKey(body)), encoded);
    left += 1;
  }));
  return left;
}

async function staticFiles(dir) {
  return (await fs.promises.readdir(dir, { withFileTypes: true })).filter(e => e.isFile() && STATIC_CACHEABLE.test(e.name)).map(e => e.name).sort();
}

// Fill the cache for one decoded body in the background (async file and zlib jobs, off the event loop). Any failure, a full
// cache or a duplicate request leaves the fast path as the only path.
function fillStatic(key, body) {
  if (staticBrotli.has(key) || staticPending.has(key) || staticNoGain.has(key)) return;
  if (staticBytes + body.length > MAX_CACHE_BYTES) return;
  staticPending.add(key);
  try {
    bestLevel(key, body, (err, encoded) => {
      staticPending.delete(key);
      if (err || !encoded) return;
      if (encoded.length >= body.length) { staticNoGain.add(key); return; }
      if (staticBrotli.has(key) || staticBytes + encoded.length > MAX_CACHE_BYTES) return;
      staticBrotli.set(key, encoded);
      staticBytes += encoded.length;
    });
  } catch (_) { staticPending.delete(key); }
}

// Warm the cache from the public directory right after the server starts listening: one file at a time, in the
// background, never awaited by anything that serves. A file that cannot be read is skipped.
async function warmStatic(dir) {
  let names = [];
  try { names = await staticFiles(dir); } catch (_) { return 0; }
  let warmed = 0;
  for (const name of names) {
    try {
      const body = await fs.promises.readFile(path.join(dir, name));
      if (body.length < MIN_BYTES) continue;
      const key = bodyKey(body);
      if (staticBrotli.has(key) || staticNoGain.has(key)) continue;
      const encoded = await new Promise(resolve => bestLevel(key, body, (err, out) => resolve(err ? null : out)));
      if (!encoded) continue;
      if (encoded.length >= body.length) { staticNoGain.add(key); continue; }
      if (staticBrotli.has(key) || staticBytes + encoded.length > MAX_CACHE_BYTES) continue;
      staticBrotli.set(key, encoded);
      staticBytes += encoded.length;
      warmed += 1;
    } catch (_) { /* skipped: the fast path still serves it */ }
  }
  return warmed;
}

function allowlisted(req) {
  if (req.method !== 'GET') return false;
  const p = req.path;
  if (EXCLUDED_PREFIXES.test(p)) return false;
  return ROUTES.has(p) || STATIC_EXTENSIONS.test(p);
}

// Parse Accept-Encoding (RFC 9110 §12.5.3) into the chosen coding:
// 'br', 'gzip' or null. An explicit q=0 refuses a coding; '*' covers any
// coding not named.
function negotiate(header) {
  if (typeof header !== 'string' || header.trim() === '') return null;
  const q = new Map();
  for (const part of header.split(',')) {
    const [rawName, ...params] = part.toLowerCase().split(';');
    const name = rawName.trim();
    if (!name) continue;
    let weight = 1;
    for (const param of params) {
      // A malformed weight refuses the coding rather than accepting it.
      const m = /^\s*q\s*=(.*)$/.exec(param);
      if (m) weight = /^\s*[0-9.]+\s*$/.test(m[1]) ? Number(m[1]) : 0;
    }
    if (!Number.isFinite(weight)) weight = 0;
    q.set(name, weight);
  }
  const weightOf = name => (q.has(name) ? q.get(name) : (q.get('*') || 0));
  const br = weightOf('br');
  const gzip = weightOf('gzip');
  if (br > 0 && br >= gzip) return 'br';
  if (gzip > 0) return 'gzip';
  return null;
}

function toBuffer(chunk, encoding) {
  if (chunk == null) return null;
  if (Buffer.isBuffer(chunk)) return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  return Buffer.from(String(chunk), typeof encoding === 'string' ? encoding : 'utf8');
}

function compressBody(coding, body, done) {
  if (coding === 'br') {
    return zlib.brotliCompress(body, {
      params: {
        [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
        [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length,
      },
    }, done);
  }
  return zlib.gzip(body, { level: 6 }, done);
}

function shouldCompress(res, body) {
  // 202 is the Refresh answer only: allowlisted middleware never buffers
  // another route's 202, and /data.json sets it only while running.
  if ((res.statusCode !== 200 && res.statusCode !== 202) || res.headersSent) return false;
  if (body.length < MIN_BYTES) return false;
  if (res.getHeader('Content-Encoding')) return false;
  if (res.getHeader('Set-Cookie')) return false;
  const type = String(res.getHeader('Content-Type') || '');
  return COMPRESSIBLE_TYPE.test(type);
}

// Express middleware. Mounted after the auth gate, so a request that reaches
// it is already authorised (or is the public stylesheet the login page needs).
function compressAllowlisted(req, res, next) {
  if (!allowlisted(req)) return next();
  const coding = negotiate(req.get('Accept-Encoding'));

  const chunks = [];
  const originalWrite = res.write;
  const originalEnd = res.end;
  let ended = false;
  let chunkStatus = null;
  // Body chunks belong to the status they were written under. If the status
  // then changes (a static read that fails partway hands the response to the
  // error handler, which sets 500 and writes its own page with its own
  // Content-Length), the chunks already buffered are an abandoned body:
  // drop them, so the error response goes out exactly as its handler wrote it.
  function keep(buffer) {
    if (chunkStatus !== null && res.statusCode !== chunkStatus) chunks.length = 0;
    chunkStatus = res.statusCode;
    if (buffer) chunks.push(buffer);
  }

  res.write = function write(chunk, encoding, callback) {
    const buffer = toBuffer(chunk, encoding);
    if (buffer) keep(buffer);
    const cb = typeof encoding === 'function' ? encoding : callback;
    if (typeof cb === 'function') process.nextTick(cb);
    return true;
  };

  res.end = function end(chunk, encoding, callback) {
    if (ended) return res;
    ended = true;
    if (typeof chunk === 'function') { callback = chunk; chunk = null; }
    if (typeof encoding === 'function') { callback = encoding; encoding = undefined; }
    keep(toBuffer(chunk, encoding));
    res.write = originalWrite;
    res.end = originalEnd;
    const body = Buffer.concat(chunks);
    const finishIdentity = () => res.end(body, callback);
    // Only a 200 can be compressed, so only a 200 varies by encoding; a
    // A 202 compresses too (the Refresh answer, above), so it varies as
    // well; a redirect, a 404 or an error keeps exactly the headers it had.
    if ((res.statusCode === 200 || res.statusCode === 202) && !res.headersSent) res.vary('Accept-Encoding');
    if (!coding || !shouldCompress(res, body)) return finishIdentity();
    // A client that accepts Brotli gets the pre-computed best-level encoding of this exact static body when it is
    // ready; otherwise today's fast path runs and the best level is computed in the background for the next request.
    let staticKey = null;
    if (coding === 'br' && STATIC_CACHEABLE.test(req.path)) {
      staticKey = bodyKey(body);
      const ready = staticBrotli.get(staticKey);
      if (ready) {
        // Same shape as the fast path below: answered on a later turn, and a response whose headers were flushed
        // in the meantime goes out as is.
        setImmediate(() => {
          if (res.destroyed) return;
          if (res.headersSent) return finishIdentity();
          res.setHeader('Content-Encoding', coding);
          res.setHeader('Content-Length', ready.length);
          res.end(ready, callback);
        });
        return res;
      }
    }
    compressBody(coding, body, (err, encoded) => {
      if (staticKey && !err) fillStatic(staticKey, body);
      if (res.destroyed) return;
      // Headers flushed while zlib ran cannot be changed any more: send the
      // body as is rather than throw ERR_HTTP_HEADERS_SENT in this callback.
      if (err || res.headersSent) return finishIdentity();
      res.setHeader('Content-Encoding', coding);
      res.setHeader('Content-Length', encoded.length);
      res.end(encoded, callback);
    });
    return res;
  };

  return next();
}

module.exports = { compressAllowlisted, negotiate, allowlisted, MIN_BYTES, warmStatic, writePacked,
  staticCacheStatus: () => ({ entries: staticBrotli.size, bytes: staticBytes, pending: staticPending.size }) };
