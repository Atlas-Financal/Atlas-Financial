'use strict';
// The last good retained picture survives a restart (owner decision, Dale, 2026-12-01, #821 7315017025). Invented data
// only; no real database, network, provider or credential. The store is a test double with the same two methods the
// period-history connection owner exposes (readPicture / writePicture).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const Fixture = require('./fixtures/budget-surface-data');
const Memory = require('../scripts/server-observation-memory');
const Live = require('../scripts/live-plan');
const Pictures = require('../scripts/retained-picture-store');
const Pg = require('../scripts/private-period-history-postgres');
const SessionGate = require('../scripts/period-history-session-gate');

const FLAG = Pictures.FLAG, URL_ENV = Pictures.URL_ENV;
const CANARY = 'Zqcanaryurlx', SECRET = 'Zqsecretsitex';
const ENV = { [FLAG]: 'on', [URL_ENV]: 'postgresql://invented:' + CANARY + '@db.invalid/neondb', SITE_PASSWORD: SECRET, SESSION_SECRET: SECRET };
const CONTEXT = { accountMap: { invented: true }, categoryMapping: [] };

const evidence = { schema: Memory.SCHEMA, payload: { ...Fixture.payload(), tags: [] } };
const goodAt = evidence.payload.fetchedAt;
const complete = () => Fixture.served();
const withheld = () => { const data = complete(); data.liveOverlay.operatingPlan = 'unavailable'; return data; };
const display = (data, at = goodAt) => ({ context: CONTEXT, householdAccountId: 7, lastBudgetAccountId: 7, credentialSource: 'env',
  checkedAt: at, data });
const laterEvidence = at => ({ schema: Memory.SCHEMA, payload: { ...evidence.payload, fetchedAt: at } });

// The database stand-in: one row, the write guard of the real statement (never replace a newer saved picture).
function fakeDatabase({ down = false, row = null } = {}) {
  const db = { row, reads: 0, writes: [], opens: 0, down, retired: 0 };
  db.open = async () => {
    db.opens++;
    if (db.down) { const e = new Error('history-store-unavailable'); e.code = 'history-store-unavailable'; throw e; }
    return {
      readPicture: async () => { db.reads++; return db.row ? db.row.record : null; },
      writePicture: async ({ checkedAt, record }) => {
        db.writes.push({ checkedAt, record });
        if (db.row && Date.parse(db.row.checkedAt) >= Date.parse(checkedAt)) return 'kept-newer';
        db.row = { checkedAt, record }; return 'written';
      },
      retire: async () => { db.retired++; },
    };
  };
  return db;
}
const quiet = () => { const lines = []; return { lines, log: line => lines.push(line) }; };
const settle = () => new Promise(resolve => setImmediate(() => setImmediate(resolve)));
function process_(db, { env = ENV, gate = SessionGate.create(), clock } = {}) {
  const observations = Memory.create(), out = quiet();
  const store = Pictures.create({ env, observations, open: db.open, gate, log: out.log, ...(clock ? { clock } : {}) });
  return { observations, store, out };
}

test('R1 restart after a good read, then a withheld read, serves the saved picture with its date', async () => {
  const db = fakeDatabase();
  const first = process_(db);
  first.observations.publish('k', evidence, display(complete()));
  await first.store.offer(ENV);
  assert.equal(db.writes.length, 1, 'the good read is saved');
  assert.equal(db.row.checkedAt, goodAt);

  // Restart: a new process, empty memory, same database.
  const second = process_(db);
  assert.equal(second.observations.readClearDisplay(CONTEXT), null, 'a cold process holds nothing');
  await second.store.ready(ENV, CONTEXT);
  assert.equal(second.observations.readClearDisplay(CONTEXT), null, 'not served until a current read confirms the same household');
  second.observations.observeBudget(7);
  const restored = second.observations.readClearDisplay(CONTEXT);
  assert.ok(restored, 'the saved picture is loaded at boot');
  assert.equal(restored.checkedAt, goodAt, 'with its own date');
  // The first read after the restart is withheld: the saved picture stays the clear one and is what gets served.
  const laterAt = '2026-08-21T09:00:00.000Z';
  second.observations.publish('k2', laterEvidence(laterAt), display(withheld(), laterAt));
  const clear = second.observations.readClearDisplay(CONTEXT);
  assert.equal(clear.checkedAt, goodAt, 'a withheld read never replaces the saved clear picture');
  const served = Live.withLatestCompleteRefresh(clear, { source: 'provider', qualified: false, checkedAt: laterAt,
    attemptedAt: laterAt, reason: 'current-plan-withheld' });
  assert.equal(served.liveOverlay.retainedRefresh.observedAt, goodAt, 'the page is dated by the last good read');
  assert.notEqual(served.liveOverlay.operatingPlan, 'unavailable', 'the totals come from the good picture, not the hold');
  assert.deepEqual(served.plan, complete().plan, 'the plan shown is the last good plan');
});

test('R2 a first-ever withheld read, with nothing saved, stays unavailable', async () => {
  const db = fakeDatabase();
  const p = process_(db);
  await p.store.ready(ENV, CONTEXT);
  assert.equal(db.reads, 1);
  assert.equal(p.observations.readClearDisplay(CONTEXT), null, 'no saved picture: nothing to show');
  p.observations.publish('k', evidence, display(withheld()));
  assert.equal(p.observations.readClearDisplay(CONTEXT), null, 'a withheld read never becomes the clear picture');
  await p.store.offer(ENV);
  assert.equal(db.writes.length, 0, 'a withheld read is never saved');
  assert.ok(p.out.lines.some(line => line.includes('none-saved')));
});

