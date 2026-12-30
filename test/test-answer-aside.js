'use strict';
/* A changed reading arrives while the page is open: Forecast is asked in a worker (public/answer-aside.js), the page itself does not run
 * it, and it shows to the letter what it shows when it works the same reading out itself. Here without a browser; the real page in Chromium
 * is test/browser-answer-aside.js, in the phone layout job.
 *   1. The worker's half, without a browser: the server's own answer to the same question (scripts/page-answer.js), and none when the
 *      build changed under the open page, when a script is missing or when Forecast fails.
 *   2. The page's half, without a browser: a worker that is refused, fails, sends something unreadable or ends without a word, and a refresh
 *      that is given up, all hand the reading back as it came, once, with the worker ended.
 * Any failure blocks. Invented figures only. `node test/test-answer-aside.js` */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const PageAnswer = require('../scripts/page-answer');
const { indexScripts } = require('./lib/page-scripts');
const { BUILD, first, next } = require('./fixtures/answer-aside-readings');

const PUBLIC = path.join(__dirname, '..', 'public');
const source = fs.readFileSync(path.join(PUBLIC, 'answer-aside.js'), 'utf8');
const copy = value => JSON.parse(JSON.stringify(value));
const say = console.log.bind(console);
const SCRIPTS = indexScripts().filter(name => /^(?:display-name|forecast[a-z-]*|stack-shell)\.js$/.test(name)).map(name => '/' + name);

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
  say('answer aside: passed');
  process.exit(0);
})().catch(error => { process.stderr.write(error.stack + '\n'); process.exit(1); });
