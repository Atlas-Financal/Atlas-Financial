'use strict';
// Real local PostgreSQL proof for the hosted period-history backend. Runs only
// when ATLAS_PERIOD_HISTORY_LOCAL_PG_BIN names a PostgreSQL bin directory;
// otherwise every test is SKIPPED (UNRUN, never PASS). Invented data only.
//   L1 the owner setup SQL in the doc yields a catalog the shared owner accepts
//   L2 PostgreSQL itself refuses UPDATE, DELETE, TRUNCATE and DDL by the writer
//   L3 revisions survive a server restart with every hash intact
//   L6 the saved-picture owner SQL (docs block, run exactly): effective grants, guarded upsert, archive still append-only
//   L4 wrong password, untrusted CA, missing schema and a second session fail
//      closed with only a stage/category/SQLSTATE diagnostic
const test = require('node:test');
const assert = require('node:assert/strict');
const History = require('../scripts/private-period-history');
const Pg = require('../scripts/private-period-history-postgres');
const { startLocalPg, HOST } = require('./fixtures/period-history-local-pg');
const { NEXT, input, capture } = require('./fixtures/private-period-history-input');

const trustClean = !Object.keys(process.env).some(k => /^(?:PG.*|NODE_OPTIONS|NODE_TLS_REJECT_UNAUTHORIZED|NODE_EXTRA_CA_CERTS|NODE_USE_SYSTEM_CA|SSL_CERT_FILE|SSL_CERT_DIR|OPENSSL_.*)$/i.test(k));
let local = null, skip = 'not started';
test.before(async () => {
  if (!trustClean) { skip = 'UNRUN: TLS-trust variables present'; return; }
  const started = await startLocalPg();
  if (started.skip) skip = started.skip; else { local = started; skip = false; }
});
test.after(() => { if (local) local.stop(); });
const open = (extra = {}) => Pg.openPeriodHistoryPostgres({ env: { [Pg.ENV_NAME]: local.url }, Client: local.LocalClient, ...extra });
const unavailable = (category, code) => e => e.code === 'history-store-unavailable' && e.diagnostic?.category === category
  && (code === undefined || e.diagnostic.code === code) && !JSON.stringify(e).includes(local.password) && !String(e.message).includes(HOST);

test('L1-L3 owner SQL, database-enforced append-only, restart persistence', async t => {
  if (skip) return t.skip(skip);
  await local.admin('TRUNCATE atlas_period_history.revisions');
  let store = await open();
  const a = await store.append({ enabled: true, candidate: capture(input()) });
  const b = await store.append({ enabled: true, candidate: capture(input({ day: NEXT, kind: 'closing' })) });
  await store.retire();

  // L2: the writer role, connected directly, cannot rewrite or restructure history.
  const raw = new local.LocalClient({ host: HOST, port: local.port, database: 'neondb', user: 'atlas_period_history_writer',
    password: local.password, ssl: { rejectUnauthorized: true, servername: HOST } });
  await raw.connect();
  try {
    for (const sql of [
      "UPDATE atlas_period_history.revisions SET record = record || ' '",
      'DELETE FROM atlas_period_history.revisions',
      'TRUNCATE atlas_period_history.revisions',
      'CREATE TABLE atlas_period_history.extra (x int)',
      'ALTER TABLE atlas_period_history.revisions ADD COLUMN x int',
      'CREATE TRIGGER t BEFORE INSERT ON atlas_period_history.revisions FOR EACH ROW EXECUTE FUNCTION pg_catalog.suppress_redundant_updates_trigger()',
    ]) await assert.rejects(raw.query(sql), e => e.code === '42501', 'refused: ' + sql.split(' ').slice(0, 2).join(' '));
  } finally { await raw.end(); }

  // L3: a full server restart; a fresh session reads the same verified chain.
  local.restart();
  store = await open();
  const list = await store.read({ expectedHead: b.revisionId });
  assert.deepEqual(list.map(r => r.revisionId), [a.revisionId, b.revisionId]);
  for (const meta of list) {
    const { revisionId, ...body } = await store.read({ revisionId: meta.revisionId });
    assert.equal(History.contract.digest(body), revisionId);
  }
  await store.retire();
});

