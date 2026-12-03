'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createRecordEvidenceStore } = require('../scripts/record-evidence-store');
const { proveConnector } = require('./fixtures/record-evidence-connector');
const { startLocalPg, HOST } = require('./fixtures/period-history-local-pg');

const caller = randomUUID();
const targets = { purchase: [randomUUID()], 'bill-payment': [randomUUID()], 'card-repayment': [randomUUID()] };
const merchant = randomUUID();
const settings = { enabled: true, callerRef: caller, targets, merchantAliases: [merchant] };
const failure = code => error => error.code === code && error.message === code;

function report(kind = 'purchase') {
  return { eventId: randomUUID(), operationId: randomUUID(), expectedRevision: 0,
    record: { kind, targetRef: targets[kind][0], amountCents: 2471, currency: 'CAD', date: '2044-04-08',
      description: kind, sourceKind: 'owner-word', confidence: 'high' } };
}

test('disabled and malformed input cannot submit a database write or reflect raw input', async () => {
  let reads = 0;
  const client = { query: async sql => {
    assert.match(sql, /^SELECT/);
    reads++;
    return { rows: [], rowCount: 0 };
  } };
  assert.throws(() => createRecordEvidenceStore(), failure('record-evidence-disabled'));
  assert.throws(() => createRecordEvidenceStore({ ...settings, callerRef: 'unbound', client }),
    failure('record-evidence-unconfigured'));
  const store = createRecordEvidenceStore({ ...settings, client });
  const cmd = report();
  const invalid = [
    { ...cmd, raw: 'invented material' }, { ...cmd, callerRef: caller },
    { ...cmd, expectedRevision: -1 }, { ...cmd, expectedRevision: 2147483647 },
    { ...cmd, operationId: 'message-123' }, { ...cmd, eventId: cmd.eventId + '\n' },
    ...[{ amountCents: 1.25 }, { amountCents: 0 }, { amountCents: Number.MAX_SAFE_INTEGER + 1 },
      { currency: 'USD' }, { date: '2043-02-29' }, { kind: 'transfer' }, { confidence: 99 },
      { description: 'invented person' }, { description: 'sample@example.invalid' },
      { targetRef: '1234' }, { sourceKind: 'full-message' }, { note: 'unrestricted text' }, { note: 'part-payment' }, { note: null },
      { messageId: 'synthetic' }, { attachment: {} }, { accountNumber: 'fictional' },
      { url: 'https://example.invalid' }, { raw: {} }].map(change => ({ ...cmd, record: { ...cmd.record, ...change } })),
  ];
  const hidden = { ...cmd.record };
  Object.defineProperty(hidden, 'extra', { value: 'invented hidden text' });
  invalid.push({ ...cmd, record: hidden });
  const accessor = { ...cmd.record };
  Object.defineProperty(accessor, 'note', { enumerable: true, get() { throw Error('must not read'); } });
  invalid.push({ ...cmd, record: accessor });
  for (const candidate of invalid) await assert.rejects(store.append(candidate), failure('record-evidence-invalid'));
  assert.equal(reads, 0);
  for (const change of [{ targetRef: targets['bill-payment'][0] }, { description: randomUUID() }]) {
    await assert.rejects(store.append({ ...cmd, record: { ...cmd.record, ...change } }), failure('record-evidence-invalid'));
  }
  // Catalog misses may check only the opaque operation key for a previous receipt.
  assert.equal(reads, 2);
  await assert.rejects(store.readReceipt('invented raw id'), failure('record-evidence-invalid'));
  const offline = createRecordEvidenceStore({ ...settings, client: { query: async () => { throw Error('private driver detail'); } } });
  await assert.rejects(offline.append(cmd), failure('record-evidence-read-unavailable'));
});