test('R3 a corrupt, foreign or unsafe row is ignored safely', async () => {
  const good = (() => { const p = process_(fakeDatabase()); p.observations.publish('k', evidence, display(complete()));
    return Pictures.encode(p.observations.exportClear()); })();
  assert.ok(good, 'a good picture encodes');
  const parsed = JSON.parse(good);
  const bad = [
    '', 'not json', '{"schema":"other","picture":{}}', JSON.stringify({ schema: Pictures.SCHEMA }),
    JSON.stringify({ ...parsed, extra: 1 }),
    JSON.stringify({ ...parsed, picture: { ...parsed.picture, credentialSource: 'file' } }),
    JSON.stringify({ ...parsed, picture: { ...parsed.picture, checkedAt: 'yesterday' } }),
    JSON.stringify({ ...parsed, picture: { ...parsed.picture, data: { ...parsed.picture.data, liveOverlay: { ...parsed.picture.data.liveOverlay, operatingPlan: 'unavailable' } } } }),
    JSON.stringify({ ...parsed, picture: { ...parsed.picture, data: { ...parsed.picture.data, liveOverlay: { ...parsed.picture.data.liveOverlay,
      currentPeriodActuals: { ...parsed.picture.data.liveOverlay.currentPeriodActuals, transactionCoverage: 'incomplete' } } } } }),
    'x'.repeat(Pictures.MAX_BYTES + 1),
    // Well-formed envelope and coverage flags, but not usable as the retained display (Astra review, blocker 1).
    ...[p => { delete p.data.meta; delete p.data.liveOverlay.effectiveAsOf; }, p => { delete p.data.meta; },
      p => { p.data.meta = { asOf: 'not-a-date' }; delete p.data.liveOverlay.effectiveAsOf; }, p => { delete p.data.plan; },
      p => { p.data = { ...p.data, liveOverlay: { ...p.data.liveOverlay, effectiveAsOf: 7 } }; delete p.data.meta; }]
      .map(mutate => { const copy = structuredClone(parsed); mutate(copy.picture); return JSON.stringify(copy); }),
    'é'.repeat(Math.floor(Pictures.MAX_BYTES / 2) + 1),
  ];
  for (const record of bad) {
    const db = fakeDatabase({ row: { checkedAt: goodAt, record } });
    const p = process_(db);
    await assert.doesNotReject(p.store.ready(ENV, CONTEXT));
    p.observations.observeBudget(7);
    assert.equal(p.observations.readClearDisplay(CONTEXT), null, 'an unreadable row restores nothing, even once the household is confirmed: ' + record.slice(0, 20));
    assert.equal(p.observations.holdsPicture(), false, 'and nothing unusable is installed');
    assert.ok(p.out.lines.every(line => !line.includes(CANARY)), 'nothing sensitive in the log');
  }
});

test('R4 a database that is down never crashes boot, blocks a read for long, or loses the memory path', async () => {
  const db = fakeDatabase({ down: true });
  let now = 1000;
  const p = process_(db, { clock: () => now });
  await assert.doesNotReject(p.store.ready(ENV, CONTEXT));
  assert.equal(p.observations.readClearDisplay(CONTEXT), null);
  const opens = db.opens;
  assert.equal(p.store.ready(ENV, CONTEXT), null, 'a failed load is not retried on every request');
  assert.equal(db.opens, opens);
  now += 5 * 60 * 1000 + 1;
  db.down = false; db.row = null;
  await p.store.ready(ENV, CONTEXT);
  assert.ok(db.opens > opens, 'it retries after the pause');
  // Memory-only behaviour is untouched: a good read in this process is still a clear picture.
  p.observations.publish('k', evidence, display(complete()));
  assert.equal(p.observations.readClearDisplay(CONTEXT).checkedAt, goodAt);
  // A failed write never throws or blocks.
  db.down = true; await p.store.offer(ENV);
});

test('R5 writes happen only after a complete, non-withheld read', async () => {
  const db = fakeDatabase();
  const p = process_(db);
  const incomplete = complete(); incomplete.liveOverlay.currentPeriodActuals.transactionCoverage = 'incomplete';
  p.observations.publish('a', evidence, display(incomplete)); await p.store.offer(ENV);
  p.observations.publish('b', evidence, display(withheld())); await p.store.offer(ENV);
  assert.equal(db.writes.length, 0, 'neither an incomplete nor a withheld read is written');
  p.observations.publish('c', evidence, display(complete())); await p.store.offer(ENV);
  assert.equal(db.writes.length, 1, 'a complete non-withheld read is written once');
  await p.store.offer(ENV);
  assert.equal(db.writes.length, 1, 'the same picture is not written again');
  const at2 = '2026-08-21T10:00:00.000Z';
  p.observations.publish('d', laterEvidence(at2), display(complete(), at2)); await p.store.offer(ENV);
  assert.equal(db.writes.length, 2, 'a newer good read is written');
  assert.equal(db.row.checkedAt, at2);
  // The statement's own guard: an older picture never replaces a newer saved one.
  const older = process_(db);
  older.observations.publish('e', evidence, display(complete())); await older.store.offer(ENV);
  assert.equal(db.row.checkedAt, at2, 'an older picture never replaces a newer saved one');
});

test('R6 a picture this process already holds is never replaced by the saved one', async () => {
  const saver = process_(fakeDatabase());
  saver.observations.publish('k', evidence, display(complete()));
  const record = Pictures.encode(saver.observations.exportClear());
  const db = fakeDatabase({ row: { checkedAt: goodAt, record } });
  const p = process_(db);
  const newerAt = '2026-08-21T11:00:00.000Z';
  p.observations.publish('k', laterEvidence(newerAt), display(complete(), newerAt));
  await p.store.ready(ENV, CONTEXT);
  p.observations.observeBudget(7);
  assert.equal(p.observations.readClearDisplay(CONTEXT).checkedAt, newerAt, 'the newer in-memory picture stands');
  assert.equal(db.reads, 0, 'with a picture already in memory nothing saved can replace it, so the database is not read (no retry cost either)');
  assert.equal(p.observations.restoreClear(JSON.parse(record).picture), false);
});

test('R7 privacy boundary: only the store sees the picture; no file, no log content, no secret', async () => {
  const db = fakeDatabase();
  const writes = [];
  const originals = ['writeFileSync', 'appendFileSync', 'createWriteStream', 'writeSync', 'openSync'].map(name => [name, fs[name]]);
  for (const [name] of originals) fs[name] = (...args) => { writes.push(name); return originals.find(o => o[0] === name)[1](...args); };
  const p = process_(db);
  try {
    p.observations.publish('k', evidence, display(complete()));
    await p.store.offer(ENV);
    const q = process_(db); await q.store.ready(ENV, CONTEXT);
  } finally { for (const [name, fn] of originals) fs[name] = fn; }
  assert.deepEqual(writes, [], 'nothing is written to any file');
  assert.equal(db.writes.length, 1);
  const record = db.writes[0].record;
  for (const secret of [CANARY, SECRET, 'postgresql://']) assert.ok(!record.includes(secret), 'the saved picture holds no secret: ' + secret);
  const body = JSON.parse(record);
  assert.deepEqual(Object.keys(body).sort(), ['picture', 'schema', 'source']);
  assert.deepEqual(Object.keys(body.picture).sort(), Object.keys(p.observations.exportClear()).sort(), 'exactly what the retained picture already holds');
  const allowedKeys = new Set([
    'type', 'outcome', 'validationMs', 'fromBootMs', 'sessionWaitMs', 'dbReadMs',
    'workerStartupMs', 'parseStructureMs', 'forecastProjectMs', 'attestState', 'readyWaitMs',
  ]);
  for (const out of [p.out, ...[]]) for (const line of out.lines) {
    const parsed = JSON.parse(line);
    assert.ok(['retained-picture', 'retained-picture-ready', 'retained-picture-attest'].includes(parsed.type), 'closed log type');
    for (const [k, v] of Object.entries(parsed)) {
      assert.ok(allowedKeys.has(k), 'closed log key: ' + k);
      if (k.endsWith('Ms')) assert.ok(Number.isInteger(v) && v >= 0, 'integer ms: ' + k);
      else assert.match(String(v), /^[a-z-]+$/, 'closed code value: ' + k);
    }
  }
});

