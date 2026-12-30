'use strict';
// Balances two days old: the refresh shows the dated picture, and a page opened later must show the same one, dated and never current, until
// a better reading comes. Real controller and refresh worker, real server and page, an invented household and bank.
// `node test/test-dated-view-kept.js [name of one case]`
const assert = require('node:assert/strict');
const { printed: inDollars } = require('./lib/whole-dollars');
const Fixture = require('./fixtures/budget-surface-data');
const helpers = require('./test-server-observation-memory');
const { loadStackPage } = require('./lib/budget-page-harness');

const PASS = 'synthetic-site-password', SEAL = 'synthetic-session-seal';
const DAY = '2026-08-19', LATER = '2026-08-21', at = (day, time) => day + 'T' + time + '.000Z';
const bank = (balanceAt, cash) => {
  const p = { ...Fixture.payload(), tags: [] };
  p.accounts = p.accounts.map((a, i) => ({ ...a, ...(cash && i === 0 ? { balance: cash } : {}), balance_last_update: balanceAt, updated_at: balanceAt }));
  return p;
};
const realNow = Date.now;
let now = helpers.CLOCK, memory = null, offered = 0, withhold = false;
const threads = require('node:worker_threads'), exits = [], RealWorker = threads.Worker;
threads.Worker = class extends RealWorker { constructor(...args) { super(...args); exits.push(new Promise(resolve => this.once('exit', resolve))); }
  // A complete reading whose whole plan is on hold, as the income check makes one.
  emit(event, value, ...args) { if (withhold && event === 'message' && value?.data?.liveOverlay) value.data.liveOverlay.operatingPlan = 'unavailable'; return super.emit(event, value, ...args); }
};
const say = text => process.stdout.write(text + '\n');
const quiet = async fn => { const e = console.error, l = console.log; console.error = console.log = () => {}; try { return await fn(); } finally { console.error = e; console.log = l; } };

// A new process: nothing kept. What saves and exports can read is watched.
function fresh() {
  for (const key of Object.keys(require.cache)) if (/scripts[\\/](server-live-refresh|server-observation-memory|period-history-refresh-capture)\.js$/.test(key)) delete require.cache[key];
  const Memory = require('../scripts/server-observation-memory'), create = Memory.create;
  Memory.create = (...args) => (memory = create(...args));
  const Capture = require('../scripts/period-history-refresh-capture'), capture = Capture.create;
  Capture.create = (...args) => { const real = capture(...args); return { ...real, offer(value) { offered++; return real.offer(value); } }; };
  return require('../scripts/server-live-refresh');
}
const plan = Fixture.canonical();
function browser(Refresh, env, mock) {
  const page = (options, canonical = plan) => quiet(async () => {
    let running = false, check = null, kept = false;
    const data = await Refresh.servePage(canonical, env, { ...options, onBackgroundRefresh() { running = true; }, onCheck(value) { check = value; }, onDatedView() { kept = true; } });
    return { data, running, check, kept };
  });
  return {
    page,
    // Opens the page and waits until no refresh runs; `first` is what the open itself answered.
    async open(time, { actor = 'two', force = false, canonical = plan } = {}) {
      now = time; env.ATLAS_LIVE_OVERLAY_NOW = time; // the same settings object, as in one running server
      const calls = mock.calls.length, first = await page({ browserActor: actor, forceRefresh: force }, canonical);
      let last = first;
      for (const end = performance.now() + 20000; last.running;) {
        assert.ok(performance.now() < end, 'the refresh ends');
        await new Promise(resolve => setTimeout(resolve, 20));
        last = await page({ browserActor: actor, refreshStatusOnly: true }, canonical);
      }
      return { kept: first.kept, first: first.data, last: last.data, check: last.check, calls: mock.calls.length - calls };
    },
  };
}
const cash = data => data.plan.startingCash.breakdown.find(row => row.id === 'chequing-a').value;
const blank = data => data.liveOverlay.applied !== true || data.liveOverlay.operatingPlan === 'unavailable';
const dated = (data, day, amount, what) => {
  assert.equal(blank(data), false, what + ': the page has figures');
  assert.deepEqual([data.meta.asOf, cash(data)], [day, amount], what + ': its own day and its own figures');
  assert.equal(data.liveOverlay.retainedRefresh.asOf, day, what + ': marked as a kept picture, with its date');
  assert.equal(data.liveOverlay.retainedRefresh.attempt.qualified, false, what + ': never current');
};

