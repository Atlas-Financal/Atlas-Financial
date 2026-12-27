'use strict';
// #2537, what was left of it: a refresh that another one overtook showed its dated picture to nobody but its own caller, so with nothing
// else held the page opened empty. Real controller, refresh worker and page; an invented household and two invented banks, one slow.
// By hand: the slow bank answers with 1,200.00 in the everyday account as of August 19, two days old. The other reading that started
// meanwhile fails. The page opened later must say 1,200.00 as of August 19, dated and never current, until a better reading comes.
// `node test/test-overtaken-dated-page-kept.js [name of one case]`
const assert = require('node:assert/strict');
const Fixture = require('./fixtures/budget-surface-data');
const helpers = require('./test-server-observation-memory');

const DAY = '2026-08-19', LATER = '2026-08-21', at = (day, time) => day + 'T' + time + '.000Z';
const answer = (balanceAt, cash) => {
  const p = { ...Fixture.payload(), tags: [] };
  p.accounts = p.accounts.map((a, i) => ({ ...a, ...(i === 0 ? { balance: cash } : {}), balance_last_update: balanceAt, updated_at: balanceAt }));
  return p;
};
let now = helpers.CLOCK, memory = null, offered = 0;
const threads = require('node:worker_threads'), exits = [], RealWorker = threads.Worker;
threads.Worker = class extends RealWorker { constructor(...args) { super(...args); exits.push(new Promise(resolve => this.once('exit', resolve))); } };
// A new process: nothing kept. What saves can read is watched.
function fresh() {
  for (const key of Object.keys(require.cache)) if (/scripts[\\/](server-live-refresh|server-observation-memory|period-history-refresh-capture)\.js$/.test(key)) delete require.cache[key];
  const Memory = require('../scripts/server-observation-memory'), create = Memory.create;
  Memory.create = (...args) => (memory = create(...args));
  const Capture = require('../scripts/period-history-refresh-capture'), capture = Capture.create;
  Capture.create = (...args) => { const real = capture(...args); return { ...real, offer(value) { offered++; return real.offer(value); } }; };
  return require('../scripts/server-live-refresh');
}
const plan = Fixture.canonical();
// The file was saved again, with another remark: a request after that starts its own reading and does not join the one under way.
const savedAgain = { ...structuredClone(plan), meta: { ...plan.meta, note: 'saved again' } };
const cash = data => data.plan.startingCash.breakdown.find(row => row.id === 'chequing-a').value;
const blank = data => data.liveOverlay.applied !== true || data.liveOverlay.operatingPlan === 'unavailable';
const dated = (data, day, amount, what) => {
  assert.equal(blank(data), false, what + ': the page has figures');
  assert.deepEqual([data.meta.asOf, cash(data), data.liveOverlay.retainedRefresh?.asOf], [day, amount, day], what + ': its own day and its own figures, marked');
  assert.equal(data.liveOverlay.retainedRefresh.attempt.qualified, false, what + ': never current');
};

async function world(run) {
  const slow = await helpers.provider({ accountId: 501 }), other = await helpers.provider({ accountId: 501 });
  const Refresh = fresh(), env = helpers.environment(slow.base);
  const set = (time, bank) => { now = env.ATLAS_LIVE_OVERLAY_NOW = time; env.ATLAS_LUNCHMONEY_API_BASE = bank.base; };
  const w = { slow, other, Refresh,
    page: (actor, canonical, options) => Refresh.servePage(canonical, env, { browserActor: actor, ...options }),
    // The page as it opens now; then what it shows once no refresh runs.
    async open(time, { bank = other, actor = 'two', canonical = savedAgain, force = false } = {}) {
      set(time, bank);
      let running = false;
      const ask = options => { running = false; return w.page(actor, canonical, { ...options, onBackgroundRefresh() { running = true; } }); };
      const first = await ask({ forceRefresh: force });
      let last = first;
      for (const end = performance.now() + 20000; running;) { assert.ok(performance.now() < end, 'the refresh ends'); await helpers.pause(20); last = await ask({ refreshStatusOnly: true }); }
      return { first, last };
    },
    // One browser refreshes at `time` and the slow bank keeps it waiting; `during` happens; then the slow bank answers.
    async overtaken(time, reading, during) {
      slow.payload(reading); slow.hold('/v2/categories'); set(time, slow);
      await w.page('one', plan, { forceRefresh: true });
      await helpers.until(() => slow.calls.includes('/v2/categories'), 'the slow refresh is under way');
      const own = Refresh.serve(plan, { ...env }, {}); // somebody else who asked for the same one gets its answer
      await during();
      slow.release();
      return own;
    },
    // The assistant asks: a reading of its own, from the other bank.
    async assistant(time, mode, reading) { set(time, other); other.mode(mode); if (reading) other.payload(reading); return Refresh.serve(savedAgain, env, {}).catch(() => null); } };
  exits.length = 0;
  try { await run(w); } finally { slow.release(); await slow.close(); await other.close(); }
}