test('R8 inert without the switch or the database URL', async () => {
  for (const env of [{}, { [FLAG]: 'on' }, { [URL_ENV]: ENV[URL_ENV] }, { ...ENV, [FLAG]: 'off' }]) {
    const db = fakeDatabase();
    const p = process_(db, { env });
    assert.equal(p.store.ready(env), null);
    p.observations.publish('k', evidence, display(complete()));
    await p.store.offer(env);
    assert.equal(db.opens, 0, 'no connection is opened');
  }
});

function busyNotice(out) {
  const { promise: busy, resolve } = Promise.withResolvers();
  return { busy, log(line) { out.log(line); if (JSON.parse(line).outcome === 'busy') resolve(); } };
}

test('R9 the archive release saves the newest clear picture, without another refresh', async () => {
  const db = fakeDatabase();
  const gate = SessionGate.create();
  const release = gate.tryAcquire();
  const observations = Memory.create(), out = quiet();
  const notice = busyNotice(out);
  const store = Pictures.create({ env: ENV, observations, open: db.open, gate, log: notice.log,
    sessionWaitMs: 10, busyRetryWaitMs: 1000 });
  observations.publish('k', evidence, display(complete()));
  const saved = store.offer(ENV);
  let watchdog;
  try {
    await Promise.race([notice.busy, new Promise((_, reject) => {
      watchdog = setTimeout(() => reject(new Error('archive never reported busy')), 1000);
    })]);
  } finally { clearTimeout(watchdog); }
  assert.equal(db.opens, 0, 'no session is opened while another holds the archive');
  const next = '2026-08-21T09:00:00.000Z', latest = '2026-08-21T10:00:00.000Z';
  observations.publish('k2', laterEvidence(next), display(complete(), next));
  observations.publish('k3', laterEvidence(latest), display(complete(), latest));
  // No later offer: retry must read memory at release, not hold a
  // pre-encoded copy or wait for another completed refresh.
  release();
  await saved;
  assert.deepEqual(db.writes.map(row => row.checkedAt), [latest]);
  const reboot = process_(db);
  await reboot.store.ready(ENV, CONTEXT);
  assert.equal(reboot.observations.readClearDisplay(CONTEXT), null, 'restore still needs confirmed identity');
  reboot.observations.observeBudget(7);
  assert.equal(reboot.observations.readClearDisplay(CONTEXT).checkedAt, latest);
});

test('R9a a page read that takes the session right after a long capture does not cost the save', async () => {
  const db = fakeDatabase(), gate = SessionGate.create(), capture = gate.tryAcquire();
  const observations = Memory.create(), notice = busyNotice(quiet());
  const store = Pictures.create({ env: ENV, observations, open: db.open, gate, log: notice.log,
    sessionWaitMs: 7000, busyRetryWaitMs: 20000 });
  observations.publish('k', evidence, display(complete()));
  const saved = store.offer(ENV);
  await notice.busy;
  await settle(); // the save is now waiting for the capture to finish
  capture();
  const read = gate.tryAcquire(); // the page's read is next, and holds the session longer than a validation takes
  setTimeout(read, 5000);
  await saved;
  assert.deepEqual(db.writes.map(row => row.checkedAt), [goodAt], 'saved after the short read, not dropped');
});

test('R9b a release after the retry bound does not write or spin', async () => {
  const db = fakeDatabase();
  const gate = SessionGate.create(), release = gate.tryAcquire();
  const observations = Memory.create(), out = quiet();
  const notice = busyNotice(out);
  const store = Pictures.create({ env: ENV, observations, open: db.open, gate, log: notice.log,
    sessionWaitMs: 5, busyRetryWaitMs: 15 });
  observations.publish('k', evidence, display(complete()));
  const saved = store.offer(ENV);
  let watchdog;
  try {
    await Promise.race([notice.busy, new Promise((_, reject) => {
      watchdog = setTimeout(() => reject(new Error('archive never reported busy')), 1000);
    })]);
  } finally { clearTimeout(watchdog); }
  await Promise.race([saved, new Promise(resolve => setTimeout(resolve, 30))]);
  assert.equal(out.lines.filter(line => JSON.parse(line).outcome === 'busy').length, 1);
  release();
  await settle();
  assert.equal(db.opens, 0);
  await store.offer(ENV);
  assert.equal(db.writes.length, 1, 'a later normal offer still saves');
});

test('R10 the SQL layer: fixed table, parameterised, guarded, sanitised', async () => {
  const calls = [];
  const client = { query: async (text, values = []) => { calls.push({ text, values });
    if (/^SELECT/.test(text)) return { command: 'SELECT', rows: [{ record: 'stored-text' }] };
    return { command: 'INSERT', rowCount: 1 }; } };
  const store = Pg.createPeriodHistoryPostgresStore({ client });
  assert.equal(await store.readPicture(), 'stored-text');
  assert.equal(await store.writePicture({ checkedAt: goodAt, record: '{"x":1}' }), 'written');
  const insert = calls.find(c => /^INSERT/.test(c.text));
  assert.match(insert.text, /"atlas_retained_picture"\.picture/);
  assert.match(insert.text, /checked_at < EXCLUDED\.checked_at/, 'never replaces a newer saved picture');
  assert.deepEqual(insert.values, [goodAt, '{"x":1}'], 'values are parameters, never in the statement text');
  assert.ok(!/revisions|capture_window_claims/.test(calls.map(c => c.text).join(' ')), 'never touches the history tables');
  for (const bad of [{}, { checkedAt: goodAt }, { checkedAt: 'now', record: 'x' }, { checkedAt: goodAt, record: '' },
    { checkedAt: goodAt, record: 'x'.repeat(Pg.PICTURE_MAX_BYTES + 1) }]) {
    await assert.rejects(store.writePicture(bad), e => e.code === 'history-picture-invalid');
  }
  const failing = Pg.createPeriodHistoryPostgresStore({ client: { query: async () => { throw new Error('boom ' + CANARY); } } });
  for (const op of [() => failing.readPicture(), () => failing.writePicture({ checkedAt: goodAt, record: 'x' })]) {
    await assert.rejects(op(), e => e.code === 'history-io-failed' && !String(e.message).includes(CANARY));
  }
  const two = Pg.createPeriodHistoryPostgresStore({ client: { query: async () => ({ command: 'SELECT', rows: [{ record: 'a' }, { record: 'b' }] }) } });
  await assert.rejects(two.readPicture(), e => e.code === 'history-io-failed');
});