test('L4 real failures stay closed and code-only', async t => {
  if (skip) return t.skip(skip);
  await assert.rejects(Pg.openPeriodHistoryPostgres({ env: { [Pg.ENV_NAME]: local.url.replace(local.password, 'x' + local.password) },
    Client: local.LocalClient }), unavailable('authentication', '28P01'));
  await assert.rejects(open({ Client: local.UntrustedClient }), unavailable('tls'));
  await assert.rejects(open({ schema: 'absent_schema' }), e => e.code === 'history-store-unavailable' && e.diagnostic?.stage === 'privileges' && ['sql', 'other'].includes(e.diagnostic?.category));
  // A rewrite grant on the real catalog is refused at preflight, then revoked.
  for (const grant of ['UPDATE', 'DELETE', 'TRUNCATE', 'TRIGGER', 'UPDATE (record)', 'REFERENCES (sequence)']) {
    await local.admin(`GRANT ${grant} ON atlas_period_history.revisions TO atlas_period_history_writer`);
    try { await assert.rejects(open(), e => e.code === 'history-store-unavailable' && e.diagnostic?.stage === 'privileges', grant); }
    finally { await local.admin(`REVOKE ${grant} ON atlas_period_history.revisions FROM atlas_period_history_writer`); }
  }
  // CONNECTION LIMIT 1: a second concurrent writer session is refused by PostgreSQL.
  const first = await open();
  await assert.rejects(open(), unavailable('sql', '53300'));
  await first.retire();
});

test('L5 capture_window_claims on real PostgreSQL: INSERT-only role claims once per window; no read, rewrite or delete', async t => {
  if (skip) return t.skip(skip);
  await local.admin('TRUNCATE atlas_period_history.capture_window_claims');
  const claim = { periodStart: '2030-02-01', periodEnd: '2030-02-14', windowStart: '2030-02-15T08:00:00.000Z' };
  const store = await open();
  assert.equal(await store.claimWindow(claim), true, 'first claim');
  assert.equal(await store.claimWindow(claim), false, 'ON CONFLICT DO NOTHING with INSERT only: repeat claim is a no-op');
  assert.equal(await store.claimWindow({ ...claim, windowStart: '2030-02-15T12:00:00.000Z' }), true, 'next window');
  assert.equal(await store.claimWindow({ periodStart: '2030-02-02', periodEnd: '2030-02-15', windowStart: claim.windowStart }), false,
    'another period identity cannot reuse a claimed window');
  await store.retire();
  const second = await open();
  assert.equal(await second.claimWindow(claim), false, 'a new session cannot reclaim the window');
  await second.retire();
  const raw = new local.LocalClient({ host: HOST, port: local.port, database: 'neondb', user: 'atlas_period_history_writer',
    password: local.password, ssl: { rejectUnauthorized: true, servername: HOST } });
  await raw.connect();
  try {
    for (const sql of [
      'SELECT * FROM atlas_period_history.capture_window_claims',
      "UPDATE atlas_period_history.capture_window_claims SET claimed_at = now()",
      'DELETE FROM atlas_period_history.capture_window_claims',
      'TRUNCATE atlas_period_history.capture_window_claims',
    ]) await assert.rejects(raw.query(sql), e => e.code === '42501', 'refused: ' + sql.split(' ').slice(0, 1).join(' '));
  } finally { await raw.end(); }
  // A grant beyond INSERT on the claims table is refused at preflight.
  for (const grant of ['SELECT', 'DELETE', 'UPDATE (claimed_at)']) {
    await local.admin(`GRANT ${grant} ON atlas_period_history.capture_window_claims TO atlas_period_history_writer`);
    try { await assert.rejects(open(), e => e.code === 'history-store-unavailable' && e.diagnostic?.stage === 'privileges', grant); }
    finally { await local.admin(`REVOKE ${grant} ON atlas_period_history.capture_window_claims FROM atlas_period_history_writer`); }
  }
  // An archive without the claims table (set up before it) still opens; claiming is refused.
  await local.admin('DROP TABLE atlas_period_history.capture_window_claims');
  try {
    const legacy = await open();
    await assert.rejects(legacy.claimWindow(claim), e => e.code === 'history-claims-unavailable');
    await legacy.retire();
  } finally {
    await local.admin(`CREATE TABLE atlas_period_history.capture_window_claims (period_start date NOT NULL, period_end date NOT NULL,
      window_start timestamptz NOT NULL, claimed_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (window_start))`);
    await local.admin('GRANT INSERT ON atlas_period_history.capture_window_claims TO atlas_period_history_writer');
  }
});

