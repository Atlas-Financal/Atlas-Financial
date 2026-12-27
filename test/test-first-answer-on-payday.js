'use strict';
// The first answer after midnight on a payday, while the new refresh still runs, stands on the new pay period, as the answer after it does (#2513).
// Real controller, refresh worker and page, an invented household and bank. Its periods: Aug 14 to 27, payday Aug 28.
// `node test/test-first-answer-on-payday.js [name of one case]`
const assert = require('node:assert/strict');
const Fixture = require('./fixtures/budget-surface-data');
const helpers = require('./test-server-observation-memory');
const { loadStackPage } = require('./lib/budget-page-harness');

const ENDED = '2026-08-14', NEW = '2026-08-28';
// Vancouver is seven hours behind: 07:00 in this clock is midnight there.
const EVENING = '2026-08-28T03:00:00.000Z', BEFORE_MIDNIGHT = '2026-08-28T06:58:00.000Z', AFTER_MIDNIGHT = '2026-08-28T07:00:30.000Z', MORNING = '2026-08-28T16:00:00.000Z';
const bank = balanceAt => { const p = { ...Fixture.payload(), tags: [] }; p.accounts = p.accounts.map(a => ({ ...a, balance_last_update: balanceAt, updated_at: balanceAt })); return p; };
const plan = Fixture.canonical(), realNow = Date.now, say = text => process.stdout.write(text + '\n');
let now = EVENING;
const threads = require('node:worker_threads'), exits = [], RealWorker = threads.Worker;
threads.Worker = class extends RealWorker { constructor(...args) { super(...args); exits.push(new Promise(resolve => this.once('exit', resolve))); } };

function server(base) {
  for (const key of Object.keys(require.cache)) if (/scripts[\\/](server-live-refresh|server-observation-memory|period-history-refresh-capture)\.js$/.test(key)) delete require.cache[key];
  const Refresh = require('../scripts/server-live-refresh'), env = helpers.environment(base);
  const answer = async options => { let running = false, check = null;
    const data = await Refresh.servePage(plan, env, { ...options, onBackgroundRefresh() { running = true; }, onCheck(value) { check = value; } });
    return { data, running, check }; };
  // Opens the page at `time`: what the opening itself answers, and what it says once no refresh runs.
  return async function open(time, { force = false, actor = 'one' } = {}) {
    now = time; env.ATLAS_LIVE_OVERLAY_NOW = time;
    const first = await answer({ browserActor: actor, forceRefresh: force });
    let last = first;
    for (const end = performance.now() + 20000; last.running;) {
      assert.ok(performance.now() < end, 'the refresh ends');
      await new Promise(resolve => setTimeout(resolve, 20));
      last = await answer({ browserActor: actor, refreshStatusOnly: true });
    }
    return { first, last };
  };
}
// Where the page stands, and what every period button says.
async function page({ data }) {
  const shown = await loadStackPage({ data });
  return [shown.selectedKey(), ...[...shown.blockHtml('timeline').matchAll(/data-stack-period="([\d-]+)"[\s\S]*?data-stack-chip-amount[^>]*>([^<]*)</g)].map(m => m[1] + ' ' + m[2])];
}

// The first answer: dated, never current, on the new period, and word for word what the answer after it says.
async function onTheNewPeriod({ first, last }, what) {
  assert.equal(first.data.liveOverlay.retainedRefresh.attempt.qualified, false, what + ': dated, never current');
  assert.equal(first.check.attemptedAt, first.data.liveOverlay.retainedRefresh.attempt.attemptedAt, what + ': the page and the server name one try');
  const shown = await page(first);
  assert.equal(shown[0], NEW, what);
  assert.deepEqual(shown, await page(last), what + ': as the answer after it');
}

const CASES = {
  async 'half a minute after midnight'({ start, mock }) {
    mock.payload(bank(EVENING));
    for (const [what, options] of [['the same browser', {}], ['another browser', { actor: 'two' }], ['who presses Refresh', { force: true }]]) {
      const open = start();
      assert.equal((await page((await open(EVENING, { force: true })).last))[0], ENDED, 'the evening before');
      const answers = await open(AFTER_MIDNIGHT, options);
      assert.equal(answers.first.running, true, what + ': the refresh still runs');
      assert.equal(answers.last.data.liveOverlay.retainedRefresh, undefined, what + ': after it the reading is current');
      await onTheNewPeriod(answers, what);
    }
  },
  async 'two minutes before midnight nothing moves'({ start, mock }) {
    mock.payload(bank(EVENING));
    const open = start(), evening = await page((await open(EVENING, { force: true })).last), { first } = await open(BEFORE_MIDNIGHT);
    assert.equal(first.running, true);
    assert.deepEqual(await page(first), evening);
  },
  async 'the bank was down before midnight and still is'({ start, mock }) {
    mock.payload(bank(EVENING));
    const open = start();
    await open(EVENING, { force: true });
    mock.mode('failure');
    assert.equal((await page((await open(BEFORE_MIDNIGHT)).last))[0], ENDED, 'before midnight');
    await onTheNewPeriod(await open('2026-08-28T07:05:00.000Z'), 'the last try was yesterday, the one that runs is today');
    await onTheNewPeriod(await open('2026-08-28T07:06:00.000Z'), 'a minute later, when nothing is asked again yet');
  },
  async 'a reading from two days before the payday'({ start, mock }) {
    mock.payload(bank('2026-08-27T03:00:00.000Z'));
    const open = start();
    await open('2026-08-27T03:00:00.000Z', { force: true });
    mock.mode('failure');
    await onTheNewPeriod(await open(MORNING), 'the first opening on the payday');
  },
};

(async () => {
  Date.now = () => Date.parse(now);
  console.log = console.error = () => {}; // the server's own lines
  const only = process.argv[2];
  let run = 0;
  for (const [name, test] of Object.entries(CASES)) {
    if (only && only !== name) continue;
    const mock = await helpers.provider({ accountId: 501 });
    try { await test({ start: () => server(mock.base), mock }); run++; say('PASS ' + name); }
    catch (error) { process.exitCode = 1; say('FAIL ' + name + ': ' + error.message.split('\n').slice(0, 14).join(' / ')); }
    finally { mock.mode('ok'); await mock.close(); }
  }
  await Promise.all(exits);
  Date.now = realNow;
  assert.ok(run || process.exitCode, 'a case by that name');
})().catch(error => { process.stderr.write((error.stack || error) + '\n'); process.exit(1); });