test('R11 mutation check: a writer that ignores the withheld rule is caught by R5/R2', async () => {
  // The guard is validPicture(): prove it is what refuses a withheld picture, by asking it directly.
  const p = process_(fakeDatabase());
  p.observations.publish('k', evidence, display(complete()));
  const picture = p.observations.exportClear();
  assert.ok(Pictures.encode(picture));
  const held = structuredClone(picture); held.data.liveOverlay.operatingPlan = 'unavailable';
  assert.equal(Pictures.encode(held), null, 'a withheld picture cannot be encoded');
  const card = structuredClone(picture); card.data.refreshTrust = { coverageLimits: [{ id: 'card-purchase-coverage-unconfirmed', text: 'x' }] };
  assert.equal(Pictures.encode(card), null, 'a card-coverage hold cannot be encoded');
});

// ---- Identity: the saved picture is only ever served to the live household it came from (LEAD 15, Dot) ----
const savedRow = () => { const p = process_(fakeDatabase()); p.observations.publish('k', evidence, display(complete()));
  return { checkedAt: goodAt, record: Pictures.encode(p.observations.exportClear()) }; };

test('I1 demo mode never loads or writes it, and demo never overwrites it', async () => {
  const demoEnv = { ...ENV, ATLAS_DEMO: '1' };
  const db = fakeDatabase({ row: savedRow() });
  const before = db.row.record;
  const p = process_(db, { env: demoEnv });
  assert.equal(p.store.ready(demoEnv, CONTEXT), null, 'no load in demo mode');
  p.observations.publish('k', evidence, display(complete(), goodAt));
  await p.store.offer(demoEnv);
  assert.equal(db.opens, 0, 'no connection is opened in demo mode');
  assert.equal(db.row.record, before, 'the saved picture is untouched');
  // The demo server's own startup refuses an environment carrying the switch or the database URL.
  const Demo = require('../scripts/demo-server');
  const priorExit = process.exitCode, priorError = console.error;
  console.error = () => {};
  try {
    for (const extra of [{ [FLAG]: 'on' }, { [URL_ENV]: ENV[URL_ENV] }]) {
      process.exitCode = undefined;
      Demo.start({ ATLAS_DEMO: '1', PORT: '0', ...extra });
      assert.equal(process.exitCode, 1, 'demo refuses to start with a period-history key present');
    }
  } finally { console.error = priorError; process.exitCode = priorExit; }
});

test('an unknown boot context cannot spend the valid retained-picture read', async () => {
  const db = fakeDatabase({ row: savedRow() });
  const p = process_(db);
  await p.store.ready(ENV, null);
  assert.equal(db.opens, 0, 'no archive session is opened without a source context');
  assert.equal(db.reads, 0);
  assert.equal(p.observations.readClearDisplay(CONTEXT), null);
  assert.equal(p.observations.exportClear(), null);

  await p.store.ready(ENV, CONTEXT);
  assert.equal(db.reads, 1, 'a later request with the known context can still load once');
  assert.equal(p.observations.readClearDisplay(CONTEXT), null, 'the source context is not a household confirmation');
  assert.equal(p.observations.exportClear(), null);
  p.observations.observeBudget(7);
  assert.equal(p.observations.readClearDisplay(CONTEXT)?.checkedAt, goodAt);
  assert.equal(p.observations.replayHousehold('k', goodAt), null, 'restoring does not qualify the picture for replay');
});

test('I2 a picture computed under another live source or household is ignored after a restart', async () => {
  const otherContext = { accountMap: { invented: 'other' }, categoryMapping: [] };
  for (const live of [otherContext, null, undefined]) {
    const db = fakeDatabase({ row: savedRow() });
    const p = process_(db);
    await p.store.ready(ENV, live);
    p.observations.observeBudget(7);
    assert.equal(p.observations.readClearDisplay(CONTEXT), null, 'a different or unknown source context restores nothing');
    assert.equal(p.observations.readClearDisplay(live || CONTEXT), null);
    assert.ok(p.out.lines.some(line => line.includes('ignored-identity')));
  }
  // Same source, but the credential now belongs to another household account: dropped for good.
  const db = fakeDatabase({ row: savedRow() });
  const p = process_(db);
  await p.store.ready(ENV, CONTEXT);
  p.observations.observeBudget(8);
  assert.equal(p.observations.readClearDisplay(CONTEXT), null, 'a different household account never sees it');
  p.observations.observeBudget(7);
  assert.equal(p.observations.readClearDisplay(CONTEXT), null, 'and it is not revived by a later match');
  p.observations.publish('k', laterEvidence('2026-08-21T09:00:00.000Z'), display(withheld(), '2026-08-21T09:00:00.000Z'));
  assert.equal(p.observations.readClearDisplay(CONTEXT), null, 'a withheld read cannot resurrect it');
  assert.equal(p.observations.exportClear(), null);
});

test('I2b the same source is still the same after a restart when a budget category has blank fields', async () => {
  // Switch rehearsal, Finding 7: a category with no class (or no "from") was held in memory as a blank field, which the
  // database does not keep, so the saved picture was thrown away after every restart as another source's.
  const { displayKey } = require('../scripts/server-live-refresh');
  const world = require('./fixtures/saved-history-household').household({ day: '2026-10-12' });
  const env = { ...ENV, [require('../scripts/provider-observe').MAP_JSON_ENV]: JSON.stringify(world.accountMap) };
  const key = categories => displayKey({ ...world.data, plan: { ...world.data.plan, budget: { categories } } }, env);
  const blank = key([{ id: 'groceries', from: ['Groceries'] }, { id: 'pets', class: 'essential' }]);
  const db = fakeDatabase(), first = process_(db);
  first.observations.publish('k', evidence, { ...display(complete()), context: blank });
  await first.store.offer(ENV);
  assert.equal(db.writes.length, 1, 'saved');
  const reopen = async live => {
    const p = process_(db);
    await p.store.ready(ENV, live);
    p.observations.observeBudget(7);
    return p.observations.readClearDisplay(live);
  };
  assert.equal((await reopen(key([{ id: 'groceries', from: ['Groceries'] }, { id: 'pets', class: 'essential' }])))?.checkedAt, goodAt, 'restored');
  for (const other of [[{ id: 'groceries', from: ['Groceries'], class: 'essential' }, { id: 'pets', class: 'essential' }],
    [{ id: 'groceries', from: ['Food'] }, { id: 'pets', class: 'essential' }], [{ id: 'groceries', from: ['Groceries'] }]]) {
    assert.equal(await reopen(key(other)), null, 'a real difference is still another source');
  }
});

