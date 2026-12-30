'use strict';
/* #2793, the third read of its kind: the payments of the last 200 days are a needed source. A bill can be proved paid by its earlier payments
 * alone. When that read failed the reading still counted: the paid bill stood there as due, and the finished period was saved too low by its
 * amount, for good. Now it ends as when the rows cannot be read. The real refresh, both savers, genuine worker threads. Invented household. By
 * hand, October 2 to 15: pay 2,400, bills 155 with the phone's 70, mortgage 1,300, groceries 1,000, line of credit 60: -115. Saved without the
 * history it was -185. Also here: how long a silent answer is waited for, and that cancelling does not wait.
 * `node test/test-past-payments-must-be-read.js [part of a name]` */
const assert = require('node:assert/strict'), http = require('node:http'), path = require('node:path'), { spawn } = require('node:child_process');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
const LIB = path.join(__dirname, 'lib', 'refresh-household'), KEEP = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|HOME|TMPDIR|SystemRoot|GIT_CONFIG_.*)$/i.test(key))); // before the driver clears the environment
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
Object.assign(process.env, KEEP);

const START = '2026-10-02', END = '2026-10-15', NEXT = '2026-10-16', PERIOD = { start: START, end: END };
const rows = rowsFor(require('./lib/refresh-household/cases').pastPayments), feed = (day, hour) => { const t = at(day, hour); return [H.canonical(), H.iso(t), H.snapshot(rows, t - 600000)]; };
const said = data => { const v = driver.advise(data).payPeriodViews.find(row => row.start === START), bill = v.bills.find(row => row.id === 'phone');
  return { surplus: Math.round(v.stackSummary.surplus.amount), phone: [bill.status, bill.remaining], kept: data.liveOverlay.retainedRefresh?.observedAt ?? null }; };
const saved = session => session.rows.map(row => JSON.parse(row.record).content).filter(row => row.kind === 'closing' && row.period.start === START).map(row => row.publication.closeStackSurplus.amount);
const GOOD = { surplus: -115, phone: ['PAID', 0], kept: null }, KEPT = { ...GOOD, kept: H.iso(at(END, 12)) };
const WAYS = { nohistory: 'it is not answered', badhistory: 'the answer is no list', halfhistory: 'the answer is half of it' };
// The one road: the same moments with the rows and balances out of reach give the same answers, to the last field.
async function sameAsRows(way, play) {
  const [history, plain] = [await play(way), await play('late503')];
  assert.deepEqual(JSON.parse(JSON.stringify(history.map(r => r.data))), JSON.parse(JSON.stringify(plain.map(r => r.data))), way + ' is answered like rows that cannot be read');
  return history;
}

