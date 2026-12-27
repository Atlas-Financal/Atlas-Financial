'use strict';
/* After an update, Back never shows the page of one release run by the scripts of another (#2512).
 * `node test/test-back-after-update.js`
 *
 * The page is served no-store and its scripts `private, no-cache` (server.js). An ordinary open or a reload asks the server
 * about every script. Back does not: the browser reads the page anew and takes the scripts from its own store unasked. This
 * test plays that with the real public/app.js in a small browser: one store of scripts and one localStorage shared by the
 * tabs, and a server whose release changes. Each release's app.js is the real source with its release written in front, so
 * the test knows which scripts run. Invented releases only, no figures.
 *
 * Failure it detects: a page after Back that asks for its figures while its scripts are of another release; any notice for
 * that; a second load where nothing changed; a page that keeps loading itself.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
const ONE = '1111111', TWO = '2222222';

// how: 'navigate' and 'reload' ask the server about the script; 'back_forward' takes the stored one, asked or not.
function browser({ storage = true, timing = true, stuck = false } = {}) {
  const server = { release: ONE };
  const store = new Map(), kept = new Map();
  const file = () => `globalThis.scriptRelease = '${server.release}';\n${source}`;
  function load(how) {
    const label = server.release ? `Running commit ${server.release}` : 'Running build unavailable';
    if (how !== 'back_forward' || !store.has('/app.js')) store.set('/app.js', file());
    let reloads = 0;
    const touched = [];
    const context = vm.createContext({ Intl, console,
      addEventListener() {},
      document: { getElementById: () => null, addEventListener() {}, querySelector: selector => (touched.push(selector), selector === '.running-build' ? { textContent: ` ${label}\n` } : null) },
      location: { reload: () => { reloads++; } },
      ...(timing ? { performance: { getEntriesByType: type => (type === 'navigation' ? [{ type: how }] : []) } } : {}),
      ...(storage ? { localStorage: { getItem: k => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, String(v)); } } } : {}),
    });
    vm.runInContext(store.get('/app.js'), context);
    touched.length = 0;
    // The real start-up. It ends at the first thing this small page does not have, unless it stopped before it.
    let went = true;
    try { vm.runInContext('App.boot()', context); went = false; } catch (error) { assert.equal(error.name, 'TypeError', error.stack); }
    return { page: server.release, scripts: context.scriptRelease, reloads, opened: went, touched };
  }
  // What the person ends on, with every load on the way there.
  function open(how) {
    const loads = [load(how)];
    while (loads.at(-1).reloads) { assert.ok(loads.length < 5, 'the page keeps loading itself'); loads.push(load(stuck ? how : 'reload')); }
    return { ...loads.at(-1), loads };
  }
  return { server, open, kept };
}

let passed = 0;
function check(label, fn) { fn(); passed++; console.log(`  PASS  ${label}`); }

check('Back reads the new page and the stored old scripts: loaded once more, and both are new', () => {
  const b = browser();
  const first = b.open('navigate');
  assert.deepEqual([first.page, first.scripts, first.loads.length, first.opened], [ONE, ONE, 1, true]);
  b.server.release = TWO;
  const back = b.open('back_forward');
  assert.deepEqual([back.loads[0].page, back.loads[0].scripts], [TWO, ONE], 'the case itself: page and scripts of two releases');
  assert.deepEqual([back.page, back.scripts, back.opened], [TWO, TWO, true], 'the page the person sees is of one release');
  assert.equal(back.loads.length, 2, 'one more load, not two');
  assert.deepEqual([back.loads[0].opened, back.loads[0].touched], [false, ['.running-build']],
    'the first load stops before it opens anything: no notice, no figures, the loading screen untouched');
  const again = b.open('back_forward');
  assert.deepEqual([again.page, again.scripts, again.loads.length], [TWO, TWO, 1], 'the next Back is an ordinary one');
});

check('Back with no update, and an ordinary open or a reload after one: a single load', () => {
  const b = browser();
  b.open('navigate');
  assert.equal(b.open('back_forward').loads.length, 1);
  for (const how of ['navigate', 'reload']) {
    b.server.release = b.server.release === ONE ? TWO : ONE;
    const page = b.open(how);
    assert.deepEqual([page.page === page.scripts, page.loads.length, page.opened], [true, 1, true], how);
  }
});

check('another tab took the update: its scripts are in the one store, so Back in this tab is already new', () => {
  const b = browser();
  b.open('navigate'); b.server.release = TWO; b.open('navigate');
  const back = b.open('back_forward');
  assert.deepEqual([back.page, back.scripts, back.loads.length], [TWO, TWO, 1]);
});

check('a release taken back is a change too', () => {
  const b = browser(); b.server.release = TWO; b.open('navigate'); b.server.release = ONE;
  const back = b.open('back_forward');
  assert.deepEqual([back.page, back.scripts, back.loads.length], [ONE, ONE, 2]);
});

check('a browser that calls the second load a Back as well: it still ends after one', () => {
  const b = browser({ stuck: true }); b.open('navigate'); b.server.release = TWO;
  const back = b.open('back_forward');
  assert.deepEqual([back.loads.length, back.opened], [2, true]);
});

check('no storage, no timing, nothing remembered or no release on the page: it opens as before', () => {
  for (const without of [{ storage: false }, { timing: false }]) {
    const b = browser(without); b.open('navigate'); b.server.release = TWO;
    const back = b.open('back_forward');
    assert.deepEqual([back.loads.length, back.opened], [1, true]);
  }
  const cleared = browser(); cleared.open('navigate'); cleared.kept.clear(); cleared.server.release = TWO;
  assert.equal(cleared.open('back_forward').loads.length, 1);
  const unknown = browser(); unknown.open('navigate'); unknown.server.release = null;
  const back = unknown.open('back_forward');
  assert.deepEqual([back.loads.length, back.opened], [1, true]);
});

console.log(`\nAll ${passed} checks passed.`);
