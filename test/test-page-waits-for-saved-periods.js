'use strict';
/* Right after a restart the archive of saved pay periods can still be held by the server that is going away (#2797). Without them, what a bill
 * cost beyond what its saved period took comes off nowhere, and the running Surplus is too high. It is never shown like that:
 *   - the server asks the archive again by itself, also while the first refresh runs;
 *   - a page without figures gets them as soon as today, with a dash for that one Surplus, and the right one without being loaded again;
 *   - a page that is open over the restart keeps its last complete picture until a reading with the saved periods is there.
 *
 * Invented household, by hand. Pay 1,400 every second Friday from Oct 9, Budget 300, a bill of 160 due on the 15th. Oct 9 to 22 is saved: 140 was
 * paid, so 140 is what it took. In Oct 23 to Nov 5 the Budget is spent and 17 more is paid on that bill: 1,400 - 300 - 17 = 1,083. Without the
 * saved period the 17 is missing: 1,100. An hour later another 10 is bought: 1,073, and 1,090 without it.
 *
 * The real server (server.js in a process of its own, with its real refresh) and the real page scripts talk over loopback. Only the archive and the
 * pauses between two tries are the test's: its clock moves when the test says so. `node test/test-page-waits-for-saved-periods.js [case]` */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');
const { household, archive, visit, H } = require('./fixtures/saved-history-household');
const { atlas, provider } = require('./test-server-observation-memory');
const { loadStackPage } = require('./lib/budget-page-harness');
const Live = require('../scripts/live-plan');
const PageAnswer = require('../scripts/page-answer');
const SessionGate = require('../scripts/period-history-session-gate');

const RUNNING = '2026-10-23', BILL = 'Invented hydro', SECOND = 1000, MINUTE = 60 * SECOND, BUILD = 'Running commit abc1234';
const RIGHT = '+$1,083', WRONG = '+$1,100', LATER = '+$1,073';
const paid = (date, amount) => H.lm({ date, amount, account: 'chequing-a', category: 'Utilities', payee: BILL, raw: { recurring_id: 7001 } });
const reading = (day, { fetchedAt, more = [] } = {}) => household({ day, ...(fetchedAt ? { fetchedAt } : {}),
  spend: [['2026-10-12', 300], ['2026-10-25', 300], ...more].filter(([date]) => date <= day), tweak(w) {
    w.budget = w.budget.slice(0, 1);
    w.bills = [...(w.bills || []), { id: 'hydro', label: BILL, amount: 160, frequency: 'monthly', day: 15, confidence: 'confirmed', payee: BILL,
      rule: { lunchMoneyItemNames: [BILL], lunchMoneyRecurringIds: ['7001'] } }];
    for (const [date, amount] of [['2026-10-15', 140], ['2026-10-26', 17]]) if (date <= day) w.transactions.push(paid(date, amount));
  } });
const NOW = reading('2026-10-28'), NEXT = reading('2026-10-28', { fetchedAt: '2026-10-28T21:00:00.000Z', more: [['2026-10-28', 10]] });
const turn = () => new Promise(resolve => setTimeout(resolve, 10));
const until = async ready => { while (!(await ready())) await turn(); };