// What every period button of the page says; `today` is the browser's own day.
const on = today => (today ? { globals: { Date: class extends Date { constructor(...args) { super(...(args.length ? args : [today + 'T19:00:00.000Z'])); } } } } : {});
const buttons = async (data, today) => [...(await loadStackPage({ data, ...on(today) })).blockHtml('timeline')
  .matchAll(/data-stack-period="([\d-]+)"[\s\S]*?data-stack-chip-amount[^>]*>([^<]*)</g)].map(m => m[1] + ' ' + m[2]);
// The Surplus Forecast publishes for one period on that page, to the cent; the button prints it in whole dollars.
const surplusOf = async (data, start, today) => (await loadStackPage({ data, ...on(today) })).context().recommendation.payPeriodViews
  .find(view => view.start === start).stackSummary.surplus.amount;
const figures = list => list.length > 2 && list.some(text => /\d$/.test(text)), dashes = list => list.length > 2 && list.every(text => text.endsWith(' \u2014'));

const CASES = {
  // The finding: a good picture, then balances two days old, then the page opened again.
  async 'opened again'({ start, mock }) {
    const web = start();
    mock.payload(bank(at('2026-08-18', '17:55:00'), 900));
    assert.equal(cash((await web.open(at('2026-08-18', '18:00:00'), { actor: 'one', force: true })).last), 900);
    mock.payload(bank(at(DAY, '17:55:00'), 1200));
    const offers = offered, own = await web.open(at(LATER, '18:00:00'), { actor: 'one', force: true });
    dated(own.last, DAY, 1200, 'the browser that refreshed');
    const soon = await web.open(at(LATER, '18:01:00'));
    dated(soon.first, DAY, 1200, 'another browser, one minute later');
    assert.equal(soon.calls, 0, 'no new reading within five minutes');
    assert.equal(soon.kept, true, 'the server is told that this is the kept view');
    assert.equal(soon.check.qualified, false);
    mock.mode('failure');
    const down = await web.open(at(LATER, '18:20:00'));
    dated(down.first, DAY, 1200, 'while a new reading runs');
    dated(down.last, DAY, 1200, 'after a reading the bank refused');
    // Nobody but the page: not the archive, not the saved picture, not the comparison, not the assistant.
    assert.equal(offered, offers, 'nothing is offered to be saved');
    assert.equal(memory.holdsPicture(), false);
    assert.equal(memory.exportClear(), null);
    assert.equal(web.Refresh.readRetainedStatus(plan, web.env), null);
    const assistant = await quiet(() => web.Refresh.serve(plan, web.env, { preferObservation: true }).catch(() => null));
    assert.ok(!assistant || blank(assistant), 'a live read for the assistant is still unavailable');
  },
  async 'a better reading'({ start, mock }) {
    const web = start();
    mock.payload(bank(at(DAY, '17:55:00'), 1200));
    dated((await web.open(at(LATER, '18:00:00'), { actor: 'one', force: true })).last, DAY, 1200, 'dated');
    mock.payload(bank(at(LATER, '17:55:00'), 1300));
    const good = await web.open(at(LATER, '18:10:00'));
    assert.deepEqual([good.last.meta.asOf, cash(good.last), good.last.liveOverlay.retainedRefresh], [LATER, 1300, undefined]);
    mock.mode('failure');
    const down = await web.open(at(LATER, '19:00:00'));
    assert.deepEqual([down.last.meta.asOf, cash(down.last)], [LATER, 1300], 'the older dated view never comes back');
    memory.clear(); // whatever becomes of the complete reading
    assert.ok(blank((await web.open(at(LATER, '19:10:00'))).last), 'it is gone, not hidden behind the complete one');
  },
  async 'an older view'({ start, mock }) {
    const web = start();
    mock.payload(bank(at(DAY, '17:55:00'), 1200));
    await web.open(at(LATER, '18:00:00'), { actor: 'one', force: true });
    mock.payload(bank(at(DAY, '16:00:00'), 1100));
    dated((await web.open(at(LATER, '18:10:00'))).last, DAY, 1200, 'balances from before it');
    mock.payload(bank(at('2026-08-20', '01:00:00'), 1250));
    dated((await web.open(at(LATER, '18:20:00'))).last, DAY, 1250, 'a newer dated view takes its place');
    dated((await web.open(at(LATER, '18:21:00'), { actor: 'three' })).first, DAY, 1250, 'and is the one that is kept');
  },
  // One row the bank sends in another currency: that newer reading is shown to its own caller only. Every other opening has the dated view.
  async 'a newer reading with one odd row'({ start, mock }) {
    const web = start();
    mock.payload(bank(at(DAY, '17:55:00'), 1200));
    await web.open(at(LATER, '18:00:00'), { actor: 'one', force: true });
    const odd = bank(at(LATER, '17:55:00'), 1300); odd.transactions.find(tx => tx.id === 92006).currency = 'usd';
    mock.payload(odd);
    assert.equal(cash((await web.open(at(LATER, '18:10:00'))).last), 1300);
    mock.mode('failure');
    const other = await web.open(at(LATER, '19:00:00'), { actor: 'three' });
    for (const data of [other.first, other.last]) dated(data, DAY, 1200, 'another browser');
  },
  // A newer complete reading whose plan is withheld has no figures to show: the last full picture stays, until another full one is there.
  async 'a newer reading that is withheld'({ start, mock }) {
    const web = start();
    mock.payload(bank(at(DAY, '17:55:00'), 1200));
    await web.open(at(LATER, '18:00:00'), { actor: 'one', force: true });
    mock.payload(bank(at(LATER, '17:55:00'), 1300)); withhold = true;
    try {
      const seen = await web.open(at(LATER, '18:10:00'), { actor: 'one' });
      assert.equal(memory.holdsPicture(), true, 'the withheld reading is in the memory');
      dated(seen.last, DAY, 1200, 'the browser that refreshed');
      dated((await web.open(at(LATER, '18:11:00'))).first, DAY, 1200, 'another browser');
    } finally { withhold = false; }
    mock.payload(bank(at(LATER, '17:56:00'), 1310));
    const good = (await web.open(at(LATER, '18:30:00'))).last;
    assert.deepEqual([good.meta.asOf, cash(good), good.liveOverlay.retainedRefresh], [LATER, 1310, undefined]);
  },
  async 'another household'({ start, mock }) {
    const web = start();
    mock.payload(bank(at(DAY, '17:55:00'), 1200));
    dated((await web.open(at(LATER, '18:00:00'), { actor: 'one', force: true })).last, DAY, 1200, 'dated');
    mock.account(777); mock.mode('laterFailure'); // the bank names somebody else and then answers nothing
    assert.ok(blank((await web.open(at(LATER, '18:10:00'))).last), 'dropped');
    mock.account(501); mock.mode('failure');
    assert.ok(blank((await web.open(at(LATER, '18:20:00'))).last), 'for good');
  },
  async 'another category mapping'({ start, mock }) {
    const web = start();
    mock.payload(bank(at(DAY, '17:55:00'), 1200));
    dated((await web.open(at(LATER, '18:00:00'), { actor: 'one', force: true })).last, DAY, 1200, 'dated');
    const other = structuredClone(plan); other.plan.budget.categories[0].from = ['Something else'];
    mock.mode('failure');
    assert.ok(blank((await web.open(at(LATER, '18:10:00'), { canonical: other })).last));
    dated((await web.open(at(LATER, '18:20:00'))).last, DAY, 1200, 'under its own mapping again');
  },
  // A picture of the period that ended must not pass for the new one.
  async 'across a payday'({ start, mock }) {
    const web = start();
    mock.payload(bank(at('2026-08-25', '17:55:00'), 1200));
    const before = await web.open(at('2026-08-27', '18:00:00'), { actor: 'one', force: true });
    dated(before.last, '2026-08-25', 1200, 'the day before payday');
    mock.mode('failure');
    const after = await web.open(at('2026-08-28', '18:00:00'));
    for (const [what, data] of [['while the reading runs', after.first], ['after it', after.last]]) {
      dated(data, '2026-08-25', 1200, what);
      const page = await loadStackPage({ data }), html = page.blockHtml('timeline');
      assert.equal(html.match(/<button\b[^>]*aria-current="date"[^>]*>/)?.[0].match(/data-stack-period="([\d-]+)"/)?.[1], '2026-08-28', what + ': the new period is the current one');
    }
  },
  // The reading of the old period's last day, opened the day after payday. Without its card history Forecast has no figure for the finished
  // period in this household: the one the same reading showed while it ran stays.
  async 'the last day of the old period'({ start, mock }) {
    const web = start(), of = async data => (await buttons(data)).find(row => row.startsWith('2026-08-14'));
    mock.payload(bank(at('2026-08-27', '17:55:00'), 1200));
    const running = (await web.open(at('2026-08-27', '18:00:00'), { actor: 'one', force: true })).last;
    const ran = await of(running), amount = await surplusOf(running, '2026-08-14');
    assert.match(ran, /\d$/);
    assert.equal(typeof amount, 'number');
    // The figure that period showed while it ran: published to the cent, and printed on its button.
    const same = async (data, why) => {
      assert.equal(await surplusOf(data, '2026-08-14'), amount, why + ', to the cent');
      assert.equal(await of(data), ran, why);
    };
    const payday = (await web.open(at('2026-08-28', '18:00:00'))).last, after = (await web.open(at('2026-08-29', '18:00:00'))).last;
    assert.deepEqual([payday.liveOverlay.paydayViewAsOf, payday.liveOverlay.retainedRefresh], ['2026-08-28', undefined], 'the payday itself');
    dated(after, '2026-08-27', 1200, 'the day after payday');
    // Every period has a row saved when it began. It never comes before the reading's own figure; a close does.
    const saved = (kind, asOf, amount) => ({ schema: 'atlas-private-period-history-projection/v1', capturedAt: asOf + 'T19:00:00.000Z', content: { kind, asOf,
      period: { start: '2026-08-14', end: '2026-08-27', timezone: 'America/Vancouver' }, publication: { closeStackSurplus: { amount, basis: 'period-formula', asOf, trust: 'calculated' } } } });
    const first = saved('original', '2026-08-14', 150), sameDay = saved('plan-amendment', '2026-08-27', 160);
    // A server started on the payday has not seen that period run, and gives the same answer from the same reading.
    const cold = (await start().open(at('2026-08-28', '18:00:00'))).last;
    assert.equal(cold.liveOverlay.paydayViewAsOf, '2026-08-28');
    for (const [what, data] of [['the payday', payday], ['the payday, a new server', cold], ['the day after', after]]) {
      await same(data, what);
      await same({ ...data, periodHistory: [first] }, what + ', with the opening row');
      await same({ ...data, periodHistory: [first, sameDay] }, what + ', with a row of the reading\'s own day');
      const closed = { ...data, periodHistory: [first, saved('closing', '2026-08-28', 777.77)] };
      assert.equal(await surplusOf(closed, '2026-08-14'), 777.77, what + ', its close to the cent');
      assert.equal(await of(closed), '2026-08-14 ' + inDollars(777.77, true), what + ', with its close');
    }
  },
  // Friday's balances stand until Monday. Sunday is the first day they are two days old.
  async 'an ordinary weekend'({ start, mock }) {
    const FRI = '2026-08-21', SUN = '2026-08-23', MON = '2026-08-24';
    let web = start();
    mock.payload(bank(at(FRI, '17:55:00'), 1200));
    for (const day of [FRI, '2026-08-22']) assert.deepEqual([cash((await web.open(at(day, '18:00:00'), { actor: 'one' })).last), day], [1200, day]);
    const first = await web.open(at(SUN, '16:00:00'), { actor: 'one' });
    dated(first.last, FRI, 1200, 'Sunday, first opening');
    const said = await buttons(first.last);
    assert.ok(figures(said), 'Sunday, first opening, buttons: ' + said.join(', '));
    const again = (await web.open(at(SUN, '16:01:00'), { actor: 'one' })).first, second = (await web.open(at(SUN, '20:00:00'))).first;
    dated(again, FRI, 1200, 'Sunday, opened again');
    dated(second, FRI, 1200, 'Sunday evening, a second device');
    for (const data of [again, second]) assert.deepEqual(await buttons(data), said, 'every button as on the first opening');
    web = start();
    const restarted = await web.open(at(SUN, '21:00:00'), { actor: 'one' });
    assert.ok(blank(restarted.first), 'after a restart nothing is kept');
    assert.ok(dashes(await buttons(restarted.first)), 'and every button has a dash');
    dated(restarted.last, FRI, 1200, 'the first refresh after it makes the view again');
    dated((await web.open(at(SUN, '21:01:00'))).first, FRI, 1200, 'and it stays');
    const early = await web.open(at(MON, '12:00:00'));
    for (const data of [early.first, early.last]) { dated(data, FRI, 1200, 'Monday before the bank has read'); assert.deepEqual(await buttons(data), said); }
    mock.payload(bank(at(MON, '17:55:00'), 1300));
    const monday = (await web.open(at(MON, '18:00:00'))).last;
    assert.deepEqual([monday.meta.asOf, cash(monday), monday.liveOverlay.retainedRefresh], [MON, 1300, undefined]);
  },
  // Thursday's balances stand over four free days, with a reading Atlas refuses and one the bank fails.
  async 'four free days'({ start, mock }) {
    const THU = '2026-08-20', web = start();
    mock.payload(bank(at(THU, '17:55:00'), 1200));
    assert.equal(cash((await web.open(at(THU, '18:00:00'), { actor: 'one' })).last), 1200);
    let said = null;
    for (const [day, mode] of [['2026-08-22', 'ok'], ['2026-08-23', 'malformed'], ['2026-08-24', 'failure'], ['2026-08-24', 'ok']]) {
      mock.mode(mode);
      const hour = said && mode === 'ok' ? '20' : '16', seen = await web.open(at(day, hour + ':00:00')), again = await web.open(at(day, hour + ':01:00'), { actor: 'one' });
      for (const data of [said ? seen.first : seen.last, seen.last, again.first]) {
        dated(data, THU, 1200, day + ' ' + mode);
        const list = await buttons(data);
        assert.ok(figures(list)); assert.deepEqual(list, said ||= list, day + ' ' + mode + ': every button stays');
      }
    }
    mock.payload(bank(at('2026-08-25', '17:55:00'), 1300));
    assert.equal((await web.open(at('2026-08-25', '18:00:00'))).last.meta.asOf, '2026-08-25');
  },
  // One account two days behind, the others read today: no single day fits these balances, so no dated view is made. The full picture from
  // before stays on every opening; a new process has none, and then every period has a dash.
  async 'one account behind'({ start, mock }) {
    let web = start();
    mock.payload(bank(at(DAY, '17:55:00'), 1200));
    const good = await buttons((await web.open(at(DAY, '18:00:00'), { actor: 'one' })).last), mixed = bank(at(LATER, '17:55:00'), 1200);
    mixed.accounts[0].balance_last_update = mixed.accounts[0].updated_at = at(DAY, '17:55:00');
    mock.payload(mixed);
    const first = (await web.open(at(LATER, '18:00:00'), { actor: 'one', force: true })).last, again = (await web.open(at(LATER, '18:01:00'))).first;
    dated(first, DAY, 1200, 'the first opening'); dated(again, DAY, 1200, 'the second one');
    assert.ok(figures(good));
    for (const data of [first, again]) assert.deepEqual(await buttons(data), good);
    web = start();
    for (const time of ['19:00:00', '19:01:00']) {
      const cold = await web.open(at(LATER, time), { actor: 'one' });
      for (const data of [cold.first, cold.last]) { assert.ok(blank(data)); assert.ok(dashes(await buttons(data)), time + ': ' + (await buttons(data)).join(', ')); }
    }
  },
  // The saved picture of before is loaded only after the dated view was made. It may stand in the memory, but the page does not go back to it.
  async 'a late restore'({ start, mock }) {
    let web = start();
    mock.payload(bank(at('2026-08-18', '17:55:00'), 900));
    await web.open(at('2026-08-18', '18:00:00'), { actor: 'one' });
    const saved = memory.exportClear();
    assert.ok(saved, 'a picture to save');
    web = start();
    mock.payload(bank(at(DAY, '17:55:00'), 1200));
    dated((await web.open(at(LATER, '18:00:00'), { actor: 'one', force: true })).last, DAY, 1200, 'dated');
    assert.equal(memory.restoreClear(saved), true); assert.equal(memory.confirmRestored('501'), true);
    assert.equal(web.Refresh.readRetainedStatus(plan, web.env) === null, false, 'the older picture is there');
    dated((await web.open(at(LATER, '18:01:00'))).first, DAY, 1200, 'opened after the late load');
    mock.mode('failure');
    dated((await web.open(at(LATER, '18:20:00'))).last, DAY, 1200, 'and after a failed reading');
    // The other way round: a saved picture that is newer than the dated view is shown.
    web = start(); mock.mode('ok');
    mock.payload(bank(at('2026-08-17', '17:55:00'), 800));
    dated((await web.open(at('2026-08-19', '18:00:00'), { actor: 'one', force: true })).last, '2026-08-17', 800, 'an older dated view');
    memory.restoreClear(saved); memory.confirmRestored('501');
    dated((await web.open(at('2026-08-19', '18:01:00'))).first, '2026-08-18', 900, 'the newer saved picture');
  },
  // server.js passes the Savings balances of a page it served on to a later failed answer, the assistant's too. Never those of the kept view.
  async 'savings of the kept view'() {
    const H = require('./acceptance/harness'), world = H.baseWorld(), env = { SITE_PASSWORD: PASS, SESSION_SECRET: SEAL, ATLAS_LIVE_OVERLAY: 'live' };
    world.accounts.find(a => a.id === 'savings').value = 1000; world.savingsPool = {};
    const good = H.dataOf(world).data;
    world.planPatch = made => { delete made.savingsPoolObservation; }; world.failRefresh = true;
    const failed = H.dataOf(world).data;
    // The household file is answered from memory, never read.
    const fs = require('node:fs'), read = fs.readFileSync, file = require('node:path').join(__dirname, '..', 'data.json');
    fs.readFileSync = function (name, ...args) { return name === file ? (args[0] ? JSON.stringify(good) : Buffer.from(JSON.stringify(good))) : read.call(this, name, ...args); };
    for (const [kept, carried] of [[true, undefined], [false, 'last-good-refresh']]) {
      delete require.cache[require.resolve('../server')];
      const Refresh = require('../scripts/server-live-refresh'), real = Refresh.servePage, answers = [good, failed];
      const site = require('node:http').createServer(require('../server').createApplication({ env }));
      Refresh.servePage = async (canonical, settings, options) => { const data = answers.shift(); if (data === good && kept) options.onDatedView?.(); return structuredClone(data); };
      await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
      try {
        const base = 'http://127.0.0.1:' + site.address().port;
        const login = await fetch(base + '/login', { method: 'POST', redirect: 'manual', body: new URLSearchParams({ password: env.SITE_PASSWORD }) });
        const headers = { cookie: login.headers.get('set-cookie').split(';')[0] };
        const get = async () => { const r = await fetch(base + '/data.json', { headers }), data = await r.json(); assert.equal(r.status, 200, JSON.stringify(data)); return data; };
        assert.equal((await get()).plan.savingsPoolObservation.accounts[0].value, 1000);
        assert.equal((await get()).plan.savingsPoolObservation?.carried, carried, kept ? 'nothing passed on from the kept view' : 'an ordinary page as today');
      } finally { Refresh.servePage = real; site.closeAllConnections(); await new Promise(resolve => site.close(resolve)); }
    }
    fs.readFileSync = read;
  },
  // The same through the real page route: another browser is given the kept view, the household changes, and the empty page after it carries
  // no Savings balance from that view.
  async 'savings of the kept view, real route'({ start, mock }) {
    const canonical = structuredClone(plan);
    canonical.plan.savingsEarmarks = { version: 1, currency: 'CAD', pools: [{ id: 'reserve-a', accountId: 'savings', label: 'Invented reserve A' },
      { id: 'reserve-b', accountId: 'synthetic-reserve-b', label: 'Invented reserve B' }], history: [] };
    const web = start(), fs = require('node:fs'), read = fs.readFileSync, file = require('node:path').join(__dirname, '..', 'data.json'), bytes = JSON.stringify(canonical);
    fs.readFileSync = function (name, ...args) { return name === file ? (args[0] ? bytes : Buffer.from(bytes)) : read.call(this, name, ...args); };
    delete require.cache[require.resolve('../server')];
    Object.assign(web.env, { SITE_PASSWORD: PASS, SESSION_SECRET: SEAL });
    const map = JSON.parse(web.env.ATLAS_PROVIDER_ACCOUNT_MAP_JSON);
    map.mappings.find(row => row.canonical.id === 'savings').atlasRole = 'household-reserve';
    map.mappings.push({ providerAccountId: '1004', canonical: { collection: 'cash', id: 'synthetic-reserve-b' }, atlasRole: 'household-reserve' });
    web.env.ATLAS_PROVIDER_ACCOUNT_MAP_JSON = JSON.stringify(map);
    const site = require('node:http').createServer(require('../server').createApplication({ env: web.env }));
    await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
    try {
      const base = 'http://127.0.0.1:' + site.address().port;
      const login = await fetch(base + '/login', { method: 'POST', redirect: 'manual', body: new URLSearchParams({ password: web.env.SITE_PASSWORD }) });
      const headers = { cookie: login.headers.get('set-cookie').split(';')[0] }, get = async () => (await fetch(base + '/data.json', { headers })).json();
      const reading = bank(at(DAY, '17:55:00'), 1200); reading.accounts.push({ ...reading.accounts[2], id: 1004, balance: 50 });
      mock.payload(reading);
      dated((await web.open(at(LATER, '18:00:00'), { actor: 'one', force: true, canonical })).last, DAY, 1200, 'the browser that refreshed');
      now = web.env.ATLAS_LIVE_OVERLAY_NOW = at(LATER, '18:01:00');
      const kept = await get();
      dated(kept, DAY, 1200, 'the page route');
      assert.ok(kept.plan.savingsPoolObservation.accounts.length, 'with a Savings balance');
      mock.account(777); mock.mode('laterFailure');
      assert.ok(blank((await web.open(at(LATER, '18:10:00'), { canonical })).last), 'dropped');
      const after = await get();
      assert.ok(blank(after)); assert.equal(after.plan.savingsPoolObservation?.carried, undefined, 'nothing carried on');
    } finally { fs.readFileSync = read; site.closeAllConnections(); await new Promise(resolve => site.close(resolve)); }
  },
  // No picture at all: a dash for every period, never the plan's own figure as if it were known.
  async 'no picture at all'({ start, mock }) {
    const web = start();
    mock.mode('failure');
    const down = await web.open(at(DAY, '18:00:00'));
    for (const data of [down.first, down.last]) {
      assert.ok(blank(data));
      const page = await loadStackPage({ data }), list = await buttons(data);
      assert.ok(dashes(list), 'buttons: ' + list.join(', '));
      const later = data.plan && require('../public/forecast').recommend(data.plan, data.meta.asOf, {}).payPeriodViews.filter(view => view.role === 'future')[0];
      page.selectPeriod(later.start);
      assert.match(page.blockHtml('waterfall').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '), /Surplus after deductions \u2014/, 'and in its own line');
    }
    mock.mode('ok'); mock.payload(bank(at(DAY, '17:55:00'), 1200));
    const list = await buttons((await web.open(at(DAY, '18:10:00'))).last);
    assert.ok(figures(list), 'with a picture the buttons have figures: ' + list.join(', '));
  },
  // The same empty answer in a household whose plan alone gives every later period 1,400 income less 400 budget = 1,000: dashes.
  async 'the plan is no reading'() {
    const H = require('./acceptance/harness'), Live = require('../scripts/live-plan'), world = H.baseWorld('2026-10-23');
    const empty = Live.withoutCompleteRefresh(Live.failedOverlay(H.canonicalOf(world, H.planOf(world)), 'provider-unavailable', { quiet: true }));
    const planned = require('../public/forecast').recommend(empty.plan, empty.meta.asOf, {}).payPeriodViews.find(view => view.start === '2026-11-20');
    assert.equal(planned.stackSummary.surplus.amount, 1000, 'the plan has a figure to leave out');
    const list = await buttons(empty), page = await loadStackPage({ data: empty });
    assert.ok(dashes(list), list.join(', '));
    page.selectPeriod('2026-11-20');
    const words = page.blockHtml('waterfall').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    assert.match(words, /Surplus after deductions \u2014/); assert.doesNotMatch(words, /1,400|\$400/, 'no plan line beside it');
  },
  // Oct 9 to 22 has ended and its close is saved: 87.65 went to savings on payday. A later reading finds that it was 55.50, and that
  // correction is saved too. Without any picture the page prints for this period what the ordinary page prints, before and after it.
  async 'a saved close without a picture'() {
    const H = require('./acceptance/harness'), Live = require('../scripts/live-plan'), History = require('../scripts/private-period-history');
    const Pg = require('../scripts/private-period-history-postgres'), Read = require('../scripts/period-history-read'), Capture = require('../scripts/period-history-refresh-capture');
    const START = '2026-10-09', PAYDAY = '2026-10-23';
    const reading = (instant, sweep) => {
      const w = H.baseWorld(PAYDAY); w.budget[0].plannedPayday = 300;
      w.transactions = [START, PAYDAY].map(date => H.lm({ date, amount: -1400, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' }));
      w.transactions.push(H.lm({ date: '2026-10-22', amount: 10, account: 'chequing-a', category: 'Transfer', payee: 'AB986 TFR-TO 8801' }),
        H.lm({ date: '2026-10-22', amount: -10, account: 'savings', category: 'Transfer', payee: 'AB986 TFR-FR 7701' }),
        H.lm({ date: PAYDAY, amount: sweep, account: 'chequing-a', category: 'Transfer', payee: 'AB987 TFR-TO 8801' }),
        H.lm({ date: PAYDAY, amount: -sweep, account: 'savings', category: 'Transfer', payee: 'AB987 TFR-FR 7701' }));
      w.accounts.find(row => row.id === 'chequing-a').value += 1400 - sweep; w.accounts.find(row => row.id === 'savings').value += sweep;
      H.productionOpening(w);
      const payload = H.rawPayload(w); payload.fetchedAt = instant;
      for (const account of payload.plaid_accounts) account.balance_last_update = instant;
      return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
    };
    const CLOSED = '2026-10-23T07:00:00Z', LATER_READ = '2026-10-23T18:00:00Z', later = reading(LATER_READ, 55.5);
    const saved = Pg.project(History.captureClosing(reading(CLOSED, 87.65), { now: () => new Date(CLOSED) })), kept = [];
    const store = {
      read: async ({ revisionId } = {}) => (revisionId === undefined ? [{ ...saved.content, revisionId: 'close' }] : revisionId === 'close' ? structuredClone(saved) : { content: kept[0] }),
      append: async ({ candidate }) => { if (candidate.content.kind === 'actual-correction') kept.push(candidate.content); return { status: 'appended' }; },
    };
    await Capture.captureOnce({ input: later, store, now: () => new Date(LATER_READ), transferPeriods: [saved.content.period] });
    assert.equal(kept.length, 1, 'the correction is saved');
    const close = { ...saved.content, revisionId: 'close' }, correction = { ...kept[0], revisionId: 'correction' };
    const empty = Live.withoutCompleteRefresh(Live.failedOverlay(later.data, 'provider-unavailable', { quiet: true })), full = Live.fromObservation(later).data;
    const text = (page, start) => { page.selectPeriod(start); return page.blockHtml('waterfall').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '); };
    for (const [rows, amount] of [[[close], 87.65], [[close, correction], 55.5]]) {
      const printed = inDollars(amount, true);
      const periodHistory = await Read.earlierCloses(store, rows), ordinary = { ...full, periodHistory }, without = { ...empty, periodHistory };
      delete ordinary.liveOverlay.currentPeriodActuals; // only the saved rows speak, not a reading that is newer than they are
      const own = list => list.find(row => row.startsWith(START));
      const today = PAYDAY; // the period has just ended
      assert.deepEqual([await surplusOf(ordinary, START), await surplusOf(without, START, today)], [amount, amount], 'both pages, to the cent');
      assert.equal(own(await buttons(ordinary)), START + ' ' + printed, 'the ordinary page');
      const list = await buttons(without, today);
      assert.equal(own(list), START + ' ' + printed, 'without a picture: ' + list.join(', '));
      assert.ok(dashes(list.filter(row => row !== own(list))), 'the others: ' + list.join(', '));
      assert.equal(text(await loadStackPage({ data: without, ...on(today) }), START), text(await loadStackPage({ data: ordinary }), START), 'and the same lines');
    }
  },
  // Oct 9 to 22 has no close, only a row read on Oct 12 with a Surplus of 150.25. Later readings came after it: without a picture it is a
  // dash, while that period runs, right after it and two periods later, whether the plan opened in it or after it.
  async 'a saved row without a close'() {
    const H = require('./acceptance/harness'), Live = require('../scripts/live-plan'), START = '2026-10-09';
    const row = { schema: 'atlas-private-period-history-projection/v1', capturedAt: '2026-10-12T18:00:00.000Z', content: { kind: 'original', asOf: '2026-10-12',
      period: { start: START, end: '2026-10-22', timezone: 'America/Vancouver' }, publication: { closeStackSurplus: { amount: 150.25, basis: 'period-formula', asOf: '2026-10-12', trust: 'calculated' } } } };
    const plannedFrom = day => { const w = H.baseWorld(day); return H.canonicalOf(w, H.planOf(w)); };
    for (const [opening, days] of [[START, ['2026-10-20', '2026-10-23', '2026-11-06']], ['2026-11-06', ['2026-11-06']]]) for (const today of days) {
      const empty = Live.withoutCompleteRefresh(Live.failedOverlay(plannedFrom(opening), 'provider-unavailable', { quiet: true }));
      const list = await buttons({ ...empty, periodHistory: [row] }, today);
      assert.ok(list.some(text => text.startsWith(START)) && dashes(list), 'the plan of ' + opening + ', opened ' + today + ': ' + list.join(', '));
    }
  },
  // The real server: another signed-in browser sees it, a signed-out visitor sees nothing.
  async 'real server'({ mock }) {
    mock.payload(bank(at(DAY, '17:55:00'), 1200));
    const site = await helpers.atlas(mock, { env: { ATLAS_LIVE_OVERLAY_NOW: at(LATER, '18:00:00') } });
    try {
      const get = async (cookie, query = '') => fetch(site.base + '/data.json' + query, { headers: cookie ? { cookie } : {} });
      await (await get(site.cookie, '?refresh=force')).arrayBuffer();
      const other = await site.login();
      let answer, data;
      await helpers.until(async () => { answer = await get(other); data = await answer.json(); assert.equal(answer.status, 200, JSON.stringify(data)); return answer.headers.get('X-Atlas-Refresh-State') !== 'running'; }, 'the refresh ends');
      dated(data, DAY, 1200, 'another signed-in browser');
      assert.equal(answer.headers.get('X-Atlas-Observation-Qualified'), 'false');
      const out = await get(null);
      assert.equal(out.status, 401);
      assert.deepEqual(await out.json(), { error: 'not authenticated' });
    } finally { await site.close(); }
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
    const start = () => { const Refresh = fresh(), env = helpers.environment(mock.base); return { ...browser(Refresh, env, mock), Refresh, env }; };
    try { await test({ start, mock }); run++; say('PASS ' + name); }
    catch (error) { process.exitCode = 1; say('FAIL ' + name + ': ' + error.message.split('\n').slice(0, 6).join(' / ')); }
    finally { mock.mode('ok'); await mock.close(); }
  }
  await Promise.all(exits);
  Date.now = realNow;
  assert.ok(run || process.exitCode, 'a case by that name');
})().catch(error => { process.stderr.write((error.stack || error) + '\n'); process.exit(1); });
