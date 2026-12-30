'use strict';
/* After a restart the server has only the one kept picture until the first refresh is through, about two minutes on the real server. That
 * picture can be weeks old, because only a complete one without a hold is kept (#2811). The page shows it only when it belongs to the pay
 * period that is running now, or to the one before it in the first four days after a payday: the bank can deliver late over a holiday, and the
 * page must not be empty then. An older one is never drawn: the page says that current data is not available yet, and the figures come with
 * the refresh. What is kept, and what a save or a calculation reads of it, is as before.
 *
 * Invented household, by hand: pay 1,400 every second Friday from Oct 9, Budget 300. In Oct 9 to 22, 500 is spent: 1,400 - 500 = 900. In
 * Nov 6 to 19, 350 is spent by the 9th: 1,050, and 380 by the 10th: 1,020. In Dec 18 to 31, 340 is spent: 1,060. January 1 is a payday and a
 * holiday, a Friday.
 *
 * The real server (server.js in a process of its own, with its real refresh), stopped and started again, and the real page scripts, over
 * loopback. Only the bank and the store of the one picture are the test's. `node test/test-no-old-picture-after-restart.js [case]` */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');
const { household, H } = require('./fixtures/saved-history-household');
const { atlas, provider } = require('./test-server-observation-memory');
const { loadStackPage } = require('./lib/budget-page-harness');
const Pictures = require('../scripts/retained-picture-store');

const spend = [['2026-10-12', 500], ['2026-11-08', 350], ['2026-11-10', 30], ['2026-12-20', 340]];
const reading = (day, more = {}, tweak = () => {}) => household({ day, ...more, spend: spend.filter(([date]) => date <= day),
  tweak(w) { w.budget = w.budget.slice(0, 1); tweak(w); } });
const OLD = reading('2026-10-20'), YESTERDAY = reading('2026-11-09'), NOW = reading('2026-11-10');
const WINTER = { pay: ['2026-12-04', '2026-12-18', '2027-01-01'] }, EVE = reading('2026-12-31', WINTER);
const WAS = '+$900', EARLIER = '+$1,050', RIGHT = '+$1,020';
const COLD = 'Updating. Current data is not available yet.', DATED = 'Updating. Showing the last complete refresh.';
const until = async ready => { while (!(await ready())) await new Promise(resolve => setTimeout(resolve, 10)); };

// The store of the one picture. It outlives the servers; what a server that is gone had still sent is not taken.
async function shelf() {
  const it = { record: null, reads: 0, writes: 0, server: 0 };
  const server = http.createServer(async (req, res) => {
    if (req.method === 'POST') { let body = ''; for await (const part of req) body += part; if (req.url === '/' + it.server) { it.record = JSON.parse(body).record; it.writes++; } }
    else it.reads++;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ record: it.record }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  it.base = 'http://127.0.0.1:' + server.address().port;
  it.close = () => { server.closeAllConnections(); server.close(); };
  return it;
}
async function started(input, store, { saving = true } = {}) {
  const bank = await provider({ accountId: 424242 });
  const { fetchedAt, accounts, categories, tags, transactions } = input.payload;
  bank.payload({ accounts, categories, tags: tags || [], transactions });
  const site = await atlas(bank, { canonical: input.data, preload: path.join(__dirname, 'fixtures', 'invented-picture-store-preload.js'), env: {
    ATLAS_LIVE_OVERLAY_NOW: fetchedAt, ATLAS_SYNTHETIC_OBSERVATION_IDENTITY: JSON.stringify(input.identity), ATLAS_INVENTED_STORE: store.base + '/' + ++store.server,
    ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...input.accountMap, scope: 'live' }),
    ...(saving ? { [Pictures.FLAG]: 'on', [Pictures.URL_ENV]: 'postgresql://invented' } : {}) } });
  const ask = url => fetch(site.base + url, { headers: { cookie: site.cookie } });
  const idle = () => until(async () => {
    const answer = await ask('/data.json?refresh=status');
    await answer.arrayBuffer();
    return answer.headers.get('X-Atlas-Refresh-State') !== 'running';
  });
  return { site, bank, ask, idle, async close() { await site.close(); await bank.close(); } };
}
// The household's page. `server` can be another one later: the page stays open over a restart. Every Surplus it ever drew is kept.
async function opened(server) {
  const it = { server, seen: [], looks: 0 };
  const page = it.page = await loadStackPage({ data: await (await server.ask('/data.json')).json(), globals: {
    setTimeout: (fn, ms, ...rest) => setTimeout(fn, ms >= 500 && ms <= 4000 ? 10 : ms, ...rest),
    fetch(url) {
      url = String(url);
      if (!url.startsWith('/data.json')) return Promise.resolve({ ok: true, json: async () => (url.endsWith('.json') ? null : {}) });
      return it.server.ask(url).then(answer => { it.looks++; it.state = answer.headers.get('X-Atlas-Refresh-State'); return answer; });
    } } });
  it.app = vm.runInContext('App', page.sandbox);
  it.surplus = () => (it.app.data?.liveOverlay?.applied === true
    ? /data-row="surplus"[\s\S]*/.exec(page.blockHtml('waterfall'))?.[0].replace(/<[^>]*>/g, ' ').match(/[+-]?\$[\d,]+|\u2014/)?.[0] : null);
  it.figures = () => it.app.data?.liveOverlay?.applied === true;
  // The page is drawn, and neither the server's last answer nor its own arrow says that a refresh runs.
  it.settled = () => !!it.app.data && !!page.blockHtml('timeline') && it.state !== 'running' && vm.runInContext('refreshSays', page.sandbox) !== 'updating';
  it.app.register(() => it.seen.push(it.surplus()));
  it.seen.push(it.surplus());
  it.says = () => page.document.created.filter(e => e.attributes && 'data-boot-notice' in e.attributes).at(-1)?.textContent.trim();
  it.press = () => { it.state = 'running'; for (const fn of page.document.created.find(e => e.attributes && 'data-manual-refresh' in e.attributes).listeners.click) fn({ preventDefault() {} }); };
  // Looked often enough that a picture the server has confirmed would long be on the page.
  it.looked = async () => { const from = it.looks; await until(() => it.looks >= from + 30); };
  return it;
}
// One server's complete reading of `input`, the only one kept; then that server is gone.
async function keptFrom(input, store) {
  Object.assign(store, { record: null, writes: 0 });
  const server = await started(input, store);
  try { await (await server.ask('/data.json')).arrayBuffer(); await until(() => store.writes > 0); } finally { await server.close(); }
}
// The bank has said whose household it is, and nothing else yet: from here on the server may show a kept picture.
async function restarted(input, store, options) {
  const server = await started(input, store, options);
  server.bank.hold('/v2/plaid_accounts');
  return server;
}