// The archive: busy until its own clock says otherwise. The clock only moves by `advance`, and stands while whoever it woke is at work.
async function invented(list, busyFor) {
  const it = { now: 0, tries: [], sleepers: [], list,
    sleep: (ms, wake) => { it.sleepers.push({ at: it.now + ms, wake }); },
    async advance(ms) {
      const end = it.now + ms;
      for (;;) {
        const next = it.sleepers.filter(one => one.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        it.now = next.at;
        it.sleepers.splice(it.sleepers.indexOf(next), 1);
        await next.wake();
      }
      it.now = end;
    } };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x'), answer = body => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)); };
    // Woken, the server tries the archive once more, and pauses again unless it was given the list.
    if (url.pathname === '/pause') {
      it.sleep(Number(url.searchParams.get('ms')), async () => { const tried = it.tries.length; answer({}); await until(() => it.given || it.tries.length > tried && it.pausing); });
      it.pausing = true;
      return undefined;
    }
    it.pausing = false; it.given = it.now >= busyFor;
    it.tries.push(it.now);
    return answer(it.given ? { list } : {});
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  it.base = 'http://127.0.0.1:' + server.address().port;
  it.close = () => { server.closeAllConnections(); server.close(); };
  return it;
}
let saved;
// A server as it starts, over this archive, and an invented bank with this reading.
async function started({ busyFor = 0, input = NOW, env = {}, configured = true } = {}) {
  const book = await invented(saved, busyFor), bank = await provider({ accountId: 424242 });
  const { fetchedAt, accounts, categories, tags, transactions } = input.payload;
  bank.payload({ accounts, categories, tags: tags || [], transactions });
  const site = await atlas(bank, { canonical: input.data, preload: path.join(__dirname, 'fixtures', 'busy-archive-preload.js'), env: {
    ATLAS_LIVE_OVERLAY_NOW: fetchedAt, ATLAS_SYNTHETIC_OBSERVATION_IDENTITY: JSON.stringify(input.identity), ATLAS_INVENTED_ARCHIVE: book.base,
    ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...input.accountMap, scope: 'live' }),
    ...(configured ? { ATLAS_PERIOD_HISTORY_DATABASE_URL: 'postgresql://invented' } : {}), ...env } });
  return { site, bank, book, async close() { await site.close(); await bank.close(); book.close(); } };
}
// The household's page. `on` can be another server later: the page stays open over a restart. Every Surplus it ever drew is kept.
async function opened(server) {
  const it = { server, seen: [], asks: 0 };
  const request = url => fetch(it.server.site.base + url, { headers: { cookie: it.server.site.cookie } });
  const page = it.page = await loadStackPage({ data: await (await request('/data.json')).json(), globals: {
    // The page's looks at a running refresh come at once. Its wait for the saved periods is on the archive's clock.
    setTimeout(fn, ms, ...rest) {
      if (ms === 15 * SECOND) { let off = false; it.server.book.sleep(ms, async () => { if (!off) await fn(); }); return { off: () => { off = true; } }; }
      return setTimeout(fn, ms >= 500 && ms <= 4000 ? 10 : ms, ...rest);
    },
    clearTimeout(timer) { if (timer?.off) timer.off(); else clearTimeout(timer); },
    fetch(url) {
      url = String(url);
      if (url === '/periods.json' || url === '/balance-history.json') return Promise.resolve({ ok: true, json: async () => null });
      if (!url.startsWith('/data.json')) return Promise.resolve({ ok: true, json: async () => ({}) });
      it.asks++;
      return request(url);
    } } });
  it.app = vm.runInContext('App', page.sandbox);
  it.surplus = () => { const m = new RegExp(`data-stack-period="${RUNNING}"[\\s\\S]*?data-stack-chip-amount[^>]*>([^<]*)<`).exec(page.blockHtml('timeline')); return m && m[1]; };
  it.line = () => /data-row="surplus"[\s\S]*/.exec(page.blockHtml('waterfall'))?.[0].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  it.app.register(() => it.seen.push(it.surplus()));
  it.figures = () => it.app.data?.liveOverlay?.applied === true;
  it.press = () => { for (const fn of page.document.created.find(e => e.attributes && 'data-manual-refresh' in e.attributes).listeners.click) fn({ preventDefault() {} }); };
  return it;
}
async function look(server) {
  const response = await fetch(server.site.base + '/data.json?refresh=status', { headers: { cookie: server.site.cookie } });
  await response.arrayBuffer();
  return response.headers;
}
const never = (it, wrong, label) => assert.ok(!it.seen.includes(wrong), `${label}: the page showed ${wrong}: ${it.seen}`);