test('I3 identity unconfirmed at boot: nothing is served or saved (memory-only)', async () => {
  const db = fakeDatabase({ row: savedRow() });
  const p = process_(db);
  await p.store.ready(ENV, CONTEXT);
  // No current read has confirmed the household yet (for example the provider is unreachable).
  assert.equal(p.observations.readClearDisplay(CONTEXT), null);
  assert.equal(p.observations.readDisplay(CONTEXT), null);
  assert.equal(p.observations.exportClear(), null, 'an unconfirmed picture is never exported for saving');
  await p.store.offer(ENV);
  assert.equal(db.writes.length, 0);
  // Confirmation by the same household serves it; a complete read afterwards replaces it normally.
  p.observations.observeBudget(7);
  assert.equal(p.observations.readClearDisplay(CONTEXT).checkedAt, goodAt);
  // A rows that is not marked live is refused.
  const parsed = JSON.parse(savedRow().record);
  for (const mutate of [r => { delete r.source; }, r => { r.source = 'demo'; }]) {
    const copy = structuredClone(parsed); mutate(copy);
    assert.equal(Pictures.decode(JSON.stringify(copy)), null, 'a picture not marked live is refused');
  }
});

test('I4 the archive handle stays append-only: the picture has its own separate interface', async t => {
  const { pgWorld, URL_VALUE } = require('./fixtures/period-history-pg-double');
  if (Object.keys(process.env).some(k => /^(?:PG.*|NODE_OPTIONS|NODE_TLS_REJECT_UNAUTHORIZED|NODE_EXTRA_CA_CERTS|NODE_USE_SYSTEM_CA|SSL_CERT_FILE|SSL_CERT_DIR|OPENSSL_.*)$/i.test(k))) return t.skip('TLS-trust variables present');
  const archive = await Pg.openPeriodHistoryPostgres({ env: { [Pg.ENV_NAME]: URL_VALUE }, Client: pgWorld().Client });
  assert.deepEqual(Object.keys(archive).sort(), ['append', 'claimWindow', 'onLoss', 'read', 'retire', 'status'],
    'no picture operation on the archive handle');
  await archive.retire();
  const picture = await Pg.openRetainedPicturePostgres({ env: { [Pg.ENV_NAME]: URL_VALUE }, Client: pgWorld().Client });
  assert.deepEqual(Object.keys(picture).sort(), ['onLoss', 'readPicture', 'retire', 'status', 'writePicture'],
    'the picture handle carries only the picture operations');
  await picture.retire();
});

test('I5 a growth or unusable picture is never saved or restored (byte cap and projectable check)', () => {
  const p = process_(fakeDatabase());
  p.observations.publish('k', evidence, display(complete()));
  const picture = p.observations.exportClear();
  assert.ok(Pictures.encode(picture));
  const broken = structuredClone(picture); delete broken.data.meta; delete broken.data.liveOverlay.effectiveAsOf;
  assert.equal(Pictures.encode(broken), null, 'an unusable picture is not saved either');
  const wide = structuredClone(picture); wide.data.invented = 'é'.repeat(Pictures.MAX_BYTES / 2 + 1);
  assert.equal(Pictures.encode(wide), null, 'size is capped in bytes, not characters');
});

// ---- The unusable-picture class, closed once (Astra review, 20a3a801): a family, not one example ----
const F = require('../public/forecast');
const INCOMPLETE = {
  'plan is empty': p => { p.data.plan = {}; }, 'plan is an array': p => { p.data.plan = []; }, 'plan is text': p => { p.data.plan = 'x'; },
  'bills missing': p => { p.data.plan.bills = null; }, 'bills are text': p => { p.data.plan.bills = 'x'; },
  'bill rows are junk': p => { p.data.plan.bills = [null, 7]; },
  'starting cash missing': p => { p.data.plan.startingCash = null; }, 'starting cash breakdown is text': p => { p.data.plan.startingCash.breakdown = 'x'; },
  'income is a number': p => { p.data.plan.income = 7; }, 'income missing': p => { p.data.plan.income = null; },
  'budget is empty': p => { p.data.plan.budget = {}; }, 'budget missing': p => { p.data.plan.budget = null; },
  'debts are text': p => { p.data.debts = 'x'; },
  'meta missing': p => { p.data.meta = null; },
  'as-of is not a calendar day (Feb 30)': p => { p.data.meta.asOf = '2026-02-30'; },
  'as-of month 13': p => { p.data.meta.asOf = '2026-13-01'; },
  'as-of is a word': p => { p.data.meta.asOf = 'yesterday'; }, 'as-of is a number': p => { p.data.meta.asOf = 20260820; },
  'checked-at is not a calendar day': p => { p.checkedAt = '2026-02-30T10:00:00.000Z'; },
  'effective as-of is not a calendar day': p => { p.data.liveOverlay.effectiveAsOf = '2026-02-30'; },
  'actuals missing': p => { p.data.liveOverlay.currentPeriodActuals = null; },
  'refresh trust missing': p => { p.data.refreshTrust = null; },
};
test('R12 structurally incomplete pictures stay unavailable after identity is confirmed, and Budget compute stays usable', async () => {
  const source = process_(fakeDatabase());
  source.observations.publish('k', evidence, display(complete()));
  const good = source.observations.exportClear();
  assert.ok(Pictures.encode(good), 'the intact control is saved');
  let rawThrows = 0;
  for (const [name, mutate] of Object.entries(INCOMPLETE)) {
    const broken = structuredClone(good); mutate(broken);
    // The dry run is the page's own computation: where the page would throw, the row must not get that far.
    let throws = false;
    try { F.recommend(broken.data.plan, broken.data.meta && broken.data.meta.asOf, F.budgetRecommendInputs(broken.data, { periods: null })); }
    catch (_) { throws = true; rawThrows++; }
    assert.equal(Pictures.encode(broken), null, 'not saved: ' + name);
    const record = JSON.stringify({ schema: Pictures.SCHEMA, source: 'live', picture: broken });
    assert.equal(Pictures.decode(record), null, 'not decoded: ' + name);
    const db = fakeDatabase({ row: { checkedAt: goodAt, record } });
    const p = process_(db);
    await p.store.ready(ENV, CONTEXT);
    p.observations.observeBudget(7);
    assert.equal(p.observations.holdsPicture(), false, 'nothing installed: ' + name);
    assert.equal(p.observations.readClearDisplay(CONTEXT), null, 'unavailable after confirmation: ' + name);
    assert.equal(p.observations.readDisplay(CONTEXT), null, 'and not the newest display either: ' + name);
    // A withheld first read after the bad row still shows the honest unavailable state, never the bad picture.
    p.observations.publish('w', laterEvidence('2026-08-21T09:00:00.000Z'), display(withheld(), '2026-08-21T09:00:00.000Z'));
    assert.equal(p.observations.readClearDisplay(CONTEXT), null, 'a withheld read cannot resurrect it: ' + name);
    void throws;
  }
  assert.ok(rawThrows >= 10, 'the family really includes pictures on which the page computation throws (' + rawThrows + ')');
  // The intact picture, by contrast, restores and its Budget computation runs.
  const db = fakeDatabase({ row: { checkedAt: goodAt, record: Pictures.encode(good) } });
  const ok = process_(db);
  await ok.store.ready(ENV, CONTEXT); ok.observations.observeBudget(7);
  const shown = ok.observations.readClearDisplay(CONTEXT);
  assert.ok(shown);
  assert.ok(Array.isArray(F.recommend(shown.data.plan, shown.data.meta.asOf, F.budgetRecommendInputs(shown.data, { periods: null })).payPeriodViews));
});

