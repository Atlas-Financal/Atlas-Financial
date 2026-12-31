'use strict';
/* A refresh that did not arrive says why: the connection was lost, the refresh is still running, or it failed (#2517).
 * `node test/test-offline-words.js`
 * Before, a lost connection read "Provider refresh failed." and a refresh that was still running at the end of the wait read
 * "Refresh status could not be confirmed." Each case below is one way a refresh ends without new figures; the figures on the
 * page stay in every one, under their own time, and the top line says "Not updated" beside it; the arrow there tries again. Invented data; the real page scripts; the wait runs on a test clock.
 */
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { loadStackPage } = require('./lib/budget-page-harness');
const fixture = require('./fixtures/figures-inputs/stack-card-summary.json').data;
const at = '2026-08-20T22:30:00.000Z', overlay = fixture.liveOverlay;
const data = { ...fixture, liveOverlay: { ...overlay, observedAt: at, currentPeriodActuals: { ...overlay.currentPeriodActuals, lastSuccessfulSyncAt: at } } };

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const answer = (status, headers = {}, body = async () => ({})) => () => Promise.resolve({ status, ok: status >= 200 && status < 300,
  headers: new Headers(headers), json: body });
const dropped = () => Promise.reject(new TypeError('Failed to fetch'));
const cutOff = async () => { throw new TypeError('network error'); };  // the body ends in the middle: what a browser's json() rejects with
const running = (status = 200) => answer(status, { 'X-Atlas-Refresh-State': 'running' }, async () => structuredClone(data));
const stalled = signal => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true }));
const noticeOf = page => page.document.created.find(el => 'data-boot-notice' in el.attributes);
const buttons = (page, text) => page.document.created.filter(el => el.tagName === 'BUTTON' && el.textContent === text);
const drawn = page => ['waterfall', 'cards', 'credit'].map(name => page.blockHtml(name)).join('\n');

// `force` answers the pressed refresh. `polls` answers the status reads in turn, the last one again and again; each wait
// passes at once and moves the page's clock by its length, so the whole four minutes run in a moment.
async function press({ force, polls = [], navigator }) {
  let now = Date.now(), reads = 0;
  const page = await loadStackPage({ data, globals: {
    Date: class extends Date { static now() { return now; } },
    setTimeout: (fn, ms) => setTimeout(() => { if (ms >= 100 && ms <= 8000) now += ms; fn(); }, ms <= 8000 ? 1 : ms),
    ...(navigator ? { navigator } : {}),
  } });
  assert.equal(page.status(), 'rendered');
  const app = vm.runInContext('App', page.sandbox), before = drawn(page), shown = app.data;
  page.sandbox.fetch = (url, options) => {
    if (String(url).includes('refresh=force')) return force(options.signal);
    if (String(url).includes('refresh=status')) return polls[Math.min(reads++, polls.length - 1)](options.signal);
    return answer(200, {}, async () => null)();
  };
  for (const fn of page.document.created.find(el => 'data-manual-refresh' in el.attributes).listeners.click) fn({ preventDefault() {} });
  const started = now;
  const first = polls.length ? 'Refresh running in the background. ' : 'Refreshing… ';
  for (let i = 0; i < 400; i++) {
    // A transport notice can be an interim quiet state: the existing job is still listened to.
    const text = noticeOf(page).textContent;
    const listening = polls.length && (text.startsWith('Connection lost.') || text.startsWith('Refresh status could not be confirmed.'))
      && now - started < 245000 && polls.some(poll => poll === dropped || poll === stalled)
      && !(polls.at(-1) !== dropped && polls.at(-1) !== stalled && !text.startsWith('Connection lost.'));
    if (i >= 5 && text !== first && !listening && noticeOf(page).className === 'note-box') break;
    await wait(5);
  }
  const words = noticeOf(page).textContent, ended = reads;
  assert.equal(noticeOf(page).className, 'note-box', 'a sentence beside the figures, not the full page');
  assert.equal(page.document.__root.querySelector('[data-stack-said]').textContent, 'Not updated \u00b7', 'the top line says it to everyone');
  assert.match(page.document.__root.querySelector('[data-stack-updated]').textContent, /^Aug 20, /, 'beside the time of the figures shown');
  assert.equal(page.document.created.find(el => 'data-manual-refresh' in el.attributes).disabled, false, 'and the arrow can try again');
  assert.equal(buttons(page, 'Retry').length + buttons(page, 'Check for updated data').length, 0, 'nothing to tap lies over the page');
  assert.equal(drawn(page), before, 'every figure as it was');
  assert.equal(app.data, shown, 'the same reading stays');
  await wait(60);
  assert.equal(reads, ended, 'nothing is asked after the page has said how it ended');
  return { words, reads, page };
}
const FAILED = /^Provider refresh failed\. This page has not been updated\. As at August 20 /;
const LOST = /^Connection lost\. This page has not been updated\. As at August 20 /;
const UNCONFIRMED = 'Refresh status could not be confirmed. This page has not been updated. ';

let passed = 0;
async function check(label, fn) { await fn(); passed++; console.log(`  PASS  ${label}`); }