const CASES = {
  async 'the archive is busy for 10 seconds, a cold page'() {
    const server = await started({ busyFor: 10 * SECOND });
    server.bank.hold();
    const it = await opened(server);
    try {
      assert.equal(it.figures(), false, 'the bank has not answered yet');
      // The first try found it busy. A server that would try again has said so long before it answers fifty more looks.
      for (let looks = 0; !server.book.pausing && looks < 50; looks++) await look(server);
      await server.book.advance(15 * SECOND); // beside the refresh, which still runs
      server.bank.release();
      await until(it.figures);
      never(it, WRONG, 'first figures');
      assert.equal(it.surplus(), RIGHT, 'the first figures are the right ones');
    } finally { await server.close(); }
  },
  async 'the archive is busy for 5 minutes, a cold page'() {
    const server = await started({ busyFor: 5 * MINUTE }), it = await opened(server);
    try {
      await until(it.figures); // the archive's clock has not moved: nobody waited for it
      never(it, WRONG, 'first figures');
      assert.equal(it.surplus(), '\u2014', 'one dash, like the finished period beside it');
      assert.match(it.line(), /Surplus after deductions \u2014/);
      assert.match(it.page.blockHtml('waterfall'), /data-source="stackSummary\.income\.total\.amount">\$1,400</, 'everything else is there');
      await server.book.advance(5 * MINUTE + 15 * SECOND);
      await until(() => it.surplus() !== '\u2014');
      assert.equal(it.surplus(), RIGHT, 'the same page, never loaded again');
      assert.match(it.line(), /Surplus after deductions \+\$1,083/);
      never(it, WRONG, 'meanwhile');
      const asks = it.asks;
      await server.book.advance(10 * MINUTE);
      assert.equal(it.asks, asks, 'and then it stops asking');
    } finally { await server.close(); }
  },
  async 'the archive stays away for good, a cold page'() {
    const server = await started({ busyFor: Infinity }), it = await opened(server);
    try {
      await until(it.figures);
      await server.book.advance(60 * MINUTE);
      assert.equal(it.surplus(), '\u2014');
      never(it, WRONG, 'an hour long');
      assert.equal(it.page.status(), 'rendered');
      assert.match(it.page.blockHtml('waterfall'), /data-source="stackSummary\.income\.total\.amount">\$1,400</);
      assert.ok(server.book.tries.length > 40 && server.book.tries.length < 60, 'it is asked again and again, more rarely in the end: ' + server.book.tries.length);
    } finally { await server.close(); }
  },
  async 'a page that is open over the restart'() {
    const before = await started(), it = await opened(before);
    await until(() => it.surplus() === RIGHT);
    await before.close();
    const after = await started({ busyFor: 5 * MINUTE, input: NEXT });
    try {
      it.server = after; it.seen.length = 0;
      it.press();
      const reads = () => after.bank.calls.filter(url => url === '/v2/me').length;
      await until(() => reads() === 1);
      await until(async () => (await look(after)).get('X-Atlas-Observation-Qualified') === 'true');
      const asks = it.asks;
      await until(() => it.surplus() !== RIGHT || it.asks > asks + 1 || after.book.sleepers.length > 1); // the page has had the new reading, too
      never(it, '+$1,090', 'the new reading without its saved periods');
      assert.equal(it.surplus(), RIGHT, 'the last complete picture stays');
      await after.book.advance(5 * MINUTE + 30 * SECOND);
      await until(() => it.surplus() !== RIGHT);
      assert.equal(it.surplus(), LATER, 'the new reading, as soon as the saved periods are there');
      never(it, '+$1,090', 'never');
    } finally { await after.close(); }
  },
  async 'no archive, or one on hold: as before, and nobody waits'() {
    for (const options of [{ configured: false }, { env: { ATLAS_PERIOD_HISTORY_CAPTURE: 'hold' } }]) {
      const server = await started(options), it = await opened(server);
      try {
        await until(it.figures);
        assert.equal(it.surplus(), WRONG, 'there is no saved period to count');
        assert.deepEqual([server.book.tries, server.book.sleepers], [[], []]);
      } finally { await server.close(); }
    }
  },
  async 'the answer that the server prepares'() {
    const data = Live.fromObservation(structuredClone(NOW)).data;
    const Read = require('../scripts/period-history-read'), rows = await Read.recordsFrom({}, saved);
    const without = { ...data, periodHistoryStatus: { status: 'unavailable', reason: 'history-not-loaded' } }, whole = { ...data, periodHistory: rows };
    const failedLater = { ...whole, periodHistoryStatus: { status: 'unavailable', reason: 'history-store-unavailable' } };
    const gate = SessionGate.create(), documents = [without, whole, failedLater].map(doc => JSON.parse(JSON.stringify(doc)));
    const answers = PageAnswer.create({ build: BUILD, gate, periodsFile: path.join(__dirname, 'no-such-file.json'), views: () => documents });
    answers.prepare();
    await until(() => documents.every(doc => answers.body(doc).includes('"forecastAnswers"')));
    const shown = [];
    for (const doc of documents) {
      const sent = JSON.parse(answers.body(doc));
      const page = await loadStackPage({ data: sent, build: BUILD });
      page.selectPeriod(RUNNING);
      shown.push(new RegExp(`data-stack-period="${RUNNING}"[\\s\\S]*?data-stack-chip-amount[^>]*>([^<]*)<`).exec(page.blockHtml('timeline'))[1]);
    }
    assert.deepEqual(shown, ['\u2014', RIGHT, RIGHT], 'without saved periods; with them; and read once, though not again');
  },
};

(async () => {
  const cases = require('./lib/case-share').share(Object.entries(CASES)); // its parts are test-page-waits-for-saved-periods-part-*.js
  const book = archive();
  await visit(reading('2026-10-23'), book);
  assert.equal(book.closes('2026-10-09')[0].content.publication.bills.find(row => row.id === 'hydro').actual, 140);
  saved = JSON.parse(JSON.stringify(await book.store.read({ withRecords: true })));
  const names = cases.map(([name]) => name).filter(name => !process.argv[2] || name.includes(process.argv[2]));
  assert.ok(names.length, 'no such case');
  let failed = 0;
  for (const name of names) {
    try { await CASES[name](); console.log('  PASS  ' + name); } catch (error) { failed++; console.log('  FAIL  ' + name + ': ' + error.message); }
  }
  console.log(`page waits for saved periods: ${names.length - failed} of ${names.length}`);
  process.exit(failed ? 1 : 0);
})().catch(error => { console.error(error); process.exit(1); });
