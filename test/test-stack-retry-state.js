'use strict';
/* The Budget page has one failure surface of its own, and no other page to hand over to (C1 S6).
 * `node test/test-stack-retry-state.js`
 *
 * Until C1 S6 a failure in the Stack shell removed itself and let the classic page show; the route to that page,
 * ?view=classic, is gone. Now a failure to draw shows the page's own retry state (a message and a Retry button that
 * reloads) and the page reads fell-back. This proves, on the invented household and the page's real scripts:
 *   1. a ?view=classic request is the Stack page like any other: the shell reads no "view" from the address;
 *   2. when the shell's own Forecast call throws, #stack-root holds the retry state and its Retry button reloads;
 *   3. a later draw that throws shows the same state, and nothing draws after it;
 *   4. the shell names no classic fall-back: no "classic" route or fall-back is left in stack-shell.js or index.html.
 */
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadStackPage } = require('./lib/budget-page-harness');
const fixture = require('./fixtures/savings-daily-consumer-data');
const F = require('../public/forecast.js');

let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };

(async () => {
  console.log('1. any ?view= value is the Stack page');
  for (const search of ['', '?view=classic', '?view=stack', '?view=anything']) {
    const page = await loadStackPage({ data: fixture(), globals: { location: { pathname: '/', search, hash: '',
      href: 'http://stack-page.test/' + search, reload() {} } } });
    ok(page.status() === 'rendered' && page.blockHtml('waterfall').length > 200,
      'the address "/' + search + '" renders the Stack page', page.status());
  }

  console.log('2. the shell fails while starting its draw: the retry state, with a Retry that reloads');
  let reloads = 0;
  const failing = await loadStackPage({ data: fixture(),
    globals: { location: { pathname: '/', search: '', hash: '', href: 'http://stack-page.test/', reload() { reloads++; } } },
    Forecast: Object.assign({}, F, { recommend: (...args) => {
      if (/stack-shell\.js/.test(new Error().stack)) throw new Error('forced');
      return F.recommend(...args);
    } }) });
  ok(failing.status() === 'fell-back', 'the page reads fell-back', failing.status());
  const root = failing.document.__root;
  ok(!!root && /data-stack-retry-state/.test(root.innerHTML) && /Retry/.test(root.innerHTML),
    'the Stack page root holds its own retry state, with a Retry button');
  const retry = root.querySelector('[data-stack-retry]');
  ok(retry.listeners.click && retry.listeners.click.length === 1, 'the Retry button has one click handler');
  retry.listeners.click[0]({});
  ok(reloads === 1, 'pressing Retry reloads the page');
  ok(!/classic/i.test(root.innerHTML), 'the retry state names no other page');
  ok(failing.blockHtml('waterfall') === '' && failing.context() === null, 'no stale figures are left to read');

  console.log('3. a later draw that throws shows the retry state and nothing draws after it');
  const later = await loadStackPage({ data: fixture() });
  const keys = later.periodKeys();
  ok(later.status() === 'rendered', 'the page rendered first');
  const lroot = later.document.__root;
  const original = lroot.querySelector;
  lroot.querySelector = function () { lroot.querySelector = original; throw new Error('a later draw fails'); };
  later.selectPeriod(keys.find(k => k !== later.selectedKey()));
  ok(later.status() === 'fell-back' && /data-stack-retry-state/.test(lroot.innerHTML), 'the later failure shows the retry state');
  ok(later.selectPeriod(keys[0]) === null, 'and a further press draws nothing');

  console.log('4. no classic route or fall-back is left in the shell or the index');
  const read = f => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
  ok(!/get\(['"]view['"]\)/.test(read('stack-shell.js')) && !/URLSearchParams\(location\.search\)/.test(read('stack-shell.js')),
    'stack-shell.js reads no view from the address');
  ok(!/showing the classic page|previous page shows/i.test(read('stack-shell.js')), 'stack-shell.js has no hand-over to the classic page');
  ok(!/view=classic/.test(read('index.html')), 'index.html names no classic route');
  console.log(`test-stack-retry-state: ${checks} checks passed`);
})().catch(error => { console.error(error); process.exit(1); });
