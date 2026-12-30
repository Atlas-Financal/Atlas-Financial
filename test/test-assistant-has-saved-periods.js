'use strict';
/* The assistant and the page say the same Surplus at the same time, or the assistant says that it is not available (#2810). Until then its packet
 * was made without the saved pay periods: what a bill cost beyond what its saved period took came off nowhere, and its Surplus was too high.
 *
 * Invented household, by hand. Pay 1,400 every second Friday from Oct 9, Budget 300, a bill of 160 due on the 15th. Oct 9 to 22 is saved: 140 was
 * paid, so 140 is what it took. In Oct 23 to Nov 5 the Budget is spent and 17.37 more is paid on that bill: 1,400 - 300 - 17.37 = 1,082.63. Without
 * the saved period the 17.37 is missing: 1,100. In Nov 6 to 19 the bill of 160 is due again: 1,400 - 300 - 160 = 940.
 *
 * The page's figure is taken twice: to the cent from the question its own script puts to Forecast, and as it is written on the page, in whole
 * dollars. The last cases ask the real server on both ways. `node test/test-assistant-has-saved-periods.js [case]` */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { household, archive, visit, H } = require('./fixtures/saved-history-household');
const { atlas, provider, settledBrowserPage, TOKEN } = require('./test-server-observation-memory');
const { loadStackPage } = require('./lib/budget-page-harness');
const Forecast = require('../public/forecast');
const Live = require('../scripts/live-plan');
const Packet = require('../scripts/assistant-packet');
const Read = require('../scripts/period-history-read');
const { pageRules } = require('../scripts/page-answer');

const RUNNING = '2026-10-23', BILL = 'Invented hydro', REST = 17.37, MISSING = 'saved-periods-not-read', DASH = '\u2014';
const reading = day => household({ day, spend: [['2026-10-12', 300], ['2026-10-25', 300]].filter(([date]) => date <= day), tweak(w) {
  w.budget = w.budget.slice(0, 1);
  w.bills = [...(w.bills || []), { id: 'hydro', label: BILL, amount: 160, frequency: 'monthly', day: 15, confidence: 'confirmed', payee: BILL,
    rule: { lunchMoneyItemNames: [BILL], lunchMoneyRecurringIds: ['7001'] } }];
  for (const [date, amount] of [['2026-10-15', 140], ['2026-10-26', REST]]) {
    if (date <= day) w.transactions.push(H.lm({ date, amount, account: 'chequing-a', category: 'Utilities', payee: BILL, raw: { recurring_id: 7001 } }));
  }
} });
const carried = packet => packet.forecast.payPeriodTotals.periods;
const running = packet => carried(packet).find(period => period.offset === 0);

// Every Surplus and Balance after deductions of the packet against the page's for the same period.
// `gaps`: how many periods both leave without a figure.
async function same(packet, data, label, gaps = null) {
  let left = 0;
  const { inputs } = pageRules().question(Forecast, data, null), views = Forecast.recommend(data.plan, data.meta.asOf, inputs).payPeriodViews;
  const page = await loadStackPage({ data: structuredClone(data) }), written = new Map([...page.blockHtml('timeline')
    .matchAll(/data-stack-period="([^"]*)"[\s\S]*?data-stack-chip-amount[^>]*>([^<]*)</g)].map(match => [match[1], match[2]]));
  assert.ok(carried(packet).length >= 2);
  for (const period of carried(packet)) {
    const view = views.find(one => one.start === period.periodStart), chip = written.get(period.periodStart), at = `${label}, ${period.periodStart}`;
    assert.equal(period.periodEnd, view.end, at);
    if (chip === DASH) {
      left++;
      assert.deepEqual([period.stackSurplus, period.balanceAfterDeductions].map(row => [row.status, 'amount' in row]), Array(2).fill(['unavailable', false]), at + ': a dash');
      continue;
    }
    assert.equal(period.stackSurplus.amount, view.stackSummary.surplus.amount, at + ': to the cent');
    assert.equal(period.balanceAfterDeductions.amount, view.balanceAfterDeductions, at);
    assert.equal(chip, '+$' + Math.round(period.stackSurplus.amount).toLocaleString('en-CA'), at + ': as the page writes it');
  }
  if (gaps !== null) assert.equal(left, gaps, label + ': periods without a figure');
}
const packetOf = data => Packet.buildPacket({ data, env: {}, now: data.liveOverlay.fetchedAt, periods: null, questionsMarkdown: '' });
let book, saved;
const rows = list => Read.recordsFrom({}, JSON.parse(JSON.stringify(list)));
const live = day => Live.fromObservation(structuredClone(reading(day))).data;

async function server(list, env = {}) {
  let free = !!list, pauses = [];
  const store = http.createServer((req, res) => {
    const answer = body => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)); };
    if (req.url.startsWith('/pause')) return pauses.push(() => answer({}));
    return answer(free ? { list: list || saved } : {});
  });
  await new Promise(resolve => store.listen(0, '127.0.0.1', resolve));
  const input = reading('2026-10-28'), bank = await provider({ accountId: 424242 }), { fetchedAt, accounts, categories, tags, transactions } = input.payload;
  bank.payload({ accounts, categories, tags: tags || [], transactions });
  const site = await atlas(bank, { canonical: input.data, preload: path.join(__dirname, 'fixtures', 'busy-archive-preload.js'), env: {
    ATLAS_LIVE_OVERLAY_NOW: fetchedAt, ATLAS_SYNTHETIC_OBSERVATION_IDENTITY: JSON.stringify(input.identity),
    ATLAS_INVENTED_ARCHIVE: 'http://127.0.0.1:' + store.address().port, ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...input.accountMap, scope: 'live' }),
    ATLAS_PERIOD_HISTORY_DATABASE_URL: 'postgresql://invented', ...env } });
  return { bank,
    async ask() { const res = await fetch(site.base + '/assistant/current', { headers: { authorization: 'Bearer ' + TOKEN } }); assert.equal(res.status, 200); return res.json(); },
    page: async () => (await settledBrowserPage(site)).json(),
    free() { free = true; for (const go of pauses.splice(0)) go(); },
    async close() { await site.close(); await bank.close(); store.closeAllConnections(); store.close(); } };
}

