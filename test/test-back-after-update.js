'use strict';
/* After an update, Back never shows the page of one release run by the scripts of another without saying so (#2512).
 * `node test/test-back-after-update.js`
 *
 * The page is served no-store and its scripts `private, no-cache` (server.js). An ordinary open or a reload asks the server
 * about every script. Back does not: the browser reads the page anew and takes the scripts from its own store unasked, or it
 * brings the whole old document back. This test plays both with the real public/app.js in a small browser: one store of
 * scripts and one localStorage shared by the tabs, and a server whose release changes. Each release's app.js is the real
 * source with its release written in front, so the test knows which scripts run. Invented releases only, no figures.
 *
 * Failure it detects: a page after Back whose scripts are of another release than the server's, with no notice; a notice
 * where nothing changed; a page that reloads itself or asks for figures.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
const ONE = '1111111', TWO = '2222222';
const flush = () => new Promise(resolve => setImmediate(resolve));

function browser({ storage = true, timing = true } = {}) {
  const server = { release: ONE, down: false };
  const store = new Map(), kept = new Map();
  let now = 1000000;
  const file = () => `globalThis.scriptRelease = '${server.release}';\n${source}`;
  // how: 'navigate' and 'reload' ask the server about the script; 'back_forward' takes the stored one, asked or not.
  function open(how) {
    const label = `Running commit ${server.release}`;
    if (how !== 'back_forward' || !store.has('/app.js')) store.set('/app.js', file());
    const windowEvents = {}, documentEvents = {}, requests = [], notices = [];
    let reloads = 0;
    const node = () => ({ children: [], textContent: '', setAttribute() {}, append(...c) { this.children.push(...c); },
      addEventListener(k, fn) { this[k] = fn; }, remove() { notices.splice(notices.indexOf(this), 1); } });
    const doc = { visibilityState: 'visible', getElementById: () => null, querySelector: () => ({ textContent: label }),
      createElement: node, body: { append: n => notices.push(n) }, addEventListener: (k, fn) => { documentEvents[k] = fn; } };
    const context = vm.createContext({ document: doc, Intl, AbortController, setTimeout: () => 0, clearTimeout() {},
      Date: class extends Date { static now() { return now; } },
      addEventListener: (k, fn) => { windowEvents[k] = fn; },
      fetch: async url => { requests.push(url); if (server.down) throw new TypeError('Failed to fetch');
        const text = `Running commit ${server.release}`; return { ok: true, headers: { get: () => 'text/html' }, text: async () => text }; },
      DOMParser: class { parseFromString(text) { return { querySelector: () => ({ textContent: text }) }; } },
      confirm: () => true, location: { reload: () => { reloads++; } },
      ...(timing ? { performance: { getEntriesByType: type => (type === 'navigation' ? [{ type: how }] : []) } } : {}),
      ...(storage ? { localStorage: { getItem: k => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, String(v)); } } } : {}),
    });
    vm.runInContext(store.get('/app.js'), context);
    vm.runInContext('watchBudgetRelease()', context);
    return { requests, notices, page: label.slice(-7), scripts: context.scriptRelease,
      get reloads() { return reloads; },
      see: state => { doc.visibilityState = state; documentEvents.visibilitychange?.(); },
      // The browser brings the whole document back, scripts and all.
      restore: () => windowEvents.pageshow?.({ persisted: true }),
    };
  }
  return { server, open, wait: seconds => { now += seconds * 1000; } };
}

let passed = 0;
async function check(label, fn) { await fn(); passed++; console.log(`  PASS  ${label}`); }

(async () => {
  await check('Back reads the new page and runs the stored old scripts: the page says an update is there', async () => {
    const b = browser();
    const first = b.open('navigate'); await flush();
    assert.deepEqual([first.page, first.scripts, first.notices.length, first.requests.length], [ONE, ONE, 0, 0]);
    b.server.release = TWO;
    const back = b.open('back_forward'); await flush();
    assert.deepEqual([back.page, back.scripts], [TWO, ONE], 'the case itself: page and scripts of two releases');
    assert.equal(back.notices.length, 1, 'the page says so');
    assert.match(back.notices[0].children[0].textContent, /^An Atlas update is available\./);
    assert.deepEqual(back.requests, ['/index.html'], 'one look at the page, no figures asked for');
    assert.equal(back.reloads, 0, 'nothing reloads by itself');
    // It stays until the person reloads: another look finds the same release as the label, not as the scripts.
    b.wait(60); back.see('hidden'); back.see('visible'); await flush();
    assert.equal(back.notices.length, 1, 'a later check does not take the notice away');
    back.notices[0].children[1].click(); assert.equal(back.reloads, 1);
    const after = b.open('reload'); await flush();
    assert.deepEqual([after.page, after.scripts, after.notices.length], [TWO, TWO, 0]);
    const again = b.open('back_forward'); await flush();
    assert.deepEqual([again.page, again.scripts, again.notices.length, again.requests.length], [TWO, TWO, 0, 0]);
  });

  await check('Back with no update, an ordinary open after one, and Back after another tab took it: quiet', async () => {
    const b = browser();
    b.open('navigate'); await flush();
    const same = b.open('back_forward'); await flush();
    assert.deepEqual([same.scripts, same.notices.length, same.requests.length], [ONE, 0, 0]);
    b.server.release = TWO;
    const other = b.open('navigate'); await flush();
    assert.deepEqual([other.page, other.scripts, other.notices.length, other.requests.length], [TWO, TWO, 0, 0]);
    const back = b.open('back_forward'); await flush();
    assert.deepEqual([back.page, back.scripts, back.notices.length, back.requests.length], [TWO, TWO, 0, 0]);
  });

  await check('a release taken back is a change too', async () => {
    const b = browser(); b.server.release = TWO; b.open('navigate'); b.server.release = ONE;
    const back = b.open('back_forward'); await flush();
    assert.deepEqual([back.page, back.scripts, back.notices.length], [ONE, TWO, 1]);
  });

  await check('the whole old document comes back seconds after its last check: it is compared at once', async () => {
    const b = browser();
    const page = b.open('navigate');
    b.wait(60); page.see('hidden'); page.see('visible'); await flush();
    assert.deepEqual([page.requests.length, page.notices.length], [1, 0], 'checked, nothing new');
    b.server.release = TWO; b.wait(5);
    page.restore(); await flush();
    assert.deepEqual([page.requests.length, page.notices.length], [2, 1], 'five seconds later: asked, and said');
    // Shown before it is visible: the check waits for the moment it can be seen, not for the fifteen seconds.
    const later = b.open('navigate'); b.wait(60); later.see('hidden'); later.see('visible'); await flush();
    b.server.release = ONE; b.wait(1);
    later.see('hidden'); later.restore(); await flush();
    assert.equal(later.requests.length, 1, 'a hidden page asks nothing');
    later.see('visible'); await flush();
    assert.deepEqual([later.requests.length, later.notices.length], [2, 1]);
  });

  await check('switching to the page and away again within fifteen seconds still asks once', async () => {
    const b = browser(), page = b.open('navigate');
    for (let i = 0; i < 4; i++) { b.wait(1); page.see('hidden'); page.see('visible'); await flush(); }
    assert.equal(page.requests.length, 1);
  });

  await check('no connection, no storage or no timing: the page stays as it is, without a word', async () => {
    const b = browser(); b.open('navigate'); b.server.release = TWO; b.server.down = true;
    const offline = b.open('back_forward'); await flush();
    assert.equal(offline.notices.length, 0);
    b.server.down = false; b.wait(20); offline.see('hidden'); offline.see('visible'); await flush();
    assert.equal(offline.notices.length, 1, 'said as soon as the server answers again');
    for (const without of [{ storage: false }, { timing: false }]) {
      const c = browser(without); c.open('navigate'); c.server.release = TWO;
      const back = c.open('back_forward'); await flush();
      assert.deepEqual([back.notices.length, back.reloads], [0, 0]);
    }
  });

  console.log(`\nAll ${passed} checks passed.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
