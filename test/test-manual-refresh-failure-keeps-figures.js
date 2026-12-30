'use strict';
/* A failed manual refresh keeps the good figures on the page, under the date they already carry, and says it failed.
 * `node test/test-manual-refresh-failure-keeps-figures.js`
 * Before, the failure replaced a page of good figures with the full-page error and only Retry got out. The first load, with no
 * figures to keep, and a settlement whose outcome is not known still take the whole page. Invented data; the real page scripts.
 */
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { loadStackPage } = require('./lib/budget-page-harness');
const fixture = require('./fixtures/figures-inputs/stack-card-summary.json').data;
const at = '2026-08-20T22:30:00.000Z', overlay = fixture.liveOverlay;
const data = { ...fixture, liveOverlay: { ...overlay, observedAt: at, currentPeriodActuals: { ...overlay.currentPeriodActuals, lastSuccessfulSyncAt: at } } };

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const reply = (status, body) => Promise.resolve({ status, ok: status >= 200 && status < 300, headers: { get: () => null }, json: body });
const FAILURES = {
  'the server answers 502': () => reply(502, async () => ({})),
  'the connection drops': () => Promise.reject(new TypeError('Failed to fetch')),
  'the answer cannot be read': () => reply(200, () => Promise.reject(new SyntaxError('Unexpected token'))),
};
const noticeOf = page => page.document.created.find(el => 'data-boot-notice' in el.attributes);
const buttonOf = page => page.document.created.find(el => 'data-manual-refresh' in el.attributes);
async function press(button) { for (const fn of button.listeners.click) await fn({ preventDefault() {} }); await wait(40); }

async function open(storage = {}) {
  const page = await loadStackPage({ data, globals: { localStorage: { getItem: key => storage[key] ?? null, setItem() {}, removeItem() {} } } });
  assert.equal(page.status(), 'rendered');
  const site = { reads: 0, answer: null };
  page.sandbox.fetch = (url, options) => {
    if (!String(url).includes('/data.json')) return reply(200, async () => null);
    assert.equal(String(url), '/data.json?refresh=force');
    site.reads++;
    return site.answer(options.signal);
  };
  return { page, site, app: vm.runInContext('App', page.sandbox), buttons: () => page.document.created.filter(el => el.tagName === 'BUTTON') };
}
const drawn = page => ['waterfall', 'cards', 'credit'].map(name => page.blockHtml(name)).join('\n');

(async () => {
  for (const [name, answer] of Object.entries(FAILURES)) {
    const { page, site, app, buttons } = await open();
    const before = drawn(page), shown = app.data, updated = page.document.__root.querySelector('[data-stack-updated]').textContent;
    assert.match(updated, /Aug/, 'control: the page carries its own date');
    site.answer = answer;
    await press(buttonOf(page));
    const notice = noticeOf(page);
    assert.equal(notice.className, 'note-box', name + ': a notice beside the figures, not the full-page error');
    // A dropped connection is not a failed provider refresh, and the notice says which it was (#2517).
    const says = name === 'the connection drops' ? 'Connection lost' : 'Provider refresh failed';
    assert.ok(notice.textContent.startsWith(says + '. This page has not been updated. As at August 20 '), name + ': says what happened and how old the figures are');
    assert.doesNotMatch(notice.textContent, /unavailable/, name);
    assert.equal(app.data, shown, name + ': the same reading stays');
    assert.equal(drawn(page), before, name + ': every figure as it was');
    assert.equal(page.document.__root.querySelector('[data-stack-updated]').textContent, updated, name + ': its date does not move');
    assert.equal(buttonOf(page).disabled, false, name + ': refresh can be pressed again');
    assert.equal(page.document.__root.querySelector('[data-stack-said]').textContent, 'Not updated \u00b7', name + ': and the top line says so beside it');
    assert.equal(buttons().filter(el => el.textContent === 'Retry').length, 0, name + ': nothing to tap lies over the page');
    await press(buttonOf(page));
    assert.equal(site.reads, 2, name + ': the arrow asks for the manual refresh again');
    assert.equal(drawn(page), before, name + ': and a second failure keeps the figures too');
  }

  // The household cancels a manual refresh: the figures stay as well, and the notice says cancelled, not failed.
  const cancelled = await open();
  const before = drawn(cancelled.page);
  cancelled.site.answer = signal => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
  const waiting = press(buttonOf(cancelled.page));
  await wait(40);
  await press(cancelled.buttons().filter(el => el.textContent === 'Cancel').at(-1));
  await waiting;
  assert.equal(noticeOf(cancelled.page).className, 'note-box');
  assert.match(noticeOf(cancelled.page).textContent, /^Refresh cancelled\. This page has not been updated\. /);
  assert.equal(drawn(cancelled.page), before, 'cancelled: every figure as it was');

  // A settlement whose outcome cannot be confirmed still blocks the figures: they may no longer be right.
  const settling = await open({});
  const key = vm.runInContext('typeof SettlementSave', settling.page.sandbox);
  assert.equal(key, 'object');
  settling.page.sandbox.localStorage.getItem = () => '{"broken":';
  settling.site.answer = FAILURES['the server answers 502'];
  await press(buttonOf(settling.page));
  assert.equal(noticeOf(settling.page).className, 'note-box crit', 'an unreadable settlement marker keeps the full-page stop');
  assert.match(noticeOf(settling.page).textContent, /^Assignment outcome needs reconciliation\. Figures remain unavailable\./);

  // The first load has nothing to keep.
  const cold = await loadStackPage({ data, globals: { fetch: () => reply(502, async () => ({})) } });
  assert.equal(noticeOf(cold).className, 'note-box crit');
  assert.match(noticeOf(cold).textContent, /^Current data could not be loaded\. Figures remain unavailable\./);
  console.log('PASS a failed manual refresh keeps the figures on the page, at their own date');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