const tests = {
  async 'a running server, a restart and a first start: the last complete picture with its time, or none at all'() {
    for (const [way, name] of Object.entries(WAYS)) {
      const readings = await sameAsRows(way, async mode => {
        const s = driver.session(), cold = driver.session(), out = [await s.refresh(...feed(END, 12))];
        for (const hour of [14, 16, 18]) out.push(await s.refresh(...feed(END, hour), mode));
        s.restart();
        return [...out, await s.refresh(...feed(END, 20), mode), await s.refresh(...feed(END, 22)), await cold.refresh(...feed(END, 12), mode)];
      });
      assert.deepEqual(readings.slice(0, 6).map(r => said(r.data)), [GOOD, KEPT, KEPT, KEPT, KEPT, GOOD], name);
      assert.equal(readings[6].data.liveOverlay.applied, false, name);
    }
  },
  async 'the timer and the refresh on the payday save nothing without the history, and the right figure once it is there'() {
    for (const [way, name] of Object.entries(WAYS)) {
      const timer = driver.session(), refresh = driver.session();
      await timer.refresh(...feed(END, 12), 'ok', false);
      await refresh.refresh(...feed(END, 12));
      const said = [];
      for (const hour of [7, 8, 9]) { said.push(await timer.timed(...feed(NEXT, hour), PERIOD, way)); await refresh.refresh(...feed(NEXT, hour), way); }
      assert.deepEqual([said, saved(timer), saved(refresh)], [Array(3).fill('history-observation-unavailable'), [], []], name);
      assert.equal(await timer.timed(...feed(NEXT, 13), PERIOD), 'appended');
      await refresh.refresh(...feed(NEXT, 13));
      assert.deepEqual([saved(timer), saved(refresh)], [[-115], [-115]], name);
    }
  },
  async 'the same through genuine worker threads'() {
    const child = spawn(process.execPath, ['--require', path.join(LIB, 'preload.js'), path.join(LIB, 'workers.js'), 'pastPayments'],
      { env: { ...KEEP, SIM_ROOT: path.join(__dirname, '..'), SIM_IDENTITY: JSON.stringify(identity) } });
    let text = ''; child.stdout.on('data', chunk => { text += chunk; }); child.stderr.on('data', chunk => { text += chunk; });
    await new Promise(done => child.on('close', done));
    const result = text.split('\n').find(row => row.startsWith('RESULT '));
    assert.ok(result, text.slice(-600));
    assert.deepEqual(JSON.parse(result.slice(7)).map(r => [r.surplus, r.bills.phone, r.kept]), [[-115, 'paid', null], [-115, 'paid', '2026-10-15'], [-115, 'paid', '2026-10-15'], [-115, 'paid', null]]);
  },
  // Which limit each request carries, not how long anything takes.
  async 'the two long reads are waited for longer than the others'() {
    const { request } = http, limits = {};
    http.request = function (url) {
      const req = request.apply(this, arguments), { setTimeout } = req, days = (Date.parse(url.searchParams?.get('end_date')) - Date.parse(url.searchParams?.get('start_date'))) / 86400000;
      const name = url.pathname.split('/').slice(2).join('/') + (days === driver.Observer.AMOUNT_HISTORY_DAYS ? ', 200 days' : '');
      req.setTimeout = function (ms, ...rest) { (limits[name] ||= new Set()).add(ms); return setTimeout.call(this, ms, ...rest); };
      return req;
    };
    try { await driver.session().refresh(...feed(END, 12), 'ok', false); } finally { http.request = request; }
    const long = Object.keys(limits).filter(name => limits[name].has(20000)).sort();
    assert.deepEqual(long, ['summary', 'transactions, 200 days']);
    for (const [name, own] of Object.entries(limits)) assert.deepEqual([...own], [long.includes(name) ? 20000 : 8000], name);
    assert.ok(Object.keys(limits).length >= 10, Object.keys(limits).join());
  },
  async 'a cancelled refresh does not wait for a silent answer'() {
    const silent = new Set(), controller = new AbortController(), settings = require('./lib/ledger-without-budgets');
    let bothSilent; const reached = new Promise(resolve => { bothSilent = resolve; });
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://x'), end = url.pathname.split('/').pop();
      const long = end === 'summary' || end === 'transactions' && (Date.parse(url.searchParams.get('end_date')) - Date.parse(url.searchParams.get('start_date'))) / 86400000 === 200;
      if (long) { silent.add(end); if (silent.size === 2) bothSilent(); return; } // never a byte
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(settings.budgetsAnswer(url.pathname) || { account_id: 1, plaid_accounts: [], manual_accounts: [], categories: [], tags: [], recurring_items: [], ...(end === 'transactions' ? { transactions: [], has_more: false } : {}) }));
    });
    await new Promise(done => server.listen(0, '127.0.0.1', done));
    const reading = driver.Observer.fetchLunchMoneyLive('invented-token', '2026-10-15T18:00:00.000Z', 14,
      { env: { ATLAS_LUNCHMONEY_API_BASE: 'http://127.0.0.1:' + server.address().port + '/v2' }, amountHistory: true, signal: controller.signal }).then(() => null, error => error.message);
    await reached;
    controller.abort();
    // The server still holds both answers back: only the cancelling can have ended it.
    assert.equal(await reading, 'Live refresh cancelled.');
    assert.equal(silent.size, 2);
    server.closeAllConnections(); await new Promise(done => server.close(done));
  },
};
(async () => {
  await driver.ready;
  // A first throwaway reading loads the engine.
  await driver.session().refresh(...feed('2026-10-01', 10), 'ok', false);
  let failed = 0;
  for (const [name, run] of Object.entries(tests)) {
    if (!name.includes(process.argv[2] || '')) continue;
    try { await run(); console.log('  PASS  ' + name); } catch (error) { failed++; console.log('  FAIL  ' + name + '\n' + (error.stack || error)); }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})().catch(error => { console.error(error); process.exit(1); });
