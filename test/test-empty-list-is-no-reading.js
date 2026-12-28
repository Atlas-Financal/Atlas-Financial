'use strict';
// #2558: the bank answers, but its transaction list has no row at all, days after a reading that had rows. That is no reading: the last
// picture with rows stays, with its own date. Real controller, refresh worker and page; an invented household and bank.
// By hand: pay 1,400 on October 9, Budget 400, a purchase of 500 on October 10: Surplus 1,400 - 500 = 900. An empty list would make it
// 0 - 400 = -400, or 1,400 - 400 = 1,000 where the pay still counts as expected.
// `node test/test-empty-list-is-no-reading.js [name of one case]`
const fs = require('node:fs'), path = require('node:path'), threads = require('node:worker_threads');
// In the refresh worker: the household's rule for its pay, in memory.
if (!threads.isMainThread) {
  const file = path.join(__dirname, '..', 'docs', 'connectivity', 'transaction-identity.json'), read = fs.readFileSync;
  const text = JSON.stringify({ rules: [{ eventId: 'payroll', payeePattern: 'Invented employer', atlasAccountId: 'chequing-a', direction: 'credit' }] });
  fs.readFileSync = function (name, ...args) { return typeof name === 'string' && path.resolve(name) === file ? (args[0] ? text : Buffer.from(text)) : read.call(this, name, ...args); };
  return;
}
const assert = require('node:assert/strict');
const Forecast = require('../public/forecast');
const H = require('./acceptance/harness');
const helpers = require('./test-server-observation-memory');
const Pg = require('../scripts/private-period-history-postgres');

// The archive's one saved picture, in memory: `on` for a server that has one, `down` while it cannot be read.
const archive = { on: false, down: false, row: null };
Pg.openRetainedPicturePostgres = async () => { if (archive.down) throw Object.assign(new Error('unavailable'), { code: 'history-io-failed' });
  return { readPicture: async () => archive.row && archive.row.record, writePicture: async picture => { archive.row = structuredClone(picture); return 'written'; }, retire: async () => {} }; };
