'use strict';
/* A changed reading arrives while the page is open: Forecast is asked in a worker (public/answer-aside.js), the page itself does not run
 * it, and it shows to the letter what it shows when it works the same reading out itself.
 *   1. The worker's half, without a browser: the server's own answer to the same question (scripts/page-answer.js), and none when the
 *      build changed under the open page, when a script is missing or when Forecast fails.
 *   2. The page's half, without a browser: a worker that is refused, fails, sends something unreadable or ends without a word, and a refresh
 *      that is given up, all hand the reading back as it came, once, with the worker ended.
 *   3. The real page on the real server in Chromium, at 390 px (skipped without Playwright): no run on the page, the same text in every pay
 *      period, no page error; and with the worker refused, or ended halfway without a word, the page runs Forecast itself and shows
 *      the same.
 * Any failure blocks. Invented figures only. `node test/test-answer-aside.js` */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const PageAnswer = require('../scripts/page-answer');
const { indexScripts } = require('./lib/page-scripts');
const fx = require('./fixtures/budget-surface-data');

const PUBLIC = path.join(__dirname, '..', 'public'), BUILD = 'Running commit abc1234';
const source = fs.readFileSync(path.join(PUBLIC, 'answer-aside.js'), 'utf8');
const copy = value => JSON.parse(JSON.stringify(value));
const say = console.log.bind(console);
const SCRIPTS = indexScripts().filter(name => /^(?:display-name|forecast[a-z-]*|stack-shell)\.js$/.test(name)).map(name => '/' + name);
// A reading, and a later one with another purchase in it.
const first = copy(fx.served({ mortgageObligation: true })), at = first.liveOverlay.fetchedAt;
const next = JSON.parse(JSON.stringify(first).split(at).join(new Date(Date.parse(at) + 3600000).toISOString()));
const bought = next.liveOverlay.currentPeriodActuals.transactions.find(tx => tx.amount > 0 && tx.pending !== true && /Groceries/.test(tx.categoryLabel));
bought.amount = Math.round((bought.amount + 7) * 100) / 100;

async function worker(message, { label = BUILD, missing = null, spoil = '' } = {}) {
  const posted = [];
  const self = { console, URL, Intl, structuredClone, performance,
    postMessage: answer => { posted.push(answer); },
    fetch: async url => { assert.equal(url, '/index.html'); return { text: async () => `<span class="running-build" hidden>${label}</span>` }; },
    importScripts: (...names) => { for (const name of names) { if (name === missing) throw new Error('not there'); vm.runInContext(fs.readFileSync(path.join(PUBLIC, name), 'utf8'), self, { filename: name }); }
      if (spoil) vm.runInContext(spoil, self); } };
  self.self = self;
  vm.createContext(self);
  vm.runInContext(source, self);
  self.onmessage({ data: copy({ data: next, periods: null, build: BUILD, scripts: SCRIPTS, ...message }) });
  for (let i = 0; i < 400 && !posted.length; i++) await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(posted.length, 1, 'the worker always answers');
  return posted[0] && { key: posted[0].key, advice: JSON.parse(posted[0].advice) };
}
function fromServer(document) {
  const sent = [];
  PageAnswer.answer({ documents: [JSON.stringify(document)], periodsFile: path.join(PUBLIC, 'no-such-file.json') }, { postMessage: message => sent.push(message) });
  return { key: sent[0].key, advice: JSON.parse(zlib.inflateRawSync(sent[0].advice).toString()) };
}

// What the page gets back when the worker behaves as `does` says, and what is left behind.
async function page(does, { signal } = {}) {
  let ended = 0, limit = null, cleared = 0, given = null;
  class Worker { constructor() { if (does === 'refused') throw new Error('refused'); } terminate() { ended++; }
    postMessage(message) { given = message;
      if (does === 'fails') queueMicrotask(() => this.onerror());
      if (does === 'unreadable') queueMicrotask(() => this.onmessage({ data: { key: 'k', advice: '{\"cut off' } }));
      if (does === 'answers') queueMicrotask(() => this.onmessage({ data: { key: 'k', advice: '{\"payPeriodViews\":[]}' } }));
      if (does === 'ended') queueMicrotask(() => { assert.equal(limit.ms, 30000); limit.fn(); }); } }
  const window = {}, host = { window, Worker, setTimeout: (fn, ms) => { limit = { fn, ms }; return 1; }, clearTimeout: () => { cleared++; },
    document: { querySelector: () => ({ textContent: BUILD }), scripts: ['/app.js', ...SCRIPTS].map(src => ({ getAttribute: () => src })) } };
  vm.runInNewContext(source, host);
  const back = await window.AtlasAnswerAside(next, null, signal);
  if (does !== 'refused') assert.deepEqual([[...given.scripts], given.build, ended >= 1], [SCRIPTS, BUILD, true], does);
  assert.ok(cleared >= 1, does + ': its limit does not run on');
  return back;
}