test('R13 production save and restore run the same projection outside the request thread', async () => {
  const db = fakeDatabase();
  const p = process_(db);
  p.observations.publish('k', evidence, display(complete()));
  const forecastPath = require.resolve('../public/forecast');
  const forecastModule = require.cache[forecastPath];
  const original = forecastModule.exports;
  let requestThreadCalls = 0;
  // An in-process dry run is rejected; the real worker loads its own Forecast.
  forecastModule.exports = { ...original, recommend() { requestThreadCalls++; throw new Error('request-thread projection'); } };
  try {
    await p.store.offer(ENV);
    assert.equal(requestThreadCalls, 0);
    assert.equal(db.writes.length, 1);
    const reboot = process_(db);
    await reboot.store.ready(ENV, CONTEXT);
    assert.equal(requestThreadCalls, 0);
    assert.equal(reboot.observations.readClearDisplay(CONTEXT), null);
    reboot.observations.observeBudget(7);
    assert.equal(reboot.observations.readClearDisplay(CONTEXT)?.checkedAt, goodAt);
  } finally { forecastModule.exports = original; }
});

test('R14 delayed restore releases the archive, respects the wait, and cannot replace newer memory', async () => {
  const gate = SessionGate.create(), db = fakeDatabase({ row: savedRow() });
  const observations = Memory.create(), out = quiet();
  const deferred = Promise.withResolvers();
  let finish;
  const store = Pictures.create({ env: ENV, observations, open: db.open, gate, log: out.log,
    restoreWaitMs: 20, validate(op, value) {
      assert.equal(op, 'decode');
      assert.equal(db.retired, 1, 'the database connection was already retired');
      const release = gate.tryAcquire();
      assert.ok(release, 'the validation job does not hold the shared archive gate');
      release();
      finish = () => deferred.resolve(Pictures.decode(value));
      return deferred.promise;
    } });
  let watchdog;
  try {
    await Promise.race([store.ready(ENV, CONTEXT), new Promise((_, reject) => {
      watchdog = setTimeout(() => reject(new Error('the caller did not stop waiting')), 1000);
    })]);
    assert.equal(typeof finish, 'function');
    assert.equal(observations.holdsPicture(), false);
    const next = '2026-08-21T09:00:00.000Z';
    observations.publish('newer', laterEvidence(next), display(complete(), next));
    finish();
    await settle();
    assert.equal(observations.readClearDisplay(CONTEXT)?.checkedAt, next);
    assert.ok(out.lines.some(line => JSON.parse(line).outcome === 'kept-memory'));
  } finally { clearTimeout(watchdog); deferred.resolve(null); }
});

test('R15 a newer offer supersedes a slow save validation before any archive write', async () => {
  const db = fakeDatabase(), gate = SessionGate.create();
  const observations = Memory.create();
  const deferred = Promise.withResolvers(), latestWritten = Promise.withResolvers();
  let validations = 0;
  const store = Pictures.create({ env: ENV, observations, open: db.open, gate,
    log(line) { if (JSON.parse(line).outcome === 'written') latestWritten.resolve(); },
    validate(op, input) {
      assert.equal(op, 'encode');
      const release = gate.tryAcquire();
      assert.ok(release);
      release();
      return ++validations === 1 ? deferred.promise.then(() => Pictures.encode(input)) : Pictures.encode(input);
    } });
  observations.publish('older', evidence, display(complete()));
  const older = store.offer(ENV);
  const next = '2026-08-21T09:00:00.000Z';
  observations.publish('newer', laterEvidence(next), display(complete(), next));
  store.offer(ENV);
  assert.equal(db.opens, 0);
  deferred.resolve();
  await older;
  let watchdog;
  try {
    await Promise.race([latestWritten.promise, new Promise((_, reject) => {
      watchdog = setTimeout(() => reject(new Error('latest picture was not saved')), 1000);
    })]);
  } finally { clearTimeout(watchdog); }
  assert.deepEqual(db.writes.map(row => row.checkedAt), [next]);
  assert.equal(validations, 2);
});

test('R16 late restore still requires the current source mapping', async () => {
  const db = fakeDatabase({ row: savedRow() }), observations = Memory.create(), out = quiet();
  const deferred = Promise.withResolvers();
  const started = Promise.withResolvers();
  const store = Pictures.create({ env: ENV, observations, open: db.open, gate: SessionGate.create(), log: out.log,
    validate(_op, value) {
      started.resolve();
      return deferred.promise.then(() => Pictures.decode(value));
    } });
  const original = store.ready(ENV, CONTEXT);
  await started.promise;
  const changed = store.ready(ENV, { ...CONTEXT, categoryMapping: ['invented-remapping'] });
  deferred.resolve();
  await Promise.all([original, changed]);
  observations.observeBudget(7);
  assert.equal(observations.holdsPicture(), false);
  assert.ok(out.lines.some(line => JSON.parse(line).outcome === 'ignored-identity'));
});

test('R17 a bounded boot restore can finish after the current refresh proves identity', async () => {
  for (const [accountId, current, expect] of [['7', true, true], ['8', true, false], ['7', false, false]]) {
    // The persisted identity uses the provider's normalized string.
    const picture = { ...display(complete()), householdAccountId: '7', lastBudgetAccountId: '7' };
    const db = fakeDatabase({ row: { record: Pictures.encode(picture) } });
    const observations = Memory.create(), started = Promise.withResolvers(), decoded = Promise.withResolvers();
    const store = Pictures.create({ env: ENV, observations, open: db.open, gate: SessionGate.create(),
      log() {}, validate(_op, value) { started.resolve(); return decoded.promise.then(() => Pictures.decode(value)); } });
    const ready = store.ready(ENV, CONTEXT);
    await started.promise;
    let stillCurrent = true;
    if (store.attestRestore) store.attestRestore(CONTEXT, accountId, () => stillCurrent);
    else observations.confirmRestored(accountId);
    assert.equal(observations.readClearDisplay(CONTEXT), null, 'no picture is published before validation');
    stillCurrent = current;
    decoded.resolve();
    await ready;
    assert.equal(observations.readClearDisplay(CONTEXT)?.checkedAt ?? null, expect ? goodAt : null);
    assert.equal(observations.replayHousehold('k', goodAt), null, 'never qualifies a restored picture for replay');
    if (accountId !== '7') {
      observations.confirmRestored('7');
      assert.equal(observations.readClearDisplay(CONTEXT), null, 'a conflicting proof discards the saved picture');
    }
  }
});