const CASES = {
  async 'a running period, after a saved one'() {
    const data = { ...live('2026-10-28'), periodHistory: await rows(saved) }, packet = packetOf(data);
    assert.deepEqual([running(packet).periodStart, running(packet).stackSurplus.amount], [RUNNING, 1082.63], 'by hand');
    assert.equal(packet.forecast.predictedEndingBalance.amount, 1082.63);
    assert.equal(packet.metadata.savedPeriods, undefined);
    await same(packet, data, 'running');
  },
  async 'a period that has ended, not saved yet and saved'() {
    const before = { ...live('2026-11-06'), periodHistory: await rows(saved) };
    await visit(reading('2026-11-06'), book);
    const list = await book.store.read({ withRecords: true }), after = { ...before, periodHistory: await rows(list) };
    assert.deepEqual([before, after].map(data => data.periodHistory.some(row => row.content.kind === 'closing' && row.content.period.start === RUNNING)), [false, true]);
    for (const data of [before, after]) {
      const packet = packetOf(data);
      assert.deepEqual([running(packet).periodStart, running(packet).stackSurplus.amount], ['2026-11-06', 940], 'by hand');
      await same(packet, data, data === after ? 'saved' : 'not saved yet');
    }
  },
  async 'the saved periods have not been read'() {
    const status = reason => ({ periodHistoryStatus: { status: 'unavailable', reason } }), whole = { ...live('2026-10-28'), periodHistory: await rows(saved) };
    const { periodHistory, ...bare } = whole;
    for (const reason of ['history-not-loaded', 'history-store-unavailable']) {
      const data = { ...bare, ...status(reason) }, packet = packetOf(data);
      assert.deepEqual(running(packet).stackSurplus, { status: 'unavailable', reason: MISSING }, 'never 1,100');
      assert.deepEqual(packet.forecast.predictedEndingBalance, { status: 'unavailable', reason: MISSING, source: 'Forecast.calendarPeriodWaterfalls' });
      assert.deepEqual(packet.metadata.savedPeriods, { status: 'unavailable', reason: MISSING }, 'it says so');
      assert.equal(packet.forecast.currentPeriodAction.categoryRemainingClaim, 'classified-incomplete');
      // Every other figure is what it is with nothing said about the archive.
      const plain = packetOf(bare);
      assert.deepEqual([packet.current, carried(packet).slice(1)], [plain.current, carried(plain).slice(1)]);
      await same(packet, data, reason);
    }
    // Read once and then not again: the page keeps its figure, and so does the packet. On hold, or no archive: there is no saved period to count.
    for (const [data, amount] of [[{ ...whole, ...status('history-store-unavailable') }, 1082.63], [{ ...bare, ...status('history-held') }, 1100], [bare, 1100]]) {
      const packet = packetOf(data);
      assert.equal(running(packet).stackSurplus.amount, amount);
      await same(packet, data, 'as the page');
    }
  },
  // Every refresh failed since this reading: the page's calendar goes on, and gives a dash to what the reading cannot say.
  async 'a reading that was kept, also over paydays'() {
    const history = { periodHistory: await rows(saved) }, missing = { periodHistoryStatus: { status: 'unavailable', reason: 'history-not-loaded' } };
    for (const [day, tried, withPeriods, without] of [
      ['2026-10-28', '2026-10-29', 0, 1], ['2026-10-28', '2026-11-06', 0, 1], ['2026-10-28', '2026-11-21', 1, 2], ['2026-10-28', '2026-12-05', 2, 3],
      ['2026-11-05', '2026-11-05', 0, 1], ['2026-11-05', '2026-11-06', 0, 2], ['2026-11-05', '2026-11-10', 0, 2], ['2026-11-05', '2026-11-21', 1, 2],
      ['2026-11-06', '2026-11-21', 0, 1]]) {
      const kept = Live.withLatestCompleteRefresh({ data: live(day), checkedAt: day + 'T20:00:00.000Z' }, { source: null, qualified: false,
        checkedAt: null, attemptedAt: tried + 'T21:00:00.000Z', reason: 'current-observation-unavailable' });
      for (const [archived, gaps] of [[history, withPeriods], [missing, without]]) {
        const data = { ...kept, ...archived };
        await same(packetOf(data), data, `reading of ${day}, tried ${tried}, ${archived === history ? 'saved periods read' : 'not read'}`, gaps);
      }
    }
  },
  // #2787 blocker 2: a retained Nov 5 reading must not turn a finished view's history-held dash into $1,100.
  async 'a finished period with the archive held'() {
    const savedRecords = await rows(saved), bytes = JSON.stringify(savedRecords);
    for (const tried of ['2026-11-06','2026-11-10']) {
      const kept = Live.withLatestCompleteRefresh({ data: live('2026-11-05'), checkedAt: '2026-11-05T20:00:00.000Z' }, {
        source:null, qualified:false, checkedAt:null, attemptedAt:tried+'T21:00:00.000Z', reason:'current-observation-unavailable' });
      for (const [history, expected] of [[{periodHistoryStatus:{status:'unavailable', reason:'history-held'}},null],[{periodHistory:savedRecords},1082.63]]) {
        const page = await loadStackPage({data:structuredClone({...kept,...history})});
        const view = page.context().recommendation.payPeriodViews.find(row=>row.start===RUNNING);
        const chip = [...page.blockHtml('timeline').matchAll(/data-stack-period="([^"]*)"[\s\S]*?data-stack-chip-amount[^>]*>([^<]*)</g)].find(row=>row[1]===RUNNING)?.[2];
        assert.equal(view.stackSummary?.surplus?.amount ?? null,expected,tried+' finished Surplus');
        assert.equal(chip,expected===null?DASH:'+$1,083',tried+' finished timeline');
      }
      assert.equal(JSON.stringify(savedRecords),bytes,'saved record bytes unchanged');
    }
  },
  async 'the real server, the archive is there'() {
    const it = await server(saved);
    try {
      const data = await it.page(), packet = await it.ask();
      assert.equal(running(packet).stackSurplus.amount, 1082.63);
      await same(packet, data, 'server');
    } finally { await it.close(); }
  },
  async 'the real server, the archive is busy after a restart'() {
    const it = await server(null);
    try {
      const packet = await it.ask();
      assert.deepEqual(running(packet).stackSurplus, { status: 'unavailable', reason: MISSING }, 'never 1,100');
      await same(packet, await it.page(), 'busy');
      it.free();
      let later;
      do { later = await it.ask(); } while (later.metadata.savedPeriods);
      assert.equal(running(later).stackSurplus.amount, 1082.63, 'as soon as it is read');
      await same(later, await it.page(), 'free again');
    } finally { await it.close(); }
  },
  async 'the real server, an archive on hold'() {
    const it = await server(saved, { ATLAS_PERIOD_HISTORY_CAPTURE: 'hold' });
    try { await same(await it.ask(), await it.page(), 'hold'); } finally { await it.close(); }
  },
};

(async () => {
  book = archive();
  await visit(reading(RUNNING), book);
  assert.equal(book.closes('2026-10-09')[0].content.publication.bills.find(row => row.id === 'hydro').actual, 140);
  saved = JSON.parse(JSON.stringify(await book.store.read({ withRecords: true })));
  const names = Object.keys(CASES).filter(name => !process.argv[2] || name.includes(process.argv[2]));
  assert.ok(names.length, 'no such case');
  let failed = 0;
  for (const name of names) {
    try { await CASES[name](); console.log('  PASS  ' + name); } catch (error) { failed++; console.log('  FAIL  ' + name + ': ' + error.message); }
  }
  console.log(`assistant has the saved periods: ${names.length - failed} of ${names.length}`);
  process.exit(failed ? 1 : 0);
})().catch(error => { console.error(error); process.exit(1); });
