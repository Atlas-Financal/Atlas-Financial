'use strict';
// #2636: while a saved pay period is being written no refresh may begin, and the assistant got the last picture without any card hold,
// which can be many days old; the page had the newest one. Real server, both routes, refresh worker; an invented household and bank.
// By hand: 900.00 in the everyday account on August 20, a full picture. 700.00 on August 26, with one card on hold. Asked while the save
// runs, both must say 700.00 as of August 26, dated and with the hold. Where the whole plan is on hold the last full picture stays.
// #2805: the server has 512 MB. A packet beside a save or a refresh was too much, and eight questions made eight packets. Now one packet
// answers all of them while nothing new came in, and none is worked out while a save or a refresh runs.
// `node test/test-assistant-during-save.js [name of one case]`
const fs = require('node:fs'), path = require('node:path'), threads = require('node:worker_threads');
const ROOT = path.resolve(__dirname, '..'), HELD = 700, WHOLE = 650;
// In the refresh worker: a reading with 700.00 has a card on hold, one with 650.00 the whole plan.
if (!threads.isMainThread) {
  const Live = require('../scripts/live-plan'), apply = Live.applyForServer;
  Live.applyForServer = async (...args) => {
    const data = await apply(...args), cash = data?.liveOverlay?.applied === true && data.plan.startingCash.breakdown.find(row => row.id === 'chequing-a').value;
    if (cash === HELD) { data.liveOverlay.scopedCardRefresh = true; data.refreshTrust.coverageLimits = [{ id: 'card-purchase-coverage-unconfirmed' }]; }
    if (cash === WHOLE) data.liveOverlay.operatingPlan = 'unavailable';
    return data;
  };
  return;
}
const assert = require('node:assert/strict');
const Fixture = require('./fixtures/budget-surface-data');
const helpers = require('./test-server-observation-memory');

const PASS = 'synthetic-site-password', SEAL = 'synthetic-session-seal-long';
const at = (day, time) => day + 'T' + time + '.000Z', EARLY = '2026-08-20', LATE = '2026-08-26';
let now = helpers.CLOCK, memory = null, offered = 0;
const RealWorker = threads.Worker, exits = [];
// Packets that were worked out, in a worker or on the server's own thread, and how many of them began beside a save or a refresh.
const packets = { begun: 0, beside: 0, running: 0, whenBegun: null };
function packetBegins() {
  const gate = require('../scripts/period-history-session-gate').shared;
  packets.begun++;
  if (gate.saving() || gate.afterRefresh()) packets.beside++;
}
threads.Worker = class extends RealWorker {
  constructor(file, options) {
    const packet = /assistant-packet-worker/.test(file);
    super(file, { ...options, execArgv: packet ? [] : [...process.execArgv, '--require', __filename] });
    exits.push(new Promise(resolve => this.once('exit', resolve)));
    if (!packet) return;
    packetBegins();
    packets.running++;
    this.once('exit', () => { packets.running--; });
    setImmediate(() => { packets.whenBegun?.(); packets.whenBegun = null; });
  }
};
// This test holds a whole household, bank and server. Above 384 MB a packet is worked out on the server's own thread instead of a worker,
// which test-assistant-packet-worker.js covers; here it is a worker unless a case says otherwise.
let used = 260;
process.memoryUsage.rss = () => used * 1024 ** 2;
const Packet = require('../scripts/assistant-packet'), buildPacket = Packet.buildPacket;
Packet.buildPacket = (...args) => { packetBegins(); packets.whenBegun?.(); packets.whenBegun = null; return buildPacket(...args); };
// The bound on waiting, 45 seconds, is half a second in the two cases that wait it out.
const timer = setTimeout;
let bound = 45000;
global.setTimeout = (run, ms, ...args) => timer(run, ms === 45000 ? bound : ms, ...args);
// The household file is answered from memory, never read.
const household = path.join(ROOT, 'data.json'), bytes = JSON.stringify(Fixture.canonical()), read = fs.readFileSync, stat = fs.statSync;
fs.readFileSync = function (file, ...args) { return file === household ? (args[0] ? bytes : Buffer.from(bytes)) : read.call(this, file, ...args); };
fs.statSync = function (file, ...args) { return stat.call(this, file === household ? __filename : file, ...args); };