// Production retry timers are unref'd so they cannot keep the server alive.
// These standalone tests intentionally wait on them. Keep only the test
// process alive, and always clear the reference on exit or assertion failure.
function keepRetryTestsAlive(t) {
  const keepAlive = setInterval(() => {}, 1000);
  t.after(() => clearInterval(keepAlive));
}

test('R18 a busy archive at boot waits for release and confirms with the still-current refresh proof', { timeout: 15000 }, async t => {
  keepRetryTestsAlive(t);
  for (const [accountId, current, expect] of [['7', true, true], ['8', true, false], ['7', false, false]]) {
    const picture = { ...display(complete()), householdAccountId: '7', lastBudgetAccountId: '7' };
    const db = fakeDatabase({ row: { checkedAt: goodAt, record: Pictures.encode(picture) } });
    const gate = SessionGate.create(), release = gate.tryAcquire();
    const observations = Memory.create(), out = quiet();
    const notice = busyNotice(out);
    const store = Pictures.create({ env: ENV, observations, open: db.open, gate, log: notice.log,
      restoreWaitMs: 30, sessionWaitMs: 10, busyRetryWaitMs: 1000 });
    const ready = store.ready(ENV, CONTEXT);
    await notice.busy;
    await ready;
    assert.equal(db.opens, 0, 'no database session opens while another holder has the gate');
    let stillCurrent = true;
    store.attestRestore(CONTEXT, accountId, () => stillCurrent);
    assert.equal(observations.readClearDisplay(CONTEXT), null, 'nothing is shown before the archive read completes');
    stillCurrent = current;
    release();
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && !out.lines.some(line => ['restored', 'ignored-identity'].includes(JSON.parse(line).outcome))) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(db.reads, 1, 'boot restore reads once after the archive gate releases');
    assert.equal(observations.readClearDisplay(CONTEXT)?.checkedAt ?? null, expect ? goodAt : null);
    assert.equal(observations.replayHousehold('k', goodAt), null, 'never qualifies a restored picture for replay');
  }
});

test('R19 a transient boot store failure recovers on bounded retry with the in-flight proof, and permanent errors do not retry', { timeout: 15000 }, async t => {
  keepRetryTestsAlive(t);
  const picture = { ...display(complete()), householdAccountId: '7', lastBudgetAccountId: '7' };
  const db = fakeDatabase({ down: true, row: { checkedAt: goodAt, record: Pictures.encode(picture) } });
  const observations = Memory.create(), out = quiet();
  const store = Pictures.create({ env: ENV, observations, open: db.open, gate: SessionGate.create(), log: out.log,
    bootRetryDelayMs: 25, maxBootRetries: 2 });
  await store.ready(ENV, CONTEXT);
  assert.equal(db.opens, 1);
  assert.equal(observations.readClearDisplay(CONTEXT), null);
  // Proof arrives from the already-running boot refresh after the initial read failed.
  let stillCurrent = true;
  store.attestRestore(CONTEXT, '7', () => stillCurrent);
  db.down = false;
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline && !observations.readClearDisplay(CONTEXT)) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(observations.readClearDisplay(CONTEXT)?.checkedAt, goodAt, 'bounded boot retry restores and confirms the saved picture');
  assert.equal(db.opens, 2);
  stillCurrent = false;

  // Bounded when the database stays down: at most maxBootRetries retries, never unbounded.
  const downDb = fakeDatabase({ down: true });
  const downObs = Memory.create();
  const downStore = Pictures.create({ env: ENV, observations: downObs, open: downDb.open, gate: SessionGate.create(), log() {},
    bootRetryDelayMs: 15, maxBootRetries: 2 });
  await downStore.ready(ENV, CONTEXT);
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(downDb.opens, 3, 'initial attempt plus at most maxBootRetries');

  // Permanent configuration error does not schedule boot retries.
  let configOpens = 0;
  const badConfig = Pictures.create({ env: ENV, observations: Memory.create(), gate: SessionGate.create(), log() {},
    bootRetryDelayMs: 15, maxBootRetries: 2,
    open: async () => { configOpens++; const e = new Error('history-store-config-invalid'); e.code = 'history-store-config-invalid'; throw e; } });
  await badConfig.ready(ENV, CONTEXT);
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(configOpens, 1, 'permanent config error is not retried');
});

// #2242 / #2297: a saved picture that is not restored, or a good picture that is not saved, says why in one fixed code. A
// validation timeout, a validation worker that cannot run and a picture judged invalid used to share one code on restore
// ("ignored-unreadable"), and a save that failed validation or had nothing clear to save logged nothing at all.
const outcomes = out => out.lines.map(line => JSON.parse(line)).filter(l => l.type === 'retained-picture').map(l => l.outcome);
const withStore = (db, options) => {
  const observations = Memory.create(), out = quiet();
  const store = Pictures.create({ env: ENV, observations, open: db.open, gate: SessionGate.create(), log: out.log, ...options });
  return { observations, store, out };
};

test('W1 restore: a validation worker that is too slow, one that cannot run, and an invalid picture are three different codes', async () => {
  const slow = withStore(fakeDatabase({ row: savedRow() }), { restoreValidationWaitMs: 1 });
  await slow.store.ready(ENV, CONTEXT);
  assert.deepEqual(outcomes(slow.out), ['ignored-validation-timeout'], 'the real worker cannot answer in 1 ms');
  assert.equal(slow.observations.holdsPicture(), false, 'nothing is installed on a timeout');

  const broken = withStore(fakeDatabase({ row: savedRow() }), { validate: (_op, _text, report) => { report('unavailable'); return null; } });
  await broken.store.ready(ENV, CONTEXT);
  assert.deepEqual(outcomes(broken.out), ['ignored-validation-unavailable']);

  const invalid = withStore(fakeDatabase({ row: { checkedAt: goodAt, record: JSON.stringify({ schema: Pictures.SCHEMA, source: 'live', picture: { invented: true } }) } }), {});
  await invalid.store.ready(ENV, CONTEXT);
  assert.deepEqual(outcomes(invalid.out), ['ignored-unreadable'], 'only a picture judged invalid keeps the old code');

  const fine = withStore(fakeDatabase({ row: savedRow() }), {});
  await fine.store.ready(ENV, CONTEXT);
  assert.deepEqual(outcomes(fine.out), ['restored'], 'control: a good saved picture still restores');
});

