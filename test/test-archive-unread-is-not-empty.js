'use strict';
/* Can an archive that could not be read look like an empty one (#2781; the lead's question after DOT, comment 8223210472)? An empty archive may pass a save
 * that a filled one holds back (period-history-refresh-capture.js mustWait), so a failed read must never arrive there as "no rows".
 * The real path: the real refresh and the real timed save, the archive's own connection owner and its checks, over the stand-in for the database client that the
 * archive's own tests use. The archive holds December 4 to 17. A new server without a kept picture reads on January 3: nobody can say what December had
 * shown, so it waits; with a truly empty archive it saves at once. On that day the database fails in every way a connection can.
 * Pay 2,000 a period, nothing spent. `node test/test-archive-unread-is-not-empty.js` */
for (const name of Object.keys(process.env)) if (/^(?:PG.*|NODE_OPTIONS|NODE_TLS_REJECT_UNAUTHORIZED|NODE_EXTRA_CA_CERTS|NODE_USE_SYSTEM_CA|SSL_CERT_FILE|SSL_CERT_DIR|OPENSSL_.*)$/i.test(name)) delete process.env[name]; // the owner refuses them
const { test, before, after } = require('node:test'), assert = require('node:assert/strict');
const { at, ready, close, session, step, DEC } = require('./lib/two-savers');
const Pg = require('../scripts/private-period-history-postgres');
const { pgWorld, withClaims, URL_VALUE } = require('./fixtures/period-history-pg-double');
before(ready); after(close);

const failed = code => Object.assign(new Error('invented failure'), { code }), never = () => new Promise(() => {});
const LIST = /^SELECT sequence, revision_id, record FROM/;
// One database: at most one connection, as the archive's role allows. `fault`: what goes wrong from now on.
function database() {
  const world = pgWorld(), db = { world, fault: null, reads: [], active: 0 };
  withClaims(world.catalog);
  class Client extends world.Client {
    async connect() {
      if (db.fault?.connect) await db.fault.connect(this);
      if (db.active) throw failed('53300'); // too many connections for the role
      db.active++; this.live = true;
    }
    async query(text, values) {
      if (LIST.test(text) && db.fault?.list) return db.fault.list(this, () => super.query(text, values));
      return super.query(text, values);
    }
    async end() { if (this.live) { this.live = false; db.active--; } return super.end(); }
  }
  // Every reading of the list that arrives at a saver, by its number of rows.
  db.open = async () => {
    const store = await Pg.openPeriodHistoryPostgres({ env: { [Pg.ENV_NAME]: URL_VALUE }, Client });
    return { ...store, read: async (...args) => { const rows = await store.read(...args); if (Array.isArray(rows)) db.reads.push(rows.length); return rows; } };
  };
  return db;
}
const FAULTS = {
  'the old server still holds the one connection': { connect: () => { throw failed('53300'); } },
  'the database is starting': { connect: () => { throw failed('57P03'); } },
  'the connection never comes about': { connect: never },
  'the read is refused': { list: () => { throw failed('57014'); } },
  'the read never ends': { list: never },
  'the connection breaks during the read': { list: client => { setImmediate(() => client.emit('error', failed('57P01'))); return never(); } },
  'the connection ends during the read': { list: client => { setImmediate(() => client.emit('end')); return never(); } },
  'an answer without its rows': { list: async () => ({ command: 'SELECT' }) },
  'an answer that is no finished SELECT': { list: async () => ({ command: null, rows: [] }) },
  'a list whose beginning is missing': { list: async (_, read) => { const all = await read(); return { ...all, rows: all.rows.slice(1) }; } },
};
const december = db => db.world.committed.map(row => JSON.parse(row.record).content).filter(item => item.kind === 'closing' && item.period.start === DEC.start);
const NEW_SERVER = '2027-01-03';
// The page reads the archive after a save too, over the same one connection, and nobody waits for it: a read that never ends keeps the connection until its own
// time limit. The next step of a play is a day later, so that read has long ended.
const free = async db => { do await new Promise(resolve => setTimeout(resolve, 20)); while (db.active); };
// A household with December 4 to 17 saved, or with nothing saved; then a new server without a kept picture.
async function household(filled) {
  const db = database(), shared = { rows: db.world.committed, picture: null, archive: db.open }, server = session(shared);
  if (filled) await server.refresh(...step([], '2026-12-18', 12), 'ok', true);
  assert.equal(db.world.committed.length > 0, filled);
  await free(db);
  shared.picture = null; server.restart(); db.reads.length = 0;
  return { db, save: { refresh: async day => (await server.refresh(...step([], day, 12), 'ok', true)).cap.at(-1)?.closing, timer: day => server.timed(...step([], day, 12), DEC) } };
}

for (const saver of ['refresh', 'timer']) {
  test(`${saver}: the two controls, a filled archive holds the save and a truly empty one lets it pass`, async () => {
    const filled = await household(true), empty = await household(false);
    assert.equal(await filled.save[saver](NEW_SERVER), 'history-closing-incomplete');
    assert.ok(filled.db.reads.length && filled.db.reads.every(count => count > 0), 'read with its rows');
    assert.deepEqual(december(filled.db), []);
    assert.equal(await empty.save[saver](NEW_SERVER), 'appended');
    assert.deepEqual([empty.db.reads[0], december(empty.db).length], [0, 1]);
  });
  for (const [name, fault] of Object.entries(FAULTS)) test(`${saver}: ${name}`, { concurrency: false }, async () => {
    const { db, save } = await household(true), before = db.world.committed.length;
    db.fault = fault;
    const said = await save[saver](NEW_SERVER);
    assert.match(String(said), /^history-(store-unavailable|io-failed|integrity-failed)$/);
    assert.deepEqual(db.reads, [], 'no list arrives at the saver, and so none without rows');
    assert.deepEqual([db.world.committed.length, december(db)], [before, []], 'nothing is written');
    await free(db);
    // The database is back: the archive has its rows, and the save waits.
    db.fault = null;
    assert.equal(await save[saver]('2027-01-04'), 'history-closing-incomplete');
    assert.ok(db.reads.length && db.reads.every(count => count > 0));
    assert.deepEqual(december(db), []);
  });
}