test('L6 saved last good picture on real PostgreSQL: documented SQL, exact grants, guarded upsert, archive unchanged', async t => {
  if (skip) return t.skip(skip);
  await local.admin('TRUNCATE atlas_retained_picture.picture');
  // The owner preflight still accepts the archive after the picture schema exists (it inspects only atlas_period_history).
  const archive = await open();
  assert.deepEqual(Object.keys(archive).sort(), ['append', 'claimWindow', 'onLoss', 'read', 'retire', 'status'], 'archive handle has no picture operation');
  await archive.retire();
  const store = await Pg.openRetainedPicturePostgres({ env: { [Pg.ENV_NAME]: local.url }, Client: local.LocalClient });
  assert.equal(await store.readPicture(), null, 'nothing saved yet');
  assert.equal(await store.writePicture({ checkedAt: '2030-03-01T10:00:00.000Z', record: '{"invented":"first"}' }), 'written');
  assert.equal(await store.readPicture(), '{"invented":"first"}');
  assert.equal(await store.writePicture({ checkedAt: '2030-03-01T09:00:00.000Z', record: '{"invented":"older"}' }), 'kept-newer',
    'the guarded upsert refuses an older picture');
  assert.equal(await store.writePicture({ checkedAt: '2030-03-01T10:00:00.000Z', record: '{"invented":"same"}' }), 'kept-newer',
    'and an equal one');
  assert.equal(await store.readPicture(), '{"invented":"first"}');
  assert.equal(await store.writePicture({ checkedAt: '2030-03-01T11:00:00.000Z', record: '{"invented":"newer"}' }), 'written');
  assert.equal(await store.readPicture(), '{"invented":"newer"}');
  assert.equal(Number((await local.admin('SELECT count(*)::int AS n FROM atlas_retained_picture.picture')).rows[0].n), 1, 'one row only');
  await store.retire();
  // Effective privileges of the writer role, as the catalog reports them: exactly USAGE + SELECT/INSERT/UPDATE.
  const priv = (await local.admin(`SELECT
    has_schema_privilege('atlas_period_history_writer','atlas_retained_picture','USAGE') AS usage,
    has_schema_privilege('atlas_period_history_writer','atlas_retained_picture','CREATE') AS create_,
    has_table_privilege('atlas_period_history_writer','atlas_retained_picture.picture','SELECT') AS sel,
    has_table_privilege('atlas_period_history_writer','atlas_retained_picture.picture','INSERT') AS ins,
    has_table_privilege('atlas_period_history_writer','atlas_retained_picture.picture','UPDATE') AS upd,
    has_table_privilege('atlas_period_history_writer','atlas_retained_picture.picture','DELETE') AS del,
    has_table_privilege('atlas_period_history_writer','atlas_retained_picture.picture','TRUNCATE') AS trunc,
    has_table_privilege('atlas_period_history_writer','atlas_retained_picture.picture','REFERENCES') AS refs,
    has_table_privilege('atlas_period_history_writer','atlas_retained_picture.picture','TRIGGER') AS trig,
    (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'atlas_retained_picture' AND c.relkind IN ('r','v','m','f','p','S') ) AS relations,
    (SELECT count(*)::int FROM pg_class c WHERE c.relowner = (SELECT oid FROM pg_roles WHERE rolname = 'atlas_period_history_writer')) AS owned`)).rows[0];
  assert.deepEqual({ ...priv }, { usage: true, create_: false, sel: true, ins: true, upd: true, del: false, trunc: false,
    refs: false, trig: false, relations: 1, owned: 0 });
  // PostgreSQL itself refuses delete, truncate and DDL by the writer role on the picture table and schema.
  const raw = new local.LocalClient({ host: HOST, port: local.port, database: 'neondb', user: 'atlas_period_history_writer',
    password: local.password, ssl: { rejectUnauthorized: true, servername: HOST } });
  await raw.connect();
  try {
    for (const sql of [
      'DELETE FROM atlas_retained_picture.picture',
      'TRUNCATE atlas_retained_picture.picture',
      'CREATE TABLE atlas_retained_picture.extra (x int)',
      'ALTER TABLE atlas_retained_picture.picture ADD COLUMN x int',
      'DROP TABLE atlas_retained_picture.picture',
      "UPDATE atlas_period_history.revisions SET record = record || ' '",
      'DELETE FROM atlas_period_history.revisions',
    ]) await assert.rejects(raw.query(sql), e => e.code === '42501', 'refused: ' + sql.split(' ').slice(0, 2).join(' '));
  } finally { await raw.end(); }
});