test('W2 save: nothing clear to save, a validation timeout, a worker that cannot run and an invalid picture are said, a good save is unchanged', async () => {
  const empty = withStore(fakeDatabase(), {});
  await empty.store.offer(ENV);
  assert.deepEqual(outcomes(empty.out), ['save-skipped-no-clear-picture']);

  const slow = withStore(fakeDatabase(), { validationWaitMs: 1 });
  slow.observations.publish('k', evidence, display(complete()));
  await slow.store.offer(ENV);
  assert.deepEqual(outcomes(slow.out), ['save-validation-timeout']);

  const broken = withStore(fakeDatabase(), { validate: (_op, _picture, report) => { report('unavailable'); return null; } });
  broken.observations.publish('k', evidence, display(complete()));
  await broken.store.offer(ENV);
  assert.deepEqual(outcomes(broken.out), ['save-validation-unavailable']);

  const invalid = withStore(fakeDatabase(), { validate: () => null });
  invalid.observations.publish('k', evidence, display(complete()));
  await invalid.store.offer(ENV);
  assert.deepEqual(outcomes(invalid.out), ['save-invalid']);

  const db = fakeDatabase();
  const good = withStore(db, {});
  good.observations.publish('k', evidence, display(complete()));
  await good.store.offer(ENV);
  assert.deepEqual(outcomes(good.out), ['written']);
  assert.equal(db.writes.length, 1);
  for (const run of [empty, slow, broken, invalid, good]) assert.ok(!run.out.lines.join('').includes(CANARY), 'no log line carries the database address');
});

// #2242 / #2297, boot line 07:02 UTC: the first boot after the reason codes shipped logged ignored-validation-timeout, i.e. the
// real picture's validation outlasted the single 30 s bound while the first refresh ran. A restore validates in the
// background (its caller waits only the 4 s restore wait), so it may keep validating for as long as the refresh may run; a
// save keeps its own, shorter bound.
test('W3 a restore validation is bounded by how long the refresh may run, not by the save bound', async () => {
  const Refresh = require('../scripts/server-live-refresh');
  assert.ok(Pictures.RESTORE_VALIDATION_WAIT_MS >= Refresh.LIVE_REFRESH_TIMEOUT_MS,
    'a restore may keep validating while the refresh it overlaps is still allowed to run');
  assert.ok(Pictures.VALIDATION_WAIT_MS >= Refresh.LIVE_REFRESH_TIMEOUT_MS, 'a save has the same room as a restore');
  // The same real worker, a save-sized bound of 1 ms: a restore (decode) is not cut off by it, a save (encode) still is.
  const restore = withStore(fakeDatabase({ row: savedRow() }), { validationWaitMs: 1 });
  await restore.store.ready(ENV, CONTEXT);
  assert.deepEqual(outcomes(restore.out), ['restored'], 'a restore uses its own, longer bound');
  assert.equal(restore.observations.holdsPicture(), true, 'the saved picture is installed');
  const line = restore.out.lines.map(l => JSON.parse(l)).find(l => l.type === 'retained-picture');
  assert.ok(Number.isInteger(line.validationMs) && line.validationMs >= 0, 'the line says how long the validation took');
  assert.ok(Number.isInteger(line.fromBootMs) && line.fromBootMs >= 0, 'the line carries monotonic boot-relative ms');
  assert.ok(Pictures.ATTEST_STATES.includes(line.attestState), 'the line carries a closed attestState');
  const closedKeys = new Set(['attestState', 'dbReadMs', 'forecastProjectMs', 'fromBootMs', 'outcome', 'parseStructureMs', 'sessionWaitMs', 'type', 'validationMs', 'workerStartupMs']);
  assert.ok(Object.keys(line).every(k => closedKeys.has(k)), 'nothing outside closed diagnostic keys is logged: ' + Object.keys(line).sort().join(','));
  const save = withStore(fakeDatabase(), { validationWaitMs: 1 });
  save.observations.publish('k', evidence, display(complete()));
  await save.store.offer(ENV);
  assert.deepEqual(outcomes(save.out), ['save-validation-timeout'], 'a save keeps the shorter bound');
});

// #2297, second boot after #2361 (save-validation-timeout at 07:48:42 UTC): the real picture validates in 36 to 39 s, so the
// 30 s bound also cut off the SAVE of every fresh picture and the next restart restored an old one. A deliberately slow
// validation worker (600 ms) stands in for the real picture on invented data: shorter than the bound it is saved, longer it
// is not, and the default bound leaves room for the real 36 to 39 s.
const SLOW_WORKER = require('node:path').join(__dirname, 'fixtures', 'slow-retained-picture-validation-worker.js');
test('W4 a save whose validation is slow is still saved, and says how long it took', async () => {
  assert.ok(Pictures.VALIDATION_WAIT_MS >= 60000, 'the default save bound leaves room for a 36 to 39 s validation');
  // A bound shorter than the validation (the old 30 s bound against the real picture): the save is lost, as the log showed.
  const tooShort = withStore(fakeDatabase(), { validationWorker: SLOW_WORKER, validationWaitMs: 150 });
  tooShort.observations.publish('k', evidence, display(complete()));
  await tooShort.store.offer(ENV);
  assert.deepEqual(outcomes(tooShort.out), ['save-validation-timeout']);
  // The default bound: the same slow validation is saved, with the time it took.
  const db = fakeDatabase();
  const slow = withStore(db, { validationWorker: SLOW_WORKER });
  slow.observations.publish('k', evidence, display(complete()));
  await slow.store.offer(ENV);
  assert.deepEqual(outcomes(slow.out), ['written'], 'a slow validation inside the bound is saved');
  assert.equal(db.writes.length, 1);
  const line = slow.out.lines.map(l => JSON.parse(l)).find(l => l.type === 'retained-picture');
  const saveKeys = new Set(['forecastProjectMs', 'fromBootMs', 'outcome', 'parseStructureMs', 'type', 'validationMs', 'workerStartupMs']);
  assert.ok(Object.keys(line).every(k => saveKeys.has(k)), 'only closed save keys are logged: ' + Object.keys(line).sort().join(','));
  assert.ok(line.validationMs >= 500, 'the line reports the validation time: ' + line.validationMs);
  // The same slow worker on restore, default bound: restored.
  const restore = withStore(fakeDatabase({ row: savedRow() }), { validationWorker: SLOW_WORKER });
  await restore.store.ready(ENV, CONTEXT);
  await new Promise(resolve => setTimeout(resolve, 1500));
  assert.ok(outcomes(restore.out).includes('restored'), 'a slow restore validation inside the bound is restored: ' + outcomes(restore.out));
});
