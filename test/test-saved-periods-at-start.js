'use strict';
// #2557: the first page after a restart had a dash for every finished pay period. The server had not read its list of saved periods yet, and
// only a page asked for it. Now the server has it read as it starts. Here the server, the reader, the session gate and the archive's own rules are
// the real ones; only the database is not there. Invented household: 1,400.00 pay every second Friday, one Groceries budget of 300.00.
// By hand Oct 9 to 22: 1,400.00 - 50.00 spent = 1,350.00.
const test = require('node:test');
const assert = require('node:assert/strict');
const { household, archive, visit, PAYDAYS } = require('./fixtures/saved-history-household');
const { loadStackPage } = require('./lib/budget-page-harness');
const Live = require('../scripts/live-plan');
const Pg = require('../scripts/private-period-history-postgres');
const Read = require('../scripts/period-history-read');
const Picture = require('../scripts/retained-picture-store');
const SessionGate = require('../scripts/period-history-session-gate');
const { startServer } = require('../server');

const A = PAYDAYS[0], URL_ENV = Pg.ENV_NAME, PASS = 'invented word for the door', SEAL = 'invented seal of the session, long enough';
const ENV = { [Read.FLAG]: 'on', [URL_ENV]: 'postgresql://invented' };
const turns = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const reading = household({ day: '2026-10-24', spend: [['2026-10-12', 50]] });

// A restarted server on this archive. `open` answers for the database.
async function restarted(open, env = ENV) {
  const real = Pg.openPeriodHistoryPostgres, log = console.log;
  Pg.openPeriodHistoryPostgres = open; console.log = () => {};
  const owner = await startServer({ port: 0, host: '127.0.0.1', baseSource: async () => structuredClone(Live.fromObservation(structuredClone(reading)).data),
    env: { ...env, SITE_PASSWORD: PASS, SESSION_SECRET: SEAL } });
  const base = 'http://127.0.0.1:' + owner.server.address().port;
  const login = await fetch(base + '/login', { method: 'POST', redirect: 'manual', body: new URLSearchParams({ password: PASS }) });
  const headers = { cookie: login.headers.get('set-cookie').split(';')[0] };
  return { async page() { return (await fetch(base + '/data.json', { headers })).json(); },
    async close() { await owner.close(); Pg.openPeriodHistoryPostgres = real; console.log = log; } };
}
const button = async data => (await loadStackPage({ data, periods: [] })).blockHtml('timeline')
  .match(new RegExp(`data-stack-period="${A}"[\\s\\S]*?data-stack-chip-amount[^>]*>([^<]*)<`))[1];
// A reader as the server makes it, on its own gate and clock.
function reader({ env = ENV, book = archive(), fail = () => null, hold = null } = {}) {
  const r = { gate: SessionGate.create(), now: 0, opens: 0, order: [] };
  Object.assign(r, Read.create({ env, gate: r.gate, clock: () => r.now, log: () => {}, openStore: async () => {
    r.opens++; r.order.push('periods'); if (hold) await hold;
    if (fail()) throw Object.assign(new Error('invented'), { code: fail() });
    return { ...book.store, async retire() { r.order.push('periods done'); } };
  } }));
  return r;
}

test('the first page after a restart shows the finished period', async () => {
  const book = archive();
  await visit(reading, book);
  const server = await restarted(async () => book.store);
  try {
    const first = await server.page();
    assert.equal(first.periodHistoryStatus, undefined);
    assert.equal(first.periodHistory.find(row => row.content.kind === 'closing').content.period.start, A, 'its saved close');
    assert.equal(await button(first), '+$1,350');
  } finally { await server.close(); }
});

test('an archive that does not answer holds up neither the start nor the page', async () => {
  let answer; const book = archive();
  await visit(reading, book);
  const server = await restarted(() => new Promise(resolve => { answer = () => resolve(book.store); }));
  try {
    const first = await server.page();
    assert.equal(first.periodHistoryStatus.reason, 'history-not-loaded', 'as before');
    assert.equal(await button(first), '—');
    answer(); await turns();
    assert.equal(await button(await server.page()), '+$1,350');
  } finally { await server.close(); }
});

test('a page that opens while its refresh runs has the list too, and it is read once', async () => {
  const book = archive(), r = reader({ book });
  await visit(reading, book);
  r.readAtStart(); await turns();
  const ended = r.gate.refreshStarted();
  assert.equal(r.withHistory({}, { deferRefresh: true }).periodHistory.length, 2);
  ended();
  r.now = Read.REFRESH_MS - 1; r.withHistory({}); await turns();
  assert.equal(r.opens, 1);
  r.now = Read.REFRESH_MS; r.withHistory({}); await turns();
  assert.equal(r.opens, 2, 'every ten minutes, as before');
});

test('a failed reading at the start is not held against the page: it asks again at once', async () => {
  let code = 'history-store-unavailable'; const r = reader({ fail: () => code });
  r.readAtStart(); await turns();
  code = null;
  assert.equal(r.withHistory({}).periodHistoryStatus.reason, 'history-not-loaded'); await turns();
  assert.deepEqual([r.withHistory({}).periodHistoryStatus, r.opens], [undefined, 2]);
  // The page's own failed reading is said and waits ten minutes, as before.
  code = 'history-store-unavailable'; const other = reader({ fail: () => code });
  other.withHistory({}); await turns();
  assert.equal(other.withHistory({}).periodHistoryStatus.reason, 'history-store-unavailable'); await turns();
  assert.equal(other.opens, 1);
});

test('the saved picture of the last reading still loads: it has the archive right after the list, never beside it', async () => {
  let answer; const r = reader({ hold: new Promise(resolve => { answer = resolve; }) });
  const picture = Picture.create({ env: ENV, gate: r.gate, log: () => {}, sessionWaitMs: 5, restoreWaitMs: 20, observations: { holdsPicture: () => false },
    open: async () => { r.order.push('picture'); return { readPicture: async () => null, retire: async () => {} }; } });
  r.readAtStart();
  const waited = picture.ready(ENV, { invented: true }); // the refresh waits for it this long at most, and goes on without it
  await pause(60); await waited;
  assert.deepEqual(r.order, ['periods']);
  answer(); await pause(20);
  assert.deepEqual(r.order, ['periods', 'periods done', 'picture']);
  assert.equal(picture.diagnosticState(), 'none-saved');
});

test('nothing is read at the start without an archive, on hold, or while somebody has the archive', async () => {
  for (const env of [{}, { [URL_ENV]: ' ' }, { ...ENV, [Read.FLAG]: 'hold' }]) {
    const r = reader({ env }); r.readAtStart(); await turns();
    assert.equal(r.opens, 0, JSON.stringify(env));
  }
  const r = reader(), done = r.gate.tryAcquire(() => assert.fail('a save is never stopped for it'));
  r.readAtStart(); await turns();
  assert.equal(r.opens, 0);
  done(); r.withHistory({}); await turns();
  assert.equal(r.opens, 1, 'the page asks for itself');
});
