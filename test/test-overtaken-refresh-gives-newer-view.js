'use strict';
// #2571: two bank readings run at the same time. The slow one, which the assistant waits for, has not seen a purchase yet. The one that
// started after it has, but its balances are two days old, so the page shows it dated. The slow one ended last and gave the assistant its
// own Surplus as today's. Real controller and refresh worker, an invented household, two invented banks.
// By hand: pay 1,400, Budget 400, purchases of 900 (Oct 10) and 300 (Oct 12). With both, Surplus is 1,400 - 900 - 300 = 200; without
// the 300 it is 500. The assistant must get the 200 with its date, October 12, not the 500 as today's.
// `node test/test-overtaken-refresh-gives-newer-view.js [name of one case]`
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

const TODAY = '2026-10-14', at = (day, time) => day + 'T' + time + '.000Z';
const row = (id, date, amount, more) => H.lm({ id, date, amount, category: 'Groceries', payee: 'Invented shop', ...more });
const PAY = H.lm({ id: 1, date: '2026-10-09', amount: -1400, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' });
const FIRST = row(2, '2026-10-10', 900), SECOND = row(3, '2026-10-12', 300);
const world = H.baseWorld(TODAY); H.productionOpening(world);
const plan = H.canonicalOf(world, H.planOf(world)), map = { ...H.accountMapOf(world), scope: 'live' };
// The file was saved again, with another remark: a request after that starts its own reading and does not join the one under way.
const savedAgain = { ...structuredClone(plan), meta: { ...plan.meta, note: 'saved again' } };
const reading = (balanceAt, ...rows) => {
  const raw = H.rawPayload(world);
  return { ...raw, accounts: raw.plaid_accounts.map(a => ({ ...a, balance_last_update: balanceAt, updated_at: balanceAt })), transactions: [PAY, ...rows] };
};
// With one row in another currency a reading is still shown to who asked for it, as of today.
const odd = row(4, '2026-10-13', 20, { raw: { currency: 'usd' } });
const FRESH = at(TODAY, '12:00:00'), OLD = at('2026-10-12', '12:00:00');

let now = null, memory = null, offered = 0;
const exits = [], RealWorker = threads.Worker;
threads.Worker = class extends RealWorker { constructor(file, options) { super(file, { ...options, execArgv: [...process.execArgv, '--require', __filename] }); exits.push(new Promise(resolve => this.once('exit', resolve))); } };
function fresh() {
  for (const key of Object.keys(require.cache)) if (/scripts[\\/](server-live-refresh|server-observation-memory|period-history-refresh-capture)\.js$/.test(key)) delete require.cache[key];
  const Memory = require('../scripts/server-observation-memory'), create = Memory.create;
  Memory.create = (...args) => (memory = create(...args));
  const Capture = require('../scripts/period-history-refresh-capture'), capture = Capture.create;
  Capture.create = (...args) => { const real = capture(...args); return { ...real, offer(value) { offered++; return real.offer(value); } }; };
  return require('../scripts/server-live-refresh');
}
// What a reader gets: Surplus, the day of the figures, and whether they are marked as not today's. Null without figures.
function seen(data) {
  if (!data || data.liveOverlay.applied !== true || data.liveOverlay.operatingPlan === 'unavailable') return null;
  const views = Forecast.recommend(data.plan, Forecast.budgetAsOf(data), Forecast.budgetRecommendInputs(data)).payPeriodViews;
  return [views.find(view => view.role === 'active').stackSummary.surplus.amount, data.meta.asOf, !!data.liveOverlay.retainedRefresh];
}
async function bench(run) {
  const banks = [await helpers.provider({ accountId: 501 }), await helpers.provider({ accountId: 501 })], [slow, other] = banks;
  const Refresh = fresh(), env = { ...helpers.environment(slow.base), ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify(map) };
  const set = (time, bank) => { now = env.ATLAS_LIVE_OVERLAY_NOW = time; env.ATLAS_LUNCHMONEY_API_BASE = bank.base; };
  const w = { slow, other, Refresh, set, env,
    ask: async (canonical = savedAgain, options = {}) => { let check = null; const data = await Refresh.serve(canonical, env, { ...options, onCheck(value) { check = value; } }).catch(() => null); return Object.assign(data || {}, data ? { said: check } : {}); },
    // The slow bank answers after `during`.
    async both(first, during, day = TODAY) {
      slow.payload(first); slow.hold('/v2/categories'); set(at(day, '18:00:00'), slow);
      const asked = w.ask(plan);
      await helpers.until(() => slow.calls.includes('/v2/categories'), 'the slow reading is under way');
      set(at(day, '18:00:30'), other);
      const between = await during();
      slow.release();
      return { asked: await asked, between };
    },
    async page(time, canonical = savedAgain) { set(time, other); return Refresh.servePage(canonical, env, { browserActor: 'one' }); } };
  try { await run(w); } finally { slow.release(); for (const bank of banks) await bank.close(); }
}

const CASES = {
  // The finding.
  async 'the slow one has not seen a purchase'(w) {
    const offers = offered;
    w.other.payload(reading(OLD, FIRST, SECOND));
    const { asked, between } = await w.both(reading(FRESH, FIRST), () => w.ask());
    assert.deepEqual(seen(between), [200, '2026-10-12', true], 'the newer reading, dated');
    assert.deepEqual(seen(asked), [200, '2026-10-12', true], 'who waited for the slow one');
    assert.equal(asked.said.qualified, false, 'and is told that it is not current');
    assert.deepEqual(seen(await w.page(at(TODAY, '18:02:00'))), [200, '2026-10-12', true], 'the page');
    assert.equal(offered, offers, 'nothing is offered to be saved'); assert.equal(memory.holdsPicture(), false);
  },
  async 'the slow one has an odd row as well'(w) {
    w.other.payload(reading(OLD, FIRST, SECOND));
    const { asked } = await w.both(reading(FRESH, FIRST, odd), () => w.ask());
    assert.deepEqual(seen(asked), [200, '2026-10-12', true]);
  },
  // The slow one is the better one: read today, and it has all that the dated page shows and one purchase more.
  async 'the slow one has more'(w) {
    w.other.payload(reading(OLD, FIRST));
    const { asked, between } = await w.both(reading(FRESH, FIRST, SECOND), () => w.ask());
    assert.deepEqual(seen(between), [500, '2026-10-12', true]);
    assert.deepEqual(seen(asked), [200, TODAY, false], 'its own figures, as today\'s');
  },
  async 'both the same'(w) {
    w.other.payload(reading(OLD, FIRST, SECOND));
    const { asked } = await w.both(reading(FRESH, FIRST, SECOND), () => w.ask());
    assert.deepEqual(seen(asked), [200, TODAY, false]);
  },
  // After a payday: the dated page belongs to the period that ended. By hand the new period is 1,400 - 400 = 1,000.
  async 'the dated page is of the period before'(w) {
    w.other.payload(reading(at('2026-10-22', '12:00:00'), FIRST, SECOND, row(5, '2026-10-22', 50)));
    const { asked, between } = await w.both(reading(at('2026-10-24', '12:00:00'), FIRST, SECOND, { ...PAY, id: 6, date: '2026-10-23' }), () => w.ask(), '2026-10-24');
    assert.deepEqual(seen(between), [150, '2026-10-22', true]);
    assert.deepEqual(seen(asked), [1000, '2026-10-24', false]);
  },
};

(async () => {
  const realNow = Date.now, say = text => process.stdout.write(text + '\n'), only = process.argv[2];
  Date.now = () => Date.parse(now);
  console.log = console.error = () => {}; // the server's own lines
  let run = 0;
  for (const [name, test] of Object.entries(CASES)) {
    if (only && only !== name) continue;
    run++;
    try { await bench(test); say('PASS ' + name); }
    catch (error) { process.exitCode = 1; say('FAIL ' + name + ': ' + String(error.message).split('\n').join(' / ')); }
  }
  await Promise.all(exits);
  Date.now = realNow;
  assert.ok(run, 'a case by that name');
})().catch(error => { process.stderr.write((error.stack || error) + '\n'); process.exit(1); });
