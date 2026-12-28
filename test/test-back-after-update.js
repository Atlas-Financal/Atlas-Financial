'use strict';
/* After an update, Back never shows the page of one release run by the scripts of another (#2512).
 * `node test/test-back-after-update.js`
 *
 * The page is served no-store and its scripts `private, no-cache` (server.js). An ordinary open or a reload asks the server
 * about every script. Back does not: the browser reads the page anew and takes the scripts from its own store unasked. This
 * test plays that with the real public/app.js in a small browser: one store of scripts, one localStorage and one clock shared
 * by the tabs, and a server whose release changes. /app.js stands for the scripts before the start-up, /last.js for those
 * after it. Each release's app.js is the real source with its release written in front, so the test knows which scripts run.
 * A load is played in two halves, so that it can be left in the middle or run beside another tab's. Invented releases only.
 *
 * Failure it detects: a page after Back that asks for its figures while one of its scripts is of another release, also after
 * an extra load that was cut short and with two tabs at once; any notice for that; a second load where nothing changed; a
 * page that keeps loading itself; a page that stays loading because a request for a script, or the load itself, never ends.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
const ONE = '1111111', TWO = '2222222';
const settle = () => new Promise(resolve => setImmediate(resolve));

// how: 'navigate' and 'reload' ask the server about each script; 'back_forward' takes the stored one, asked or not.
function browser({ storage = true, timing = true, stuck = false } = {}) {
  const server = { release: ONE, reachable: true, silent: false, loads: true };
  const store = new Map(), kept = new Map();
  let clock = 1000;
  class Clock extends Date { static now() { return clock; } }
  function ask(file) {
    if (!server.reachable) throw new TypeError('no connection');
    store.set(file, server.release);
  }
  function start(how, { slowStart = false } = {}) {
    const began = clock += 10, page = server.release, scripts = {}, touched = [], atLoad = [];
    const label = page ? `Running commit ${page}` : 'Running build unavailable';
    let left = false, reloads = 0, waiting = [];
    const take = file => { if (how !== 'back_forward' || !store.has(file)) ask(file); scripts[file] = store.get(file); clock += 10; };
    const context = vm.createContext({ Intl, console, Date: Clock, AbortController,
      setTimeout: (fn, ms) => waiting.push({ fn, ms }), clearTimeout: id => { if (waiting[id - 1]) waiting[id - 1].fn = null; },
      addEventListener: (type, fn) => { if (type === 'load') atLoad.push(fn); },
      document: { getElementById: () => null, addEventListener() {}, get documentElement() { touched.push('start-up'); return undefined; }, scripts: [{ src: '/app.js' }, { src: '' }, { src: '/last.js' }],
        querySelector: selector => (touched.push(selector), selector === '.running-build' ? { textContent: ` ${label}\n` } : null) },
      location: { reload: () => { if (!left) reloads++; } },
      fetch: async (file, options) => {
        assert.equal(options.cache, 'no-cache', 'the store itself is renewed');
        await settle();
        if (left || server.silent) return new Promise(() => {});
        ask(file); clock += 10;
        return { ok: true };
      },
      ...(timing ? { performance: { now: () => clock - began, getEntriesByType: type => (type === 'navigation' ? [{ type: how }] : []) } } : {}),
      ...(storage ? { localStorage: { getItem: k => kept.get(k) ?? null, setItem: (k, v) => { if (storage === 'full') throw new Error('full'); kept.set(k, String(v)); } } } : {}),
    });
    take('/app.js');
    vm.runInContext(source, context);
    touched.length = 0;
    // The real start-up. It ends at the first thing this small page does not have, unless it stopped before it.
    let opened = null;
    function boot() {
      opened = true;
      try { vm.runInContext('App.boot()', context); opened = false; } catch (error) { assert.equal(error.name, 'TypeError', error.stack); }
    }
    if (!slowStart) boot();
    return {
      leave() { left = true; },
      async end() {
        if (slowStart) boot();
        take('/last.js');
        if (server.loads) for (const fn of atLoad) fn();
        for (let i = 0; i < 6; i++) await settle();
        return this.now();
      },
      // Lets the page's own waits run out, as time passing does. Returns how long they were.
      async elapse() {
        const due = waiting.filter(wait => wait.fn);
        waiting = [];
        for (const wait of due) { try { wait.fn(); } catch (error) { assert.equal(error.name, 'TypeError', error.stack); } }
        for (let i = 0; i < 6; i++) await settle();
        return due.map(wait => wait.ms);
      },
      // `opened`: the start-up went on in this document, at once or after giving the renewal up.
      now() {
        return { page, scripts: scripts['/app.js'] === scripts['/last.js'] ? scripts['/app.js'] : 'mixed', reloads,
          opened: opened || touched.includes('start-up'), touched };
      },
    };
  }
  // What the person ends on, with every load on the way there.
  async function finish(first) {
    const loads = [await first.end()];
    while (loads.at(-1).reloads) { assert.ok(loads.length < 5, 'the page keeps loading itself'); loads.push(await start(stuck ? 'back_forward' : 'reload').end()); }
    return { ...loads.at(-1), loads };
  }
  return { server, start, finish, open: how => finish(start(how)), kept };
}
const seen = page => [page.page, page.scripts, page.loads.length, page.opened];

let passed = 0;
async function check(label, fn) { await fn(); passed++; console.log(`  PASS  ${label}`); }

// A start-up given up to from a request's own answer ends where this small page ends, as one called directly does.
process.on('unhandledRejection', error => assert.equal(error.name, 'TypeError', error.stack));

(async () => {
  await check('Back reads the new page and the stored old scripts: loaded once more, and both are new', async () => {
    const b = browser();
    assert.deepEqual(seen(await b.open('navigate')), [ONE, ONE, 1, true]);
    b.server.release = TWO;
    const back = await b.open('back_forward');
    assert.deepEqual([back.loads[0].page, back.loads[0].scripts], [TWO, ONE], 'the case itself: page and scripts of two releases');
    assert.deepEqual(seen(back), [TWO, TWO, 2, true], 'the page the person sees is of one release, after one more load');
    assert.deepEqual([back.loads[0].opened, back.loads[0].touched], [false, ['.running-build']],
      'the first load stops before it opens anything: no notice, no figures, the loading screen untouched');
    assert.deepEqual(seen(await b.open('back_forward')), [TWO, TWO, 1, true], 'the next Back is an ordinary one');
  });

  await check('Back with no update, and an ordinary open or a reload after one: a single load', async () => {
    const b = browser();
    await b.open('navigate');
    assert.deepEqual(seen(await b.open('back_forward')), [ONE, ONE, 1, true]);
    for (const how of ['navigate', 'reload']) {
      const next = b.server.release = b.server.release === ONE ? TWO : ONE;
      assert.deepEqual(seen(await b.open(how)), [next, next, 1, true], how);
    }
  });

  await check('another tab took the update: its scripts are in the one store, so Back in this tab is already new', async () => {
    const b = browser();
    await b.open('navigate'); b.server.release = TWO; await b.open('navigate');
    assert.deepEqual(seen(await b.open('back_forward')), [TWO, TWO, 1, true]);
  });

  await check('a release taken back is a change too', async () => {
    const b = browser(); b.server.release = TWO; await b.open('navigate'); b.server.release = ONE;
    assert.deepEqual(seen(await b.open('back_forward')), [ONE, ONE, 2, true]);
  });

  await check('the person leaves during the extra load and goes Back again: page and scripts are of one release', async () => {
    for (const when of ['before its scripts are asked about', 'while they are asked about', 'during the reload']) {
      const b = browser(); await b.open('navigate'); b.server.release = TWO;
      const first = b.start('back_forward');
      if (when.startsWith('before')) first.leave();
      else if (when.startsWith('while')) { const ending = first.end(); first.leave(); await ending; }
      else { await first.end(); b.start('reload').leave(); }
      const again = await b.open('back_forward');
      assert.deepEqual([again.page, again.scripts, again.opened], [TWO, TWO, true], when);
      assert.ok(again.loads.length <= 2, when);
    }
  });

  await check('a request for a script that never ends: one limit, then this same page starts as it always has', async () => {
    const b = browser(); await b.open('navigate'); b.server.release = TWO; b.server.silent = true;
    const first = b.start('back_forward');
    const held = await first.end();
    assert.deepEqual([held.opened, held.reloads], [false, 0], 'still waiting for the scripts');
    assert.deepEqual(await first.elapse(), [5000], 'one limit over the whole renewal');
    const after = first.now();
    assert.deepEqual([after.opened, after.reloads, after.scripts], [true, 0, ONE], 'no reload: the start-up of an ordinary page');
    b.server.silent = false;
    assert.deepEqual(seen(await b.open('back_forward')), [TWO, TWO, 2, true], 'the next Back asks again');
  });

  await check('a request for a script that fails: the page starts at once, without a reload', async () => {
    const b = browser(); await b.open('navigate'); b.server.release = TWO;
    const first = b.start('back_forward');
    b.server.reachable = false;
    const after = await first.end();
    assert.deepEqual([after.opened, after.reloads], [true, 0]);
    assert.deepEqual(await first.elapse(), [], 'the limit is taken down with it');
    b.server.reachable = true;
    assert.deepEqual(seen(await b.open('back_forward')), [TWO, TWO, 2, true]);
  });

  await check('a page whose load never ends: the same limit starts it', async () => {
    const b = browser(); await b.open('navigate'); b.server.release = TWO; b.server.loads = false;
    const first = b.start('back_forward');
    assert.equal((await first.end()).opened, false);
    await first.elapse();
    assert.deepEqual([first.now().opened, first.now().reloads], [true, 0]);
  });

  await check('Back and Forward five times over updates: each time one more load at most, and one release', async () => {
    const b = browser(); await b.open('navigate');
    for (let time = 0; time < 5; time++) {
      const next = b.server.release = b.server.release === ONE ? TWO : ONE;
      assert.deepEqual(seen(await b.open('back_forward')), [next, next, 2, true], 'Back ' + time);
      assert.deepEqual(seen(await b.open('back_forward')), [next, next, 1, true], 'Forward ' + time);
    }
  });

  await check('an ordinary open that is left before its last scripts arrived is not taken for a whole one', async () => {
    const b = browser(); await b.open('navigate'); b.server.release = TWO;
    b.start('navigate').leave();
    assert.deepEqual(seen(await b.open('back_forward')), [TWO, TWO, 2, true]);
    b.server.release = ONE; b.start('navigate').leave(); b.server.release = TWO; // Tried and taken back in between.
    assert.deepEqual(seen(await b.open('back_forward')), [TWO, TWO, 2, true]);
  });

  await check('two tabs go Back together: neither runs old scripts', async () => {
    const together = browser(); await together.open('navigate'); together.server.release = TWO;
    const [a, c] = [together.start('back_forward'), together.start('back_forward')];
    for (const page of await Promise.all([together.finish(a), together.finish(c)])) assert.deepEqual(seen(page), [TWO, TWO, 2, true]);
    // The second tab took its first scripts from the store while the first tab was still asking, and starts up after it is done.
    const later = browser(); await later.open('navigate'); later.server.release = TWO;
    const first = later.start('back_forward'), second = later.start('back_forward', { slowStart: true });
    assert.deepEqual(seen(await later.finish(first)), [TWO, TWO, 2, true]);
    assert.deepEqual(seen(await later.finish(second)), [TWO, TWO, 2, true]);
  });

  await check('a browser that calls the second load a Back as well: it still ends after one', async () => {
    const b = browser({ stuck: true }); await b.open('navigate'); b.server.release = TWO;
    assert.deepEqual(seen(await b.open('back_forward')), [TWO, TWO, 2, true]);
  });

  await check('no storage, no timing or no release on the page: it opens as before', async () => {
    for (const without of [{ storage: false }, { storage: 'full' }, { timing: false }]) {
      const b = browser(without); await b.open('navigate'); b.server.release = TWO;
      const back = await b.open('back_forward');
      assert.deepEqual([back.loads.length, back.opened], [1, true]);
    }
    const unknown = browser(); await unknown.open('navigate'); unknown.server.release = null;
    const back = await unknown.open('back_forward');
    assert.deepEqual([back.loads.length, back.opened], [1, true]);
  });

  await check('a store that was cleared: the scripts are asked about once, then Back is ordinary again', async () => {
    const b = browser(); await b.open('navigate'); b.kept.clear(); b.server.release = TWO;
    assert.deepEqual(seen(await b.open('back_forward')), [TWO, TWO, 2, true]);
    assert.deepEqual(seen(await b.open('back_forward')), [TWO, TWO, 1, true]);
  });

  console.log(`\nAll ${passed} checks passed.`);
})().catch(error => { console.error(error); process.exit(1); });