async function inTheBrowser() {
  let chromium;
  try { ({ chromium } = require('playwright')); } catch (_) { say('  the page in Chromium: skipped (Playwright not installed)'); return; }
  const key = () => crypto.randomBytes(24).toString('base64url'), PASS = key();
  console.log = () => {}; // the server's own timing lines
  const { createApplication } = require('../server.js');
  const app = createApplication({ env: { SITE_PASSWORD: PASS, SESSION_SECRET: key() }, baseSource: async () => first });
  let asked = 0, opened = null;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/data.json') {
      res.setHeader('Content-Type', 'application/json');
      if (!url.search) { if (opened === first) res.setHeader('X-Atlas-Refresh-State', 'running'); return res.end(JSON.stringify(opened)); }
      if (++asked < 2) { res.setHeader('X-Atlas-Refresh-State', 'running'); return res.end(JSON.stringify(first)); }
      res.setHeader('X-Atlas-Observation-Qualified', 'true');
      res.setHeader('X-Atlas-Refresh-Admission', 'eligible-for-display');
      return res.end(JSON.stringify(next));
    }
    if (['/', '/index.html'].includes(url.pathname)) {
      delete req.headers['accept-encoding'];
      const end = res.end.bind(res);
      res.end = (body, ...rest) => end(body && String(body).replace(/(class="running-build"[^>]*>)[^<]*/, (_, before) => before + BUILD), ...rest);
    }
    return app(req, res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'] });
  // Every pay period's text once `document` stands on the page, and how often the page itself ran Forecast for it.
  async function shown(document, { worker = 'works' } = {}) {
    asked = 0; opened = document;
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' }), errors = [], workers = [];
    await context.request.post(base + '/login', { form: { password: PASS } });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('worker', one => workers.push(new URL(one.url()).pathname));
    await page.clock.setFixedTime(new Date(Date.parse(at) + 3660000));
    if (worker === 'refused') await page.addInitScript(() => { window.Worker = class { constructor() { throw new Error('refused'); } }; });
    // A phone short of memory may end a worker without any event: only the page's own limit ends the waiting (30 seconds, here a half).
    if (worker === 'ended') await page.addInitScript(() => {
      const Real = window.Worker, wait = window.setTimeout;
      window.setTimeout = (fn, ms, ...rest) => { if (ms === 30000) window.__limits = (window.__limits || 0) + 1; return wait(fn, ms === 30000 ? 500 : ms, ...rest); };
      window.Worker = class extends Real { postMessage(message) { super.postMessage(message); wait(() => super.terminate(), 20); } };
    });
    await page.goto(base + '/');
    await page.locator('#stack-root [data-stack-card="budget"]').waitFor();
    await page.evaluate(() => { window.__runs = 0; const run = Forecast.recommend; Forecast.recommend = (...args) => { window.__runs++; return run(...args); }; });
    if (document === first) await page.waitForFunction(was => App.data.liveOverlay.fetchedAt !== was, at, { timeout: 60000 });
    const text = {};
    for (const period of await page.$$eval('[data-stack-period]', chips => chips.map(chip => chip.dataset.stackPeriod))) {
      text[period] = await page.evaluate(key => { document.querySelector(`[data-stack-period="${key}"]`).click(); return document.querySelector('#stack-root').innerText; }, period);
    }
    const { runs, limits } = await page.evaluate(() => ({ runs: window.__runs, limits: window.__limits }));
    await context.close();
    assert.deepEqual(errors, []);
    return { text, runs, workers, limits };
  }
  try {
    const own = await shown(next), aside = await shown(first), refused = await shown(first, { worker: 'refused' }), ended = await shown(first, { worker: 'ended' });
    assert.ok(Object.keys(own.text).length > 3);
    assert.deepEqual([aside.runs, aside.workers], [0, ['/answer-aside.js']], 'the page does not run Forecast for the reading that arrives');
    assert.deepEqual(aside.text, own.text, 'and shows what it shows when it does');
    assert.ok(refused.runs >= 1, 'without a worker the page runs it, as before');
    assert.deepEqual(refused.text, own.text);
    assert.deepEqual([ended.workers.length, ended.limits], [1, 1], 'the worker had begun, and the page waited for it once');
    assert.ok(ended.runs >= 1, 'a worker that ended halfway: the page runs it after its limit');
    assert.deepEqual(ended.text, own.text);
    say('  the page in Chromium: ' + Object.keys(own.text).length + ' pay periods alike, no run on the page');
  } finally { await browser.close(); server.closeAllConnections(); server.close(); }
}

(async () => {
  assert.ok(SCRIPTS.includes('/forecast.js') && SCRIPTS.at(-1) === '/stack-shell.js', 'the page hands its own scripts over');
  assert.equal(/const UNREAD = '(.*?)'/.exec(source)[1], PageAnswer.UNREAD.join(' '), 'the same parts are left out as by the server');
  const answer = await worker({});
  assert.deepEqual(answer, fromServer(next), 'the server gives the same answer to the same question');
  assert.notEqual(answer.key, fromServer(first).key);
  assert.equal(await worker({}, { label: 'Running commit def5678' }), null, 'the build changed while the page was open');
  assert.equal(await worker({}, { missing: '/forecast-bills.js' }), null, 'a script does not arrive');
  assert.equal(await worker({}, { spoil: 'self.Forecast = { ...self.Forecast, recommend() { throw new Error("no answer"); } };' }), null, 'Forecast fails');
  say('  the worker: the answer of the server, or none');
  for (const does of ['refused', 'fails', 'unreadable', 'ended']) assert.equal(await page(does), next, does + ': the reading as it came, so the page asks Forecast itself');
  const giveUp = new AbortController(), waiting = page('silent', { signal: giveUp.signal });
  giveUp.abort();
  assert.equal(await waiting, next, 'a refresh that is given up does not wait');
  assert.deepEqual(copy((await page('answers')).forecastAnswers), { build: BUILD, answers: [{ key: 'k', advice: { payPeriodViews: [] } }] });
  say('  the page: takes over whatever happens to the worker');
  await inTheBrowser();
  say('answer aside: passed');
  process.exit(0);
})().catch(error => { process.stderr.write(error.stack + '\n'); process.exit(1); });
