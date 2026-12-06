'use strict';
// The first /data.json request starts from public/early-data.js, as the page's first script, instead of after every
// script has run (#2221 SPEED; owner-approved scope on #2141 comment 7454330774). `node test/test-early-data-fetch.js`
//
// Failure it detects: the early script issuing anything but one plain same-origin GET of /data.json; its result used
// more than once, used after a failure or with a response that is not usable, or leaking past an abort; the page
// wiring (not the first script, an inline script, a second copy); the sign-in gate letting a signed-out visitor reach
// the early script, the page or the data; the content-security policy or the data route's no-store header changing.
// Release decision: any failure blocks. Invented values only; no household data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const EARLY = fs.readFileSync(path.join(ROOT, 'public', 'early-data.js'), 'utf8');
const INDEX = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
  + "font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const PASS = 'early-data-test-password-1234';
const SECRET = 'early-data-test-session-secret-0123456789';

let passed = 0;
async function check(name, fn) { await fn(); passed += 1; console.log('  ok ' + name); }

function run(fetchImpl, extra = {}) {
  const calls = [];
  const sandbox = Object.assign({ performance: { now: () => 12.5 }, AbortController }, extra);
  if (fetchImpl) sandbox.fetch = (url, options) => { calls.push({ url, options }); return fetchImpl(url, options); };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(EARLY, sandbox);
  return { win: sandbox, calls };
}
const response = (status, extra = {}) => ({ ok: status >= 200 && status < 300, status, ...extra });
const freePort = () => new Promise(resolve => {
  const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

(async () => {
  console.log('=== wiring: the early script is the page\'s first script, once, and nothing is inline ===');
  await check('public/index.html loads /early-data.js first, once, before client-timing.js and app.js, with no inline script', () => {
    const tags = [...INDEX.matchAll(/<script\b([^>]*)>/gi)].map(m => m[1]);
    assert.ok(tags.length > 3);
    assert.match(tags[0], /^\s*src="\/early-data\.js"\s*$/, 'the first script tag of the page');
    assert.equal(tags.filter(t => /early-data\.js/.test(t)).length, 1);
    assert.ok(tags.every(t => /\bsrc="/.test(t)), 'every script is external: the content-security policy allows no inline script');
    const order = ['/early-data.js', '/client-timing.js', '/app.js'].map(src => INDEX.indexOf('src="' + src + '"'));
    assert.ok(order[0] > 0 && order[0] < order[1] && order[1] < order[2]);
    assert.ok(INDEX.indexOf('data-boot-static') < order[0], 'after the boot screen markup, so it is never behind the script');
  });

  console.log('\n=== public/early-data.js: exactly one plain GET, used once, every failure falls back ===');
  await check('it issues exactly one fetch: /data.json, same-origin credentials, nothing else, and exposes only its handle', () => {
    const { win, calls } = run(() => new Promise(() => {}));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/data.json');
    assert.deepEqual(Object.keys(calls[0].options).sort(), ['credentials', 'signal']);
    assert.equal(calls[0].options.credentials, 'same-origin');
    assert.deepEqual(Object.keys(win.AtlasEarlyData).sort(), ['discard', 'startedAt', 'take']);
    assert.equal(win.AtlasEarlyData.startedAt, 12.5);
  });
  await check('an ok response is handed over once; a second take gets nothing and the handle is cleared', async () => {
    const ok = response(200);
    const { win } = run(() => Promise.resolve(ok));
    const early = win.AtlasEarlyData;
    assert.equal(await early.take(new AbortController().signal), ok);
    assert.equal(win.AtlasEarlyData, undefined);
    assert.equal(early.take(new AbortController().signal), null, 'used exactly once');
  });
  await check('a 401 is handed over so app.js can send the household to sign in', async () => {
    const denied = response(401);
    const { win } = run(() => Promise.resolve(denied));
    assert.equal(await win.AtlasEarlyData.take(new AbortController().signal), denied);
  });
  await check('a server error, a network error and a missing response all resolve null: the caller makes its own request', async () => {
    for (const make of [() => Promise.resolve(response(500)), () => Promise.resolve(response(503)),
      () => Promise.reject(new Error('network')), () => Promise.resolve(null)]) {
      const { win } = run(make);
      assert.equal(await win.AtlasEarlyData.take(new AbortController().signal), null);
    }
  });
  await check('the caller\'s abort rejects with AbortError and cancels the request; an already-aborted signal does the same', async () => {
    let early = run((_url, options) => new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(new Error('x')))));
    const controller = new AbortController();
    const pending = early.win.AtlasEarlyData.take(controller.signal);
    controller.abort();
    await assert.rejects(pending, error => error.name === 'AbortError');
    assert.equal(early.calls[0].options.signal.aborted, true, 'the unused request is cancelled');
    early = run(() => new Promise(() => {}));
    const done = new AbortController(); done.abort();
    await assert.rejects(async () => early.win.AtlasEarlyData.take(done.signal), error => error.name === 'AbortError');
  });
  await check('after the headers arrive, the caller\'s Cancel or timeout still aborts a stalled body read (the early request\'s own signal)', async () => {
    for (const how of ['cancel', 'timeout']) {
      let bodyRejected = null;
      const { win, calls } = run((_url, options) => Promise.resolve({
        ok: true, status: 200,
        // A body that never finishes until the request's own signal aborts, as a real fetch body does.
        json: () => new Promise((_, reject) => options.signal.addEventListener('abort', () => { bodyRejected = how; reject(new Error('body aborted')); })),
      }));
      const controller = new AbortController();
      const handed = await win.AtlasEarlyData.take(controller.signal);
      const body = handed.json();
      assert.equal(calls[0].options.signal.aborted, false, 'headers received, body still pending');
      if (how === 'cancel') controller.abort(); else setTimeout(() => controller.abort(), 5);
      // A body that is never aborted must FAIL this check, not hang it (an unsettled promise would exit the process quietly).
      const settled = await Promise.race([body.then(() => 'resolved', () => 'rejected'), new Promise(r => setTimeout(() => r('stalled'), 200))]);
      assert.equal(settled, 'rejected', how + ': the stalled body read ends with the caller\'s ' + how);
      assert.equal(bodyRejected, how);
      assert.equal(calls[0].options.signal.aborted, true, how + ': the early request is aborted with the caller\'s signal');
    }
  });
  await check('a usable response that finishes normally is never aborted by a later unrelated signal use', async () => {
    const { win, calls } = run(() => Promise.resolve(response(200)));
    const controller = new AbortController();
    await win.AtlasEarlyData.take(controller.signal);
    assert.equal(calls[0].options.signal.aborted, false);
  });
  await check('discard cancels the request, clears the handle, and a later take gets nothing', () => {
    const { win, calls } = run(() => new Promise(() => {}));
    const early = win.AtlasEarlyData;
    early.discard();
    assert.equal(calls[0].options.signal.aborted, true);
    assert.equal(win.AtlasEarlyData, undefined);
    assert.equal(early.take(new AbortController().signal), null);
    early.discard();
  });
  await check('no fetch, no performance clock, no AbortController, or a throwing fetch: no handle and no throw', () => {
    assert.equal(run(null).win.AtlasEarlyData, undefined);
    assert.equal(run(() => new Promise(() => {}), { performance: null }).win.AtlasEarlyData, undefined);
    assert.equal(run(() => new Promise(() => {}), { AbortController: undefined }).win.AtlasEarlyData, undefined);
    const throwing = run(() => { throw new Error('blocked'); });
    assert.equal(throwing.win.AtlasEarlyData, undefined);
  });

  console.log('\n=== app.js: only the ordinary read with no pending settlement may use the early request ===');
  // The SettlementSave IIFE is lifted verbatim out of public/app.js (the technique of the settlement recovery suites):
  // the code under test is the shipped code. `ordinary` records the argument initialData passes it.
  const appSource = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const op = 'operation-' + '1'.padStart(32, '0'), generation = 'generation-' + 'a'.repeat(32);
  function settlementSave({ marker, storageThrows = false, outcome } = {}) {
    const start = appSource.indexOf('const SettlementSave = (() => {');
    const end = appSource.indexOf('\n})();', start);
    assert.ok(start >= 0 && end > start, 'the SettlementSave IIFE is extractable');
    const storage = new Map();
    if (marker !== undefined) storage.set('atlas-settlement-pending-v1', JSON.stringify(marker));
    const sandbox = {
      localStorage: { getItem: k => { if (storageThrows) throw new Error('blocked'); return storage.has(k) ? storage.get(k) : null; },
        setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k) },
      navigator: { locks: { request: async (_n, options, cb) => (typeof options === 'function' ? options() : cb()) } },
      fetch: async url => {
        const respond = payload => ({ ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) });
        if (String(url).endsWith('/outcome')) return respond(outcome);
        if (String(url).endsWith('/capability')) return respond({ available: true });
        throw new Error('unexpected fetch ' + url);
      },
      location: { origin: 'http://synthetic.local' }, URL, AbortController, setTimeout, clearTimeout, console };
    vm.createContext(sandbox);
    vm.runInContext(appSource.slice(start, end + 6) + '\n;this.__save = SettlementSave;', sandbox);
    return sandbox.__save;
  }
  const qualified = () => ({ plan: { defaults: {}, startingCash: {}, income: [], bills: [], obligations: [], commitments: [] },
    meta: {}, debts: [], settlementEvidenceStatus: { status: 'qualified' }, settlementEvidence: { status: 'qualified' } });
  const arguments_ = [];
  // What each ordinary read was told (read as plain values: the argument is built in the sandbox's realm).
  const ordinary = async arg => { arguments_.push(arg === undefined ? 'no flag' : arg.early === true ? 'early' : 'other'); return qualified(); };
  await check('no pending marker: the ordinary read is told it may use the early request', async () => {
    arguments_.length = 0;
    await settlementSave({}).initialData(ordinary, new AbortController().signal, {});
    assert.deepEqual(arguments_, ['early']);
  });
  await check('an abandoned preview marker is the same ordinary read: early allowed', async () => {
    arguments_.length = 0;
    await settlementSave({ marker: { operationId: op, phase: 'preview' } }).initialData(ordinary, new AbortController().signal, {});
    assert.deepEqual(arguments_, ['early']);
  });
  await check('a dispatched marker whose outcome was not applied reads fresh (a read before the outcome could predate it)', async () => {
    arguments_.length = 0;
    const save = settlementSave({ marker: { operationId: op, phase: 'dispatched', generation },
      outcome: { status: 'not-applied', operationId: op, generation } });
    await save.initialData(ordinary, new AbortController().signal, {});
    assert.deepEqual(arguments_, ['no flag'], 'no early flag: app.js discards the early request and fetches fresh');
  });
  await check('storage that cannot be read reads fresh, never early', async () => {
    arguments_.length = 0;
    const save = settlementSave({ storageThrows: true });
    await save.initialData(ordinary, new AbortController().signal, {}).catch(() => {});
    assert.ok(arguments_.every(arg => arg === 'no flag'), 'never an early read on the preactivation branch');
  });
  await check('app.js builds its own request for every other read: refresh, retry, and an early request it did not use is cancelled', () => {
    const body = appSource.slice(appSource.indexOf('const wants = [SettlementSave.initialData('), appSource.indexOf('wants.push(opts.periods'));
    assert.ok(/!forceRefresh && ordinaryRead\?\.early === true/.test(body), 'a forced refresh never uses the early request');
    assert.ok(/if \(!usable\) early\?\.discard\?\.\(\);/.test(body), 'an unused early request is cancelled');
    assert.ok(/early\.take\(controller\.signal\)\.then\(r => r \|\| fresh\(\)\)/.test(body), 'a failed or unusable early response falls back to a fresh request');
    assert.equal((body.match(/fetch\(/g) || []).length, 1, 'the page still has exactly one place that builds the /data.json request');
  });

  console.log('\n=== the real server: the sign-in gate and the headers are unchanged ===');
  const { createApplication } = require('../server.js');
  const app = createApplication({ env: { SITE_PASSWORD: PASS, SESSION_SECRET: SECRET },
    baseSource: async () => ({ meta: { asOf: '2026-10-14' }, plan: { opening: { asOf: '2026-10-14' } } }) });
  const port = await freePort();
  const server = await new Promise(resolve => { const s = app.listen(port, '127.0.0.1', () => resolve(s)); });
  const base = 'http://127.0.0.1:' + port;
  const log = console.log;
  // The server's own timing lines are not part of this suite's report.
  console.log = (...args) => { if (!(typeof args[0] === 'string' && args[0].startsWith('{"type":"atlas-timing"'))) log(...args); };
  try {
    const login = await fetch(base + '/login', { method: 'POST', redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'password=' + encodeURIComponent(PASS) });
    const cookie = login.headers.get('set-cookie').split(';')[0];

    await check('signed out: the page, the early script and the data are all behind the gate; the sign-in page carries no early script', async () => {
      for (const p of ['/', '/index.html', '/early-data.js']) {
        const r = await fetch(base + p, { redirect: 'manual' });
        assert.equal(r.status, 302, p);
        assert.equal(r.headers.get('location'), '/login', p);
        assert.ok(!/early-data|fetch\(/.test(await r.text()), p + ' sends no script body');
      }
      const data = await fetch(base + '/data.json', { redirect: 'manual' });
      assert.equal(data.status, 401);
      assert.deepEqual(await data.json(), { error: 'not authenticated' });
      const forged = await fetch(base + '/early-data.js', { redirect: 'manual', headers: { cookie: 'hfd_session=forged.token' } });
      assert.equal(forged.status, 302);
      const page = await fetch(base + '/login');
      assert.equal(page.status, 200);
      assert.ok(!(await page.text()).includes('early-data'), 'the sign-in page does not load it');
    });
    await check('signed in: the early script is served as a revalidated static script; the page lists it; the policy is unchanged', async () => {
      const early = await fetch(base + '/early-data.js', { headers: { cookie } });
      assert.equal(early.status, 200);
      assert.match(early.headers.get('content-type'), /javascript/);
      assert.equal(early.headers.get('cache-control'), 'private, no-cache');
      assert.equal(early.headers.get('content-security-policy'), CSP);
      assert.equal(await early.text(), EARLY);
      const page = await fetch(base + '/', { headers: { cookie } });
      assert.equal(page.status, 200);
      assert.ok((await page.text()).includes('<script src="/early-data.js"></script>'));
      assert.equal(page.headers.get('content-security-policy'), CSP);
    });
    await check('the data route itself is unchanged: still no-store, still one GET path', async () => {
      const data = await fetch(base + '/data.json', { headers: { cookie } });
      assert.equal(data.status, 200);
      assert.match(data.headers.get('cache-control'), /no-store/);
      assert.equal(data.headers.get('content-security-policy'), CSP);
    });
  } finally {
    console.log = log;
    server.close();
  }
  console.log(`\nAll ${passed} early-data checks passed.`);
})().catch(error => { console.error(error); process.exit(1); });