const CASES = {
  async 'the other reading fails'(w) {
    const offers = offered; let given;
    const own = await w.overtaken(at(LATER, '18:00:00'), answer(at(DAY, '17:55:00'), 1200), async () => { given = await w.assistant(at(LATER, '18:00:30'), 'failure'); });
    assert.ok(blank(given), 'the bank gave the other one nothing');
    dated(own, DAY, 1200, 'who asked for the slow one');
    dated((await w.open(at(LATER, '18:02:00'))).first, DAY, 1200, 'another browser, two minutes later');
    dated((await w.open(at(LATER, '18:20:00'))).last, DAY, 1200, 'and after one more reading that fails');
    // Nobody but the page, as with every dated view.
    assert.equal(offered, offers, 'nothing is offered to be saved');
    assert.equal(memory.holdsPicture(), false);
    assert.ok(blank(await w.assistant(at(LATER, '18:21:00'), 'failure')), 'the assistant gets no figures from it');
    w.other.mode('ok'); w.other.payload(answer(at(LATER, '18:25:00'), 1300));
    const good = (await w.open(at(LATER, '18:30:00'))).last;
    assert.deepEqual([good.meta.asOf, cash(good), good.liveOverlay.retainedRefresh], [LATER, 1300, undefined], 'a better reading takes its place');
  },
  // The browser that pressed the button sees it when its refresh ends.
  async 'the browser that asked'(w) {
    await w.overtaken(at(LATER, '18:00:00'), answer(at(DAY, '17:55:00'), 1200), () => w.assistant(at(LATER, '18:00:30'), 'failure'));
    dated((await w.open(at(LATER, '18:00:40'), { actor: 'one' })).first, DAY, 1200, 'its own next look');
  },
  // The other reading ended first with balances just as old: it was read later, so it stays.
  async 'a dated page read later stays'(w) {
    const own = await w.overtaken(at(LATER, '18:00:00'), answer(at(DAY, '17:55:00'), 1200), () => w.assistant(at(LATER, '18:00:30'), 'ok', answer(at(DAY, '17:55:00'), 1250)));
    dated(own, DAY, 1200, 'who asked for the slow one');
    dated((await w.open(at(LATER, '18:02:00'))).first, DAY, 1250, 'the page');
  },
  async 'a dated page read earlier goes'(w) {
    w.other.payload(answer(at('2026-08-18', '17:55:00'), 1100));
    dated((await w.open(at(LATER, '12:00:00'), { force: true })).last, '2026-08-18', 1100, 'before');
    await w.overtaken(at(LATER, '18:00:00'), answer(at(DAY, '17:55:00'), 1200), () => w.assistant(at(LATER, '18:00:30'), 'failure'));
    dated((await w.open(at(LATER, '18:02:00'))).first, DAY, 1200, 'the page');
  },
  // The slow answer lists no row at all, although the page before it had some: that is no reading (#2558, test-empty-list-is-no-reading.js).
  async 'an overtaken empty list is not kept'(w) {
    w.other.payload(answer(at('2026-08-18', '17:55:00'), 1100));
    dated((await w.open(at(LATER, '12:00:00'), { force: true })).last, '2026-08-18', 1100, 'before');
    await w.overtaken(at(LATER, '18:00:00'), { ...answer(at(DAY, '17:55:00'), 1200), transactions: [] }, () => w.assistant(at(LATER, '18:00:30'), 'failure'));
    dated((await w.open(at(LATER, '18:02:00'))).first, '2026-08-18', 1100, 'the page');
  },
  // The other reading is complete and of today: the slow one never stands before it, and is not kept behind it either.
  async 'a complete newer reading stays'(w) {
    await w.overtaken(at(LATER, '18:00:00'), answer(at(DAY, '17:55:00'), 1200), () => w.assistant(at(LATER, '18:00:30'), 'ok', answer(at(LATER, '17:59:00'), 1300)));
    const page = (await w.open(at(LATER, '18:02:00'))).first;
    assert.deepEqual([page.meta.asOf, cash(page)], [LATER, 1300]);
    memory.clear(); w.other.mode('failure');
    assert.ok(blank((await w.open(at(LATER, '18:20:00'))).last), 'nothing of the slow one behind it');
  },
  // The other reading named another household: nothing of the first one comes back.
  async 'another household'(w) {
    w.other.account(777);
    await w.overtaken(at(LATER, '18:00:00'), answer(at(DAY, '17:55:00'), 1200), () => w.assistant(at(LATER, '18:00:30'), 'laterFailure'));
    assert.ok(blank((await w.open(at(LATER, '18:02:00'))).first));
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
    try { await world(test); say('PASS ' + name); }
    catch (error) { process.exitCode = 1; say('FAIL ' + name + ': ' + String(error.message).split('\n').slice(0, 6).join(' / ')); }
  }
  await Promise.all(exits);
  Date.now = realNow;
  assert.ok(run, 'a case by that name');
})().catch(error => { process.stderr.write((error.stack || error) + '\n'); process.exit(1); });