async function bench(run) {
  for (const key of Object.keys(require.cache)) if (/(scripts[\\/](server-live-refresh|server-observation-memory|period-history-refresh-capture|period-history-session-gate|assistant-packet-worker)|[\\/]server)\.js$/.test(key)) delete require.cache[key];
  const Memory = require('../scripts/server-observation-memory'), create = Memory.create;
  Memory.create = (...args) => (memory = create(...args));
  const Capture = require('../scripts/period-history-refresh-capture'), capture = Capture.create;
  Capture.create = (...args) => { const real = capture(...args); return { ...real, offer(value) { offered++; return real.offer(value); } }; };
  const gate = require('../scripts/period-history-session-gate').shared, bank = await helpers.provider({ accountId: 501 });
  const env = { ...helpers.environment(bank.base), SITE_PASSWORD: PASS, SESSION_SECRET: SEAL, ATLAS_ASSISTANT_TOKEN: helpers.TOKEN };
  const site = require('node:http').createServer(require('../server').createApplication({ env }));
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + site.address().port;
  const login = await fetch(base + '/login', { method: 'POST', redirect: 'manual', body: new URLSearchParams({ password: PASS }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const get = async (where, headers) => { const answer = await fetch(base + where, { headers }); return { state: answer.headers.get('X-Atlas-Refresh-State'), status: answer.status, retry: answer.headers.get('Retry-After'), body: await answer.json() }; };
  const cash = data => data.plan.startingCash.breakdown.find(row => row.id === 'chequing-a').value;
  const w = { bank,
    set(day, balance) { now = env.ATLAS_LIVE_OVERLAY_NOW = at(day, '18:00:00');
      if (balance) { const p = { ...Fixture.payload(), tags: [] }, stamp = at(day, '17:55:00'); p.accounts = p.accounts.map((a, i) => ({ ...a, ...(i === 0 ? { balance } : {}), balance_last_update: stamp, updated_at: stamp })); bank.payload(p); } },
    // The page after its refresh has ended.
    async refresh(day, balance) { w.set(day, balance); let page = await get('/data.json?refresh=force', { cookie });
      await helpers.until(async () => { page = await get('/data.json?refresh=status', { cookie }); return page.state !== 'running'; }, 'the refresh ends'); return page.body; },
    async page() { const { body } = await get('/data.json', { cookie }); return [cash(body), body.meta.asOf, !!body.liveOverlay.retainedRefresh]; },
    leave: signal => fetch(base + '/assistant/current', { signal, headers: { authorization: 'Bearer ' + helpers.TOKEN } }),
    ask: () => get('/assistant/current', { authorization: 'Bearer ' + helpers.TOKEN }), gate,
    async assistant() { const { status, body } = await get('/assistant/current', { authorization: 'Bearer ' + helpers.TOKEN }); assert.equal(status, 200); return body; },
    // A save that was stopped once: it runs to its end now, and no refresh begins.
    async save() { await gate.beforeSave(); const first = gate.tryAcquire(() => {}); await gate.roomForSave(); first(true); await gate.beforeSave(); const release = gate.tryAcquire(() => {}); assert.ok(gate.finishingSave()); await gate.roomForSave(); return release; } };
  try { await run(w); } finally { site.closeAllConnections(); await new Promise(resolve => site.close(resolve)); await bank.close(); }
}
const told = packet => { const { effectiveAsOf, freshness } = packet.metadata; return [effectiveAsOf, freshness.confidence, freshness.retainedRefresh?.asOf, freshness.retainedRefresh?.attempt.qualified]; };

const CASES = {
  async 'while a save runs'(w) {
    await w.refresh(EARLY, 900);
    await w.refresh(LATE, HELD);
    const live = await w.assistant();
    assert.deepEqual(told(live).slice(0, 2), [LATE, 'live'], 'its own reading, before the save');
    const saved = memory.exportClear(), offers = offered, end = await w.save(), asked = w.bank.calls.length;
    const busy = await w.assistant();
    assert.deepEqual(told(busy), [LATE, 'dated-opening', LATE, false], 'dated, never as today\'s');
    assert.equal(busy.metadata.freshness.retainedRefresh.attempt.reason, 'live-refresh-busy', 'and why');
    assert.equal(busy.current.creditRepayments.status, 'ok');
    assert.deepEqual(busy.current.creditRepayments, live.current.creditRepayments, 'the cards as in its own reading before');
    // The question asked nothing of the bank and leaves no failed try behind, so the page's own reading of a moment ago stays current.
    assert.deepEqual(await w.page(), [HELD, LATE, false], 'the same picture as the page');
    // What a save, the saved picture and the comparison of finished periods can use is the full picture, as before.
    assert.equal(w.bank.calls.length, asked, 'nobody asked the bank'); assert.equal(offered, offers, 'nothing is offered to be saved');
    assert.deepEqual([memory.exportClear().data.meta.asOf, saved.data.meta.asOf], [EARLY, EARLY]);
    end();
  },
  // A hold as it really comes about: the bank links one authorization to two posted receipts. Dated, the packet still says no cash to spend
  // and that this card is to be confirmed, word for word as in the reading of the day.
  async 'the hold itself stays in the dated answer'() {
    const { world } = require('./fixtures/card-coverage-aggregate-world'), Live = require('../scripts/live-plan'), Packet = require('../scripts/assistant-packet');
    const row = (id, amount, plaid, more) => ['card', amount, null, 'purchase', { ...more, id, plaid_metadata: plaid }];
    const { data } = Live.fromObservation(world([row(1, 25, { transaction_id: 'invented-a' }, { is_pending: true, status: 'pending' }),
      ...[2, 3].map(id => row(id, 24 + id, { transaction_id: 'invented-' + id, pending_transaction_id: 'invented-a' }))], { asOf: '2026-09-20', edit(input) {
      Object.assign(input, { identity: { schema: 'atlas-provider-transaction-identity/v1', rules: [], billPaymentPayees: [] } });
      Object.assign(input.payload, { tags: [], categories: [] }); input.payload.pendingCoverage.truncated = false;
    } }));
    data.liveOverlay.scopedCardRefresh = true;
    const kept = Live.withLatestCompleteRefresh({ data, checkedAt: at('2026-09-20', '18:00:00') }, { source: null, qualified: false, checkedAt: null, attemptedAt: at('2026-09-20', '18:30:00'), reason: 'live-refresh-busy' });
    const [live, dated] = [data, kept].map(served => Packet.buildPacket({ data: served, now: at('2026-09-20', '18:30:00'), env: {}, periods: null, questionsMarkdown: '' }));
    assert.equal(dated.metadata.freshness.confidence, 'dated-opening');
    assert.equal(dated.current.spendableHouseholdCash.status, 'unavailable');
    assert.equal(dated.current.creditRepayments.lines.find(line => line.id === 'travelvisa').status, 'to-confirm');
    for (const key of ['spendableHouseholdCash', 'creditRepayments']) assert.deepEqual(dated.current[key], live.current[key], key);
  },
  // The owner's rule of November 18: a plan that is on hold as a whole has no figures, so the last full picture stays, for every reader.
  async 'the whole plan on hold'(w) {
    await w.refresh(EARLY, 900);
    await w.refresh(LATE, WHOLE);
    await w.assistant();
    const end = await w.save();
    assert.deepEqual(told(await w.assistant()), [EARLY, 'dated-opening', EARLY, false]);
    assert.deepEqual(await w.page(), [900, EARLY, true]);
    end();
  },
  async 'no card on hold'(w) {
    await w.refresh(EARLY, 900);
    await w.refresh(LATE, 800);
    await w.assistant();
    const end = await w.save();
    assert.deepEqual(told(await w.assistant()), [LATE, 'dated-opening', LATE, false]);
    end();
  },
  // The two kills of December 28 and 30: a save ran after a refresh, and the assistant asked six to eight times.
  async 'eight questions while a save runs'(w) {
    await w.refresh(EARLY, 900);
    const before = await w.assistant();
    await w.refresh(LATE, 800); // a newer reading, which no packet has yet
    Object.assign(packets, { begun: 0, beside: 0 });
    let stopped = 0;
    bound = 500;
    const end = w.gate.tryAcquire(() => { stopped++; }), asked = w.bank.calls.length;
    for (const packet of await Promise.all(Array.from({ length: 8 }, () => w.assistant()))) {
      assert.deepEqual(told(packet), [EARLY, 'dated-opening', EARLY, false], 'the last packet, dated');
      assert.equal(packet.metadata.generatedAt, before.metadata.generatedAt, 'with its own time');
      assert.deepEqual(packet.current, before.current);
    }
    assert.deepEqual([packets.begun, stopped, w.bank.calls.length], [0, 0, asked], 'no packet beside the save, which was not stopped');
    end();
    bound = 45000;
    const after = await Promise.all(Array.from({ length: 8 }, () => w.assistant()));
    for (const packet of after) assert.deepEqual(told(packet).slice(0, 2), [LATE, 'live']);
    for (let i = 0; i < 8; i++) await w.assistant();
    assert.deepEqual([packets.begun, packets.beside], [1, 0], 'one packet for sixteen questions');
  },
  // One that begins in the middle of a packet has the memory to itself.
  async 'a save begins while a packet is worked out'(w) {
    await w.refresh(LATE, 800);
    Object.assign(packets, { begun: 0, beside: 0 });
    let end = null;
    packets.whenBegun = () => {
      const waiting = w.gate.beforeSave();
      assert.ok(waiting, 'the packet is still running when the saver asks');
      void waiting.then(() => { end = w.gate.tryAcquire(() => {}); });
    }; // the save takes priority, after the stopped packet has actually exited
    const asking = w.assistant();
    await helpers.until(() => !!end, 'the packet begins');
    await helpers.until(() => !packets.running, 'its worker ends');
    end();
    assert.deepEqual(told(await asking).slice(0, 2), [LATE, 'live'], 'begun again after the save');
    assert.deepEqual([packets.begun, packets.beside], [2, 0]);
  },
  async 'two assistants while a refresh runs'(w) {
    await w.refresh(EARLY, 900);
    Object.assign(packets, { begun: 0, beside: 0 });
    w.set(LATE, 800);
    w.bank.hold();
    const both = [w.assistant(), w.assistant()];
    await helpers.until(() => !!w.gate.afterRefresh(), 'the refresh runs');
    await helpers.pause(300);
    assert.equal(packets.begun, 0);
    w.bank.release();
    for (const packet of await Promise.all(both)) assert.deepEqual(told(packet).slice(0, 2), [LATE, 'live']);
    assert.deepEqual([packets.begun, packets.beside], [1, 0]);
  },
  // Whoever asked has gone, with the packet in a worker and on the server's own thread: the next question, refresh and save have their turn.
  async 'the one who asked has gone'(w) {
    let balance = 800;
    for (const memory of [260, 420]) {
      used = memory;
      w.set(LATE, balance += 5);
      const client = new AbortController();
      packets.whenBegun = () => client.abort();
      await assert.rejects(w.leave(client.signal), { name: 'AbortError' });
      used = 260;
      await helpers.until(async () => { await w.gate.afterWork(); return true; }, 'the turn comes back');
      const end = w.gate.tryAcquire(() => {});
      assert.ok(end, 'the next save'); end();
      const page = await w.refresh(LATE, balance += 5);
      assert.equal(page.plan.startingCash.breakdown.find(row => row.id === 'chequing-a').value, balance, 'the next refresh');
      assert.deepEqual(told(await w.assistant()).slice(0, 2), [LATE, 'live'], 'the next question');
    }
  },
  // No packet yet, as after every new version: a save that lasts gets "busy, try again", never silence.
  async 'right after a restart'(w) {
    Object.assign(packets, { begun: 0, beside: 0 });
    w.set(EARLY, 900);
    bound = 500;
    const end = w.gate.saveStarted(), answers = await Promise.all([w.ask(), w.ask()]);
    bound = 45000;
    assert.deepEqual(answers.map(answer => [answer.status, answer.body.error, answer.retry]), Array(2).fill([503, 'assistant unavailable', '60']));
    end();
    for (const packet of await Promise.all([w.assistant(), w.assistant()])) assert.deepEqual(told(packet).slice(0, 2), [EARLY, 'live']);
    assert.deepEqual([packets.begun, packets.beside], [1, 0]);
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