const at = (day, time) => day + 'T' + time + '.000Z';
const row = (id, date, amount, more) => H.lm({ id, date, amount, category: 'Groceries', payee: 'Invented shop', ...more });
const pay = (id, date) => H.lm({ id, date, amount: -1400, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' });
const ROWS = [pay(1, '2026-10-09'), row(2, '2026-10-10', 500)];
const world = H.baseWorld('2026-10-14'); H.productionOpening(world);
const plan = H.canonicalOf(world, H.planOf(world)), map = { ...H.accountMapOf(world), scope: 'live' };
const reading = (balanceDay, rows) => {
  const raw = H.rawPayload(world), stamp = at(balanceDay, '12:00:00');
  return { ...raw, accounts: raw.plaid_accounts.map(a => ({ ...a, balance_last_update: stamp, updated_at: stamp })), transactions: rows };
};
let now = null, memory = null, offered = 0, Refresh = null, alone = false;
const exits = [], RealWorker = threads.Worker;
threads.Worker = class extends RealWorker { constructor(file, options) { super(file, { ...options, execArgv: [...process.execArgv, '--require', __filename] }); exits.push(new Promise(resolve => this.once('exit', resolve))); }
  // A reading that is shown to its own browser only: all it left out are purchases on another card.
  emit(event, value, ...args) {
    if (alone && event === 'message' && value?.data?.liveOverlay?.currentPeriodActuals) { value.peerDisplayOnly = true; value.data.liveOverlay.currentPeriodActuals.transactionCoverage = 'incomplete'; }
    return super.emit(event, value, ...args);
  }
};
function fresh() {
  for (const key of Object.keys(require.cache)) if (/scripts[\\/](server-live-refresh|server-observation-memory|period-history-refresh-capture)\.js$/.test(key)) delete require.cache[key];
  const Memory = require('../scripts/server-observation-memory'), create = Memory.create;
  Memory.create = (...args) => (memory = create(...args));
  const Capture = require('../scripts/period-history-refresh-capture'), capture = Capture.create;
  Capture.create = (...args) => { const real = capture(...args); return { ...real, offer(value) { offered++; return real.offer(value); } }; };
  Refresh = require('../scripts/server-live-refresh');
}
// What the page has: Surplus, the day of the figures, and whether they are marked as not today's. Null without figures.
function seen(data) {
  if (!data || data.liveOverlay.applied !== true || data.liveOverlay.operatingPlan === 'unavailable') return null;
  const views = Forecast.recommend(data.plan, Forecast.budgetAsOf(data), Forecast.budgetRecommendInputs(data)).payPeriodViews;
  return [views.find(view => view.role === 'active').stackSummary.surplus.amount, data.meta.asOf, !!data.liveOverlay.retainedRefresh];
}
async function bench(run) {
  const bank = await helpers.provider({ accountId: 501 }); fresh();
  const env = { ...helpers.environment(bank.base), ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify(map) };
  if (archive.on) Object.assign(env, { ATLAS_PERIOD_HISTORY_CAPTURE: 'on', ATLAS_PERIOD_HISTORY_DATABASE_URL: 'postgres://invented.invalid/none' });
  const w = { bank, env,
    // A refresh on `day`: the balances are of `balanceDay`, the list has `rows`. What the browser shows when it has ended.
    async open(day, balanceDay, rows) {
      now = env.ATLAS_LIVE_OVERLAY_NOW = at(day, '18:00:00'); bank.payload(reading(balanceDay, rows));
      let running = false;
      const ask = options => { running = false; return Refresh.servePage(plan, env, { browserActor: 'one', ...options, onBackgroundRefresh() { running = true; } }); };
      let data = await ask({ forceRefresh: true });
      for (const end = performance.now() + 20000; running;) { assert.ok(performance.now() < end, 'the refresh ends'); await helpers.pause(20); data = await ask({ refreshStatusOnly: true }); }
      return seen(data);
    } };
  try { await run(w.open); } finally { alone = archive.on = archive.down = false; archive.row = null; await bank.close(); }
}
const MORE = [...ROWS, row(3, '2026-10-15', 100)]; // 1,400 - 500 - 100 = 800
const CASES = {
  async 'after a full picture'(open) {
    assert.deepEqual(await open('2026-10-12', '2026-10-12', ROWS), [900, '2026-10-12', false]);
    const offers = offered;
    assert.deepEqual(await open('2026-10-14', '2026-10-14', []), [900, '2026-10-12', true]);
    assert.equal(offered, offers, 'nothing is offered to be saved');
    assert.deepEqual(await open('2026-10-15', '2026-10-15', MORE), [800, '2026-10-15', false], 'the next list with rows counts again');
  },
  // The balances of the empty answer are two days old as well, but newer than the picture: it made a dated page and dropped the picture.
  async 'after a full picture, with old balances'(open) {
    assert.deepEqual(await open('2026-10-10', '2026-10-10', ROWS), [900, '2026-10-10', false]);
    assert.deepEqual(await open('2026-10-14', '2026-10-12', []), [900, '2026-10-10', true]);
    assert.equal(memory.holdsPicture(), true, 'the picture is still there');
    assert.deepEqual(await open('2026-10-15', '2026-10-15', MORE), [800, '2026-10-15', false]);
  },
  // The good picture is the dated page itself, as on a Sunday with Friday's balances.
  async 'after a dated page'(open) {
    assert.deepEqual(await open('2026-10-14', '2026-10-12', ROWS), [900, '2026-10-12', true]);
    const offers = offered;
    assert.deepEqual(await open('2026-10-15', '2026-10-15', []), [900, '2026-10-12', true], 'an empty list of today');
    assert.deepEqual(await open('2026-10-16', '2026-10-14', []), [900, '2026-10-12', true], 'an empty list with old balances');
    assert.equal(offered, offers, 'nothing is offered to be saved');
    assert.deepEqual(await open('2026-10-17', '2026-10-17', MORE), [800, '2026-10-17', false]);
  },
  // Shown to its own browser and never kept: nothing can stand in, so no figure, and not a wrong one.
  async 'after a picture for its own browser only'(open) {
    alone = true;
    assert.deepEqual((await open('2026-10-12', '2026-10-12', ROWS)).slice(1), ['2026-10-12', false]);
    alone = false;
    assert.equal(memory.holdsPicture(), false);
    assert.equal(await open('2026-10-14', '2026-10-14', []), null);
    assert.deepEqual(await open('2026-10-15', '2026-10-15', MORE), [800, '2026-10-15', false]);
  },
  // A new process remembers nothing but the saved picture.
  async 'after a restart'(open) {
    await open('2026-10-12', '2026-10-12', ROWS);
    await helpers.until(() => archive.row, 'the picture is saved');
    fresh();
    assert.deepEqual(await open('2026-10-14', '2026-10-14', []), [900, '2026-10-12', true]);
  },
  // Nobody can say then whether there were rows, so no figure, and not a wrong one, until the archive or the bank answers.
  async 'after a restart while the archive is down'(open) {
    await open('2026-10-12', '2026-10-12', ROWS);
    await helpers.until(() => archive.row, 'the picture is saved');
    archive.down = true; fresh();
    const offers = offered;
    assert.equal(await open('2026-10-14', '2026-10-14', []), null);
    assert.equal(offered, offers, 'nothing is offered to be saved');
    assert.deepEqual(await open('2026-10-15', '2026-10-15', MORE), [800, '2026-10-15', false], 'a list with rows counts, whatever the archive does');
    fresh();
    assert.equal(await open('2026-10-16', '2026-10-16', []), null);
    archive.down = false;
    assert.deepEqual(await open('2026-10-17', '2026-10-17', []), [900, '2026-10-12', true], 'the archive answers again: its picture stands');
  },
  async 'a new household, before and after its archive answers'(open) {
    archive.down = true;
    assert.equal(await open('2026-10-10', '2026-10-10', []), null);
    archive.down = false;
    assert.deepEqual(await open('2026-10-11', '2026-10-11', []), [1000, '2026-10-11', false], 'it has no saved picture: its page');
  },
  // An account that never had a row has its page, on the first day and later: the pay is still expected, 1,400 - 400 = 1,000.
  async 'an account without transactions'(open) {
    assert.deepEqual(await open('2026-10-10', '2026-10-10', []), [1000, '2026-10-10', false]);
    const later = await open('2026-10-12', '2026-10-12', []);
    assert.deepEqual(later.slice(1), ['2026-10-12', false], 'as today\'s');
    assert.deepEqual((await open('2026-10-15', '2026-10-13', [])).slice(1), ['2026-10-13', true], 'or as a dated page');
  },
  // A new pay period with nothing in it yet: the list still has the rows of the one before.
  async 'a new pay period without a row'(open) {
    assert.deepEqual(await open('2026-10-22', '2026-10-22', ROWS), [900, '2026-10-22', false]);
    assert.deepEqual((await open('2026-10-23', '2026-10-23', ROWS)).slice(1), ['2026-10-23', false]);
    assert.deepEqual(await open('2026-10-24', '2026-10-24', [...ROWS, pay(4, '2026-10-23')]), [1000, '2026-10-24', false]);
  },
};

(async () => {
  const realNow = Date.now, only = process.argv[2];
  Date.now = () => Date.parse(now);
  console.log = console.error = () => {}; // the server's own lines
  let run = 0;
  const say = text => process.stdout.write(text + '\n');
  for (const [name, test] of Object.entries(CASES)) {
    if (only && only !== name) continue;
    run++;
    archive.on = /restart|archive/.test(name);
    try { await bench(test); say('PASS ' + name); }
    catch (error) { process.exitCode = 1; say('FAIL ' + name + ': ' + String(error.message).split('\n').join(' / ')); }
  }
  await Promise.all(exits);
  Date.now = realNow;
  assert.ok(run, 'a case by that name');
})().catch(error => { process.stderr.write((error.stack || error) + '\n'); process.exit(1); });
