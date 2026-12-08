'use strict';

// The real Budget assets get an invented packet on loopback. A hand-counted
// second page covers missing fields and a freshness label containing private text.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { once } = require('node:events');
const express = require('express');
const { checkBudget } = require('../scripts/live-check');

delete process.env.ATLAS_PW;
const password = randomBytes(24).toString('hex') + '+&=';
const script = require.resolve('../scripts/live-check');
for (const [env, expected] of [
  [{ ATLAS_PW: '' }, 'ATLAS_PW is required'],
  [{ ATLAS_PW: password, DEBUG: 'pw:protocol' }, 'Disable diagnostic logging to run the live check'],
]) {
  const child = spawnSync(process.execPath, [script], { env: { ...process.env, ...env }, encoding: 'utf8' });
  assert.equal(child.status, 1);
  assert.ok(child.stdout === '' && child.stderr.trim() === expected, 'CLI emits only the fixed status');
}
try { require.resolve('playwright'); }
catch { console.log('Live-check CLI checked. Browser cases skipped (Playwright unavailable).'); process.exit(0); }

const partialPage = `<!doctype html>
  <p data-boot-notice hidden>Updating.</p>
  <main id="stack-root"><span data-stack-updated>as of Oct 14, 9 a.m. Invented merchant $876.54</span>
  <div id="pile">
    <details data-stack-card="bills"><summary>Bills <span class="sc-f">— <i>/ $50</i></span></summary>
      <ul><li class="sc-row" data-stack-sheet="invented-row"><b>Updating &amp; Co.</b><span class="sc-a"> </span></li>
        <li class="sc-row"><span class="sc-a">-$7</span><span class="sc-ck"></span></li>
        <li class="sc-row" hidden><span class="sc-a">—</span></li></ul></details>
    <details open data-stack-card="budget"><summary>Budget <span class="sc-f">$0</span></summary>
      <ul><li class="sc-row">Invented category</li><li class="sc-row"><span class="sc-a">$0 <i>/ –</i></span></li></ul></details>
    <section data-stack-credit><button data-stack-credit-toggle aria-expanded="false">Credit
      <span data-stack-credit-total>— / —</span></button><div id="lines" hidden>
      <button class="stack-credit-line"><span class="stack-credit-fig">/ $14</span></button></div></section>
    <details data-stack-card="billsacct"><summary>Bills account <span class="sc-f">$9</span></summary>
      <p class="sc-unavailable">—</p></details>
  </div></main>
  <script>
    document.querySelector('[data-stack-credit-toggle]').onclick = function () {
      this.setAttribute('aria-expanded', 'true');
      document.querySelector('#lines').hidden = false;
    };
    Promise.allSettled([fetch('/client-timing', {method: 'POST'}), fetch('/data.json?refresh=force'), fetch('/redirect.js')])
      .then(() => document.querySelector('#pile').setAttribute('data-stack-pile', ''));
  </script>`;

async function test() {
  const H = require('./acceptance/harness');
  const world = H.baseWorld();
  world.savingsPool = {};
  world.bills.push({ id: 'utility', label: 'Invented utility', frequency: 'once', date: '2026-10-16', amount: 21 });
  world.commitments.push({ id: 'goal', label: 'Invented goal', date: '2026-11-20', amount: 90, sinkingFund: true });
  world.transactions.push(H.lm({ date: '2026-10-13', amount: 12, category: 'Utilities', account: 'chequing-a' }));
  const { data, packet } = H.dataOf(world);
  packet.lastSuccessfulSyncAt = '2026-10-14T16:07:00Z';

  let mode = 'page';
  const unexpectedRequests = [];
  const session = randomBytes(24).toString('hex');
  const app = express();
  app.post('/login', express.urlencoded({ extended: false }), (req, res) => {
    if (mode === 'redirect') return res.redirect(307, '/unexpected');
    if (req.body.password !== password) return res.status(401).send('Invented sensitive error $123.45');
    res.cookie('hfd_session', session, { httpOnly: true }).redirect('/');
  });
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.url.includes('refresh=force') || req.path === '/unexpected') {
      unexpectedRequests.push(req.method);
      return res.sendStatus(405);
    }
    if (req.headers.cookie !== 'hfd_session=' + session) return res.sendStatus(401);
    next();
  });
  app.get('/data.json', (req, res) => res.set('X-Atlas-Refresh-State', 'running').json(data));
  app.get(['/periods.json', '/balance-history.json', '/running-build.json'], (req, res) => res.json(null));
  app.get('/settlement/capability', (req, res) => res.sendStatus(404));
  app.get('/redirect.js', (req, res) => res.redirect('/unexpected'));
  const assets = path.join(__dirname, '../public');
  app.get('/', (req, res) => mode === 'partial' ? res.send(partialPage) : res.sendFile('index.html', { root: assets }));
  app.use(express.static(assets, { index: false }));

  const browser = await require('playwright').chromium.launch({ executablePath: process.env.CHROME_PATH });
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    const real = await checkBudget(browser, origin, password);
    assert.deepEqual(real.sections.map(s => [s.section, s.present]), [
      ['Bills', true], ['Budget', true], ['Credit', true], ['Savings', true], ['Bills account', true],
    ]);
    assert.ok(real.sections.find(s => s.section === 'Bills').rowCount > 0);
    assert.equal(real.sections.find(s => s.section === 'Bills account').rowCount, 1);
    assert.equal(real.updating, true);
    assert.match(real.asOf, /^as of Oct\.? 14, 9:07 a\.?m\.?$/i);

    mode = 'partial';
    const section = (section, present, rowCount, dashOrBlankCount) => ({ section, present, rowCount, dashOrBlankCount });
    assert.deepEqual(await checkBudget(browser, origin, password), {
      sections: [section('Bills', true, 2, 2), section('Budget', true, 2, 2), section('Credit', true, 1, 3),
        section('Savings', false, null, null), section('Bills account', true, 0, 1)],
      updating: false, asOf: null,
    });
    assert.deepEqual(await checkBudget(browser, origin, password + 'x'), { error: 'Atlas sign-in failed' });
    assert.deepEqual(await checkBudget(browser, 'https://elsewhere.invalid', password), { error: 'Unsupported Atlas origin' });
    mode = 'redirect';
    assert.deepEqual(await checkBudget(browser, origin, password), { error: 'Atlas sign-in failed' });
    assert.deepEqual(unexpectedRequests, []);
    console.log('Live-check sign-in, read-only requests and status-only Budget output passed.');
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
}

test().catch(error => { console.error(error); process.exitCode = 1; });