const CASES = {
  async 'the kept picture is two pay periods old, a cold page'(store) {
    await keptFrom(OLD, store);
    const server = await restarted(NOW, store), it = await opened(server);
    try {
      await it.looked();
      assert.ok(store.reads > 0, 'control: the server has read the kept picture');
      assert.deepEqual([...new Set(it.seen)], [null], 'no figure of another pay period is drawn');
      assert.equal(it.says(), COLD);
      server.bank.release();
      await until(it.surplus);
      assert.equal(it.surplus(), RIGHT);
      assert.ok(!it.seen.includes(WAS));
    } finally { await server.close(); }
  },
  async 'the kept picture is two pay periods old and the bank does not answer'(store) {
    await keptFrom(OLD, store);
    const server = await restarted(NOW, store);
    try {
      server.bank.mode('laterFailure');
      const it = await opened(server);
      server.bank.release();
      await server.idle();
      const again = await opened(server);
      assert.deepEqual([...new Set([...it.seen, ...again.seen])], [null], 'nor afterwards');
    } finally { await server.close(); }
  },
  async 'the bank is late over January 1: the picture of December 31 stays, with its time, until the first good reading'(store) {
    await keptFrom(EVE, store);
    const eve = store.record;
    for (const [day, shown] of [['2027-01-01', true], ['2027-01-04', true], ['2027-01-05', false]]) {
      store.record = eve; // the good reading at the end of a round may have been kept in its place
      const server = await restarted(reading(day, WINTER), store), it = await opened(server);
      try {
        await (shown ? until(it.surplus) : it.looked());
        assert.deepEqual([...new Set(it.seen)].filter(Boolean), shown ? ['+$1,060'] : [], day);
        await until(() => it.says() === (shown ? DATED : COLD));
        if (shown) assert.equal(it.app.data.liveOverlay.retainedRefresh.observedAt, EVE.payload.fetchedAt, day);
        server.bank.release();
        await until(() => it.surplus() === '+$1,100');
        assert.equal(it.app.data.liveOverlay.retainedRefresh, undefined, day);
      } finally { await server.close(); }
    }
  },
  async 'a picture of December 11 is shown neither on December 30 nor on January 1'(store) {
    await keptFrom(reading('2026-12-11', WINTER), store);
    for (const day of ['2026-12-30', '2027-01-01']) {
      const server = await restarted(reading(day, WINTER), store), it = await opened(server);
      try {
        await it.looked();
        assert.deepEqual([[...new Set(it.seen)], it.says()], [[null], COLD], day);
      } finally { await server.close(); }
    }
  },
  async 'the kept picture is of the running pay period: shown while the refresh runs, as before'(store) {
    await keptFrom(YESTERDAY, store);
    const server = await restarted(NOW, store), it = await opened(server);
    try {
      await until(it.surplus);
      assert.equal(it.surplus(), EARLIER);
      await until(() => it.says() === DATED);
      server.bank.release();
      await until(() => it.surplus() === RIGHT);
    } finally { await server.close(); }
  },
  // A reading that is shown with something missing is weighed against the kept picture, and an old one weighs nothing: the page is, to the
  // last word, the one of a server with nothing kept, on its own and after the household pressed Refresh.
  async 'the kept picture is two pay periods old and the reading is held, or shown with a part left out'(store) {
    const odd = (pay, change) => reading('2026-11-10', pay, w => change(tx => w.transactions.push(H.lm(tx))));
    const READINGS = {
      'a pay in two parts holds the whole reading': odd({ pay: ['2026-10-09', '2026-10-23'] }, add => {
        for (const [date, amount] of [['2026-11-06', -700], ['2026-11-07', -900]]) add({ date, amount, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' });
      }),
      'one row without a readable amount': odd({ editPayload(payload) { payload.transactions.find(tx => tx.id === 7700).amount = null; } },
        add => add({ id: 7700, date: '2026-11-09', amount: 5, category: 'Groceries', payee: 'Invented grocer' })),
      'the bank has read its accounts the day before': reading('2026-11-10', { balanceAt: '2026-11-09T20:00:00.000Z' }),
    };
    for (const [name, input] of Object.entries(READINGS)) {
      const shown = [];
      for (const kept of [false, true]) {
        if (kept) await keptFrom(OLD, store); else store.record = null;
        const server = await started(input, store), text = async it => ({ figures: it.figures(), day: it.app.data.meta.asOf, says: it.says() ?? null,
          surplus: it.surplus() ?? null, page: ['timeline', 'waterfall', 'cards'].map(block => it.page.blockHtml(block)) });
        try {
          const it = await opened(server), row = [];
          await until(it.settled);
          row.push(await text(it));
          it.press();
          await until(it.settled);
          row.push(await text(it));
          const again = await opened(server);
          await until(again.settled);
          row.push(await text(again));
          assert.ok(!it.seen.includes(WAS));
          shown.push(row);
        } finally { await server.close(); }
      }
      assert.deepEqual(shown[1], shown[0], name + ': the same as with nothing kept');
      if (!/holds/.test(name)) assert.equal(shown[1][0].figures, true, name + ': it is on the page');
    }
  },
  async 'the kept picture is two pay periods old, a first reading is refused and the next one is good'(store) {
    await keptFrom(OLD, store);
    const server = await started(NOW, store);
    try {
      server.bank.mode('noList'); // without the list of planned bills no reading counts
      const it = await opened(server);
      await until(it.settled);
      assert.deepEqual([...new Set(it.seen)], [null]);
      server.bank.mode('ok');
      it.press();
      await until(it.surplus);
      assert.equal(it.surplus(), RIGHT);
      assert.ok(!it.seen.includes(WAS));
    } finally { await server.close(); }
  },
  async 'a page that is open over the restart keeps its own figures'(store) {
    await keptFrom(OLD, store);
    const record = store.record, before = await started(YESTERDAY, store, { saving: false }), it = await opened(before);
    let after;
    try {
      await until(it.surplus);
      store.record = record;
      after = await restarted(NOW, store);
      it.server = after;
      it.press();
      await it.looked();
      assert.deepEqual([...new Set(it.seen)].filter(Boolean), [EARLIER], 'its last complete picture stays');
      after.bank.release();
      await until(() => it.surplus() === RIGHT);
      assert.ok(!it.seen.includes(WAS));
    } finally { await before.close(); await after?.close(); }
  },
  async 'nothing is kept, or saving is switched off'(store) {
    for (const saving of [true, false]) {
      if (!saving) { await keptFrom(YESTERDAY, store); store.reads = 0; }
      const server = await restarted(NOW, store, { saving }), it = await opened(server);
      try {
        await it.looked();
        assert.deepEqual([...new Set(it.seen)], [null]);
        assert.equal(it.says(), COLD);
        if (!saving) assert.equal(store.reads, 0, 'switched off, nothing is loaded');
        server.bank.release();
        await until(it.surplus);
        assert.equal(it.surplus(), RIGHT);
      } finally { await server.close(); }
    }
  },
};
(async () => {
  let failed = 0;
  for (const [name, body] of Object.entries(CASES)) {
    if (process.argv[2] && !name.includes(process.argv[2])) continue;
    const store = await shelf();
    try { await body(store); console.log('  PASS  ' + name); }
    catch (error) { failed++; console.log('  FAIL  ' + name + '\n        ' + String(error.message).split('\n').slice(0, 14).join('\n        ')); }
    finally { store.close(); }
  }
  if (failed) { console.log(failed + ' failed'); process.exit(1); }
  console.log('PASS no picture of another pay period after a restart');
  process.exit(0);
})();