(async () => {
  await check('refresh pressed while offline, or with the server out of reach: Connection lost', async () => {
    assert.match((await press({ force: dropped })).words, LOST);
  });
  await check('the answer breaks off in the middle: Connection lost', async () => {
    assert.match((await press({ force: answer(200, {}, cutOff) })).words, LOST);
  });
  await check('the phone loses its signal and the wait runs out without an answer: Connection lost', async () => {
    // The page's own three-minute limit, on a device that says it has no connection; with a connection it is a failure.
    const none = () => Promise.reject(new DOMException('aborted', 'AbortError'));
    assert.match((await press({ force: none, navigator: { userAgent: 'node', onLine: false } })).words, LOST);
    assert.match((await press({ force: none, navigator: { userAgent: 'node', onLine: true } })).words, FAILED);
  });
  await check('the server answers with an error, or with something unreadable: still a failed refresh', async () => {
    for (const force of [answer(500), answer(503), answer(200, {}, async () => { throw new SyntaxError('Unexpected token'); })]) {
      assert.match((await press({ force })).words, FAILED);
    }
  });
  await check('accepted, then "running", then an error: the status could not be confirmed, not "running"', async () => {
    const { words, reads } = await press({ force: running(202), polls: [running(), running(), answer(500)] });
    assert.equal(words, UNCONFIRMED); assert.equal(reads, 3);
  });
  await check('accepted, one dropped read, then an error: not "Connection lost", the server did answer', async () => {
    assert.equal((await press({ force: running(202), polls: [dropped, answer(500)] })).words, UNCONFIRMED);
  });
  await check('still running when the wait ends: it says so, in the words the page already used', async () => {
    const { words, reads } = await press({ force: running(202), polls: [running()] });
    assert.equal(words, 'Refresh running in the background. This page has not been updated. ');
    assert.ok(reads > 50, 'the whole wait was played: ' + reads);
  });
  await check('running, then the connection goes and stays away: Connection lost; back again before the end: running', async () => {
    assert.equal((await press({ force: running(202), polls: [running(), dropped] })).words, 'Connection lost. This page has not been updated. ');
    assert.match((await press({ force: running(202), polls: [dropped, dropped, running()] })).words, /^Refresh running in the background\. This page/);
  });
  await check('reads that never answer until the wait ends: the status could not be confirmed', async () => {
    assert.equal((await press({ force: running(202), polls: [running(), stalled] })).words, UNCONFIRMED);
  });
  await check('an answer that holds the refresh back keeps its own words', async () => {
    const held = answer(200, { 'X-Atlas-Observation-Qualified': 'false' });
    assert.equal((await press({ force: running(202), polls: [dropped, held] })).words, 'Refresh withheld. This page has not been updated. ');
  });
  // Owner Dec 30: even a cold page whose background refresh is running has only the polite status and header arrow.
  await check('a started cold page has no visible update box or second button, including after failure', async () => {
    const cold = { ...fixture, liveOverlay: { applied: false, operatingPlan: 'unavailable' } };
    let failed = false;
    const page = await loadStackPage({ data: cold, globals: {
      setTimeout(fn, ms) { return setTimeout(fn, ms >= 500 && ms <= 4000 ? 5 : ms); },
      fetch(url) {
        if (String(url) === '/data.json?refresh=status' && failed) return answer(500)();
        if (String(url).startsWith('/data.json')) return answer(200, { 'X-Atlas-Refresh-State': 'running' }, async () => structuredClone(cold))();
        return answer(200, {}, async () => null)();
      },
    } });
    const waitFor = async predicate => { for (let i = 0; i < 200 && !predicate(); i++) await wait(5); assert.ok(predicate()); };
    const notice = noticeOf(page), said = () => page.document.__root.querySelector('[data-stack-said]').textContent;
    await waitFor(() => /^Updating/.test(said()) && notice.textContent.startsWith('Updating.'));
    assert.ok(notice.hasAttribute('data-said-above') && notice.getAttribute('role') === 'status', 'the cold status uses the quiet screen-reader-only treatment');
    assert.equal(buttons(page, 'Check for updated data').length, 0, 'the heading arrow is the only refresh control');
    const time = page.document.__root.querySelector('[data-stack-updated]').textContent;
    failed = true;
    await waitFor(() => /^Not updated/.test(said()));
    assert.ok(notice.hasAttribute('data-said-above') && notice.className === 'note-box', 'failure on a started page remains polite and quiet');
    assert.equal(buttons(page, 'Retry').length + buttons(page, 'Check for updated data').length, 0);
    assert.equal(page.document.__root.querySelector('[data-stack-updated]').textContent, time);
    const arrow = page.document.created.find(el => 'data-manual-refresh' in el.attributes);
    assert.equal(arrow.disabled, false);
    // A retry from the already-started cold page also stays on the page, not on a visible boot box.
    failed = false;
    for (const fn of arrow.listeners.click) fn({ preventDefault() {} });
    await waitFor(() => /^Updating/.test(said()) && /Refresh running in the background|Refreshing/.test(notice.textContent));
    assert.ok(notice.hasAttribute('data-said-above') && notice.className === 'note-box');
    assert.equal(buttons(page, 'Retry').length + buttons(page, 'Check for updated data').length, 0);
    failed = true;
    await waitFor(() => /^Not updated/.test(said()));
  });
  await check('the first opening, with no figures yet, says what it said: the data could not be loaded', async () => {
    for (const fetch of [dropped, answer(500)]) {
      const page = await loadStackPage({ data, globals: { fetch } });
      assert.equal(noticeOf(page).className, 'note-box crit');
      assert.equal(noticeOf(page).textContent, 'Current data could not be loaded. Figures remain unavailable. ');
      // Refresh pressed on that page: still no figures, and the reason is the one that is true.
      for (const fn of page.document.created.find(el => 'data-manual-refresh' in el.attributes).listeners.click) fn({ preventDefault() {} });
      await wait(40);
      assert.equal(noticeOf(page).textContent, (fetch === dropped ? 'Connection lost.' : 'Provider refresh failed.') + ' Figures remain unavailable. ');
    }
  });
  console.log(`\nAll ${passed} checks passed.`);
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