test('disabled and authorized OAuth MCP paths over a synthetic evidence store', async () => {
  const rows = new Map();
  const client = { async query(sql, params) {
    const [bound, operationId] = params;
    const key = bound + '/' + operationId;
    let row = rows.get(key);
    if (sql.startsWith('INSERT') && !row) {
      row = { operation_id: operationId, event_id: params[2], revision: params[3],
        request_digest: params[4], kind: params[5], recorded_at: new Date() };
      rows.set(key, row);
    }
    if (sql.startsWith('SELECT') && params[2] && !params[2].includes(row?.kind)) row = null;
    return row ? { rows: [row], rowCount: 1 } : { rows: [], rowCount: 0 };
  } };
  await proveConnector(createRecordEvidenceStore({ ...settings, client }), { ...report().record, note: 'completed-purchase' });
});

test('disposable PostgreSQL arbitrates revisions, recovers an uncertain append, and isolates store grants', async t => {
  const local = await startLocalPg({
    ATLAS_PERIOD_HISTORY_LOCAL_PG_BIN: process.env.ATLAS_PERIOD_HISTORY_LOCAL_PG_BIN,
    ATLAS_PERIOD_HISTORY_LOCAL_PG_REQUIRED: process.env.ATLAS_PERIOD_HISTORY_LOCAL_PG_REQUIRED,
  }, { tcpAdmin: true });
  if (local.skip) return t.skip(local.skip);
  const clients = [];
  async function connect(user) {
    const client = new local.LocalClient({ host: HOST, port: local.port, database: 'neondb', user,
      password: local.password, ssl: { rejectUnauthorized: true, servername: HOST } });
    await client.connect();
    clients.push(client);
    return client;
  }
  try {
    const archive = await connect('atlas_period_history_writer');
    const schema = fs.readFileSync(path.join(__dirname, '../scripts/record-evidence-schema.sql'), 'utf8');
    const cmd = report();
    const inherited = createRecordEvidenceStore({ ...settings, client: archive });
    await assert.rejects(inherited.append(cmd), failure('record-evidence-read-unavailable'));
    await local.admin(schema);
    await assert.rejects(inherited.append(cmd), failure('record-evidence-read-unavailable'));
    assert.match(local.password, /^[a-f0-9]+$/);
    // A temporary login exercises only the contract's non-login writer role.
    await local.admin("CREATE ROLE fixture_d9 LOGIN PASSWORD '" + local.password + "' IN ROLE atlas_record_evidence_writer");
    const one = await connect('fixture_d9'), two = await connect('fixture_d9');
    const first = createRecordEvidenceStore({ ...settings, client: one });
    assert.equal(await first.readReceipt(cmd.operationId), null);

    const original = await first.append(cmd);
    assert.equal(original.revision, 1);
    assert.equal(original.eventId, cmd.eventId);
    assert.equal(original.operationId, cmd.operationId);
    assert.ok(Number.isFinite(Date.parse(original.recordedAt)));
    assert.deepEqual(await first.append(cmd), original);
    assert.deepEqual(await first.readReceipt(cmd.operationId), original);
    await assert.rejects(first.append({ ...cmd, record: { ...cmd.record, amountCents: 2643 } }),
      failure('record-evidence-operation-conflict'));

    for (const kind of ['bill-payment', 'card-repayment']) {
      const item = report(kind);
      item.record.description = merchant;
      item.record.note = 'part-payment';
      item.record.sourceKind = 'bank-confirmation';
      assert.equal((await first.append(item)).revision, 1);
      const relabeled = { ...cmd, eventId: item.eventId, expectedRevision: 1, operationId: randomUUID() };
      await assert.rejects(first.append(relabeled, ['purchase']), failure('record-evidence-revision-conflict'));
    }
    const otherCaller = createRecordEvidenceStore({ ...settings, client: two, callerRef: randomUUID() });
    assert.equal(await otherCaller.readReceipt(cmd.operationId), null);
    await assert.rejects(otherCaller.append({ ...cmd, operationId: randomUUID(), expectedRevision: 1 }),
      failure('record-evidence-revision-conflict'));
    await assert.rejects(first.append({ ...cmd, operationId: randomUUID(), expectedRevision: 3 }),
      failure('record-evidence-revision-conflict'));

    // Both independent sessions finish their lookups before either can insert.
    async function race(left, right) {
      let arrived = 0, release;
      const start = new Promise(resolve => { release = resolve; });
      const contend = (connection, input) => createRecordEvidenceStore({ ...settings, client: {
        async query(sql, args) {
          if (sql.startsWith('INSERT')) {
            if (++arrived === 2) release();
            await start;
          }
          return connection.query(sql, args);
        },
      } }).append(input);
      return Promise.allSettled([contend(one, left), contend(two, right)]);
    }
    const correct = amountCents => ({ ...cmd, expectedRevision: 1, operationId: randomUUID(),
      record: { ...cmd.record, amountCents } });
    const edits = [correct(2643), correct(2817)];
    const contested = await race(...edits);
    const winner = contested.findIndex(result => result.status === 'fulfilled');
    assert.ok(winner >= 0);
    assert.equal(contested[winner].value.revision, 2);
    assert.equal(contested[1 - winner].reason.code, 'record-evidence-revision-conflict');
    const retry = { ...edits[winner], expectedRevision: 2, operationId: randomUUID() };
    const concurrentRetry = await race(retry, retry);
    assert.deepEqual(concurrentRetry.map(result => result.status), ['fulfilled', 'fulfilled']);
    assert.equal(concurrentRetry[0].value.revision, 3);
    assert.deepEqual(concurrentRetry[0].value, concurrentRetry[1].value);
    const history = await local.admin('SELECT revision, amount_cents FROM atlas_record_evidence.revisions WHERE event_id = $1 ORDER BY revision', [cmd.eventId]);
    assert.deepEqual(history.rows.map(row => [row.revision, Number(row.amount_cents)]),
      [[1, 2471], [2, edits[winner].record.amountCents], [3, edits[winner].record.amountCents]]);
    // An exact old retry remains idempotent even after its target is removed.
    const empty = createRecordEvidenceStore({ ...settings, client: one, targets: { ...targets, purchase: [] } });
    assert.deepEqual(await empty.append(cmd), original);

    const lost = report();
    const interrupted = createRecordEvidenceStore({ ...settings, client: { async query(sql, args) {
      const result = await two.query(sql, args);
      if (sql.startsWith('INSERT')) throw Error('invented lost acknowledgement');
      return result;
    } } });
    await assert.rejects(interrupted.append(lost), failure('record-evidence-commit-uncertain'));
    const recovered = await first.readReceipt(lost.operationId);
    assert.ok(recovered);
    assert.deepEqual(await first.append(lost), recovered);
    const count = await local.admin('SELECT count(*) FROM atlas_record_evidence.revisions WHERE event_id = $1', [lost.eventId]);
    assert.equal(Number(count.rows[0].count), 1);

    await proveConnector(first, { ...report().record, note: 'completed-purchase' });

    for (const sql of [
      'UPDATE atlas_record_evidence.revisions SET note = NULL', 'DELETE FROM atlas_record_evidence.revisions',
      'TRUNCATE atlas_record_evidence.revisions', 'ALTER TABLE atlas_record_evidence.revisions ADD COLUMN extra text',
      'SELECT amount_cents FROM atlas_record_evidence.revisions',
      'SELECT record FROM atlas_period_history.revisions', 'SELECT record FROM atlas_retained_picture.picture',
    ]) await assert.rejects(one.query(sql), error => error.code === '42501');
    await assert.rejects(archive.query('SELECT revision FROM atlas_record_evidence.revisions'), error => error.code === '42501');
  } finally {
    try { await Promise.all(clients.map(client => client.end())); } finally { local.stop(); }
  }
});
