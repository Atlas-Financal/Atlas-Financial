'use strict';

const { createHash } = require('node:crypto');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const KINDS = ['purchase', 'bill-payment', 'card-repayment'];
const SOURCES = ['owner-word', 'bank-confirmation', 'invoice', 'e-transfer'];
const CONFIDENCE = ['high', 'medium', 'low'];
const NOTES = ['completed-purchase', 'paid-in-full', 'part-payment'];
const RECEIPT = 'event_id, operation_id, revision, recorded_at, request_digest';
const TABLE = 'atlas_record_evidence.revisions';
const LOOKUP = `SELECT ${RECEIPT} FROM ${TABLE} WHERE caller_ref = $1 AND operation_id = $2`;

// Each statement runs in autocommit. The revision and operation unique keys
// arbitrate across sessions. The predecessor must belong to this caller.
const INSERT = `INSERT INTO ${TABLE}
  (caller_ref, operation_id, event_id, revision, request_digest, kind, target_ref,
   amount_cents, currency, event_date, description, source_kind, confidence, note)
  SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14
  WHERE $4::integer = 1 OR EXISTS (
    SELECT 1 FROM ${TABLE} WHERE caller_ref = $1 AND event_id = $3 AND revision = $4::integer - 1
      AND kind = ANY($15::text[])
  )
  ON CONFLICT DO NOTHING RETURNING ${RECEIPT}`;

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function opaque(value) {
  return typeof value === 'string' && value.length === 36 && UUID.test(value);
}

function exact(input, required, optional = []) {
  if (input === null || typeof input !== 'object'
      || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) return false;
  const allowed = required.concat(optional);
  return required.every(key => Object.hasOwn(input, key))
    && Reflect.ownKeys(input).every(key => {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      return allowed.includes(key) && descriptor.enumerable && Object.hasOwn(descriptor, 'value');
    });
}

function validDate(value) {
  if (typeof value !== 'string' || value.length !== 10 || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function normalizeCommand(input) {
  const invalid = 'record-evidence-invalid';
  if (!exact(input, ['eventId', 'operationId', 'expectedRevision', 'record'])
      || !opaque(input.eventId) || !opaque(input.operationId)
      || !Number.isInteger(input.expectedRevision) || input.expectedRevision < 0
      || input.expectedRevision >= 2147483647) fail(invalid);
  return { eventId: input.eventId, operationId: input.operationId, expectedRevision: input.expectedRevision,
    record: normalizeRecord(input.record) };
}

function normalizeRecord(r) {
  if (!exact(r, ['kind', 'targetRef', 'amountCents', 'currency', 'date', 'description', 'sourceKind', 'confidence'], ['note'])
      || !KINDS.includes(r.kind) || !opaque(r.targetRef)
      || !Number.isSafeInteger(r.amountCents) || r.amountCents <= 0 || r.currency !== 'CAD'
      || !validDate(r.date) || !(r.description === r.kind || opaque(r.description))
      || !SOURCES.includes(r.sourceKind) || !CONFIDENCE.includes(r.confidence)
      || (Object.hasOwn(r, 'note') && (!NOTES.includes(r.note)
        || (r.kind === 'purchase') !== (r.note === 'completed-purchase')))) fail('record-evidence-invalid');
  return { kind: r.kind, targetRef: r.targetRef, amountCents: r.amountCents, currency: r.currency,
    date: r.date, description: r.description, sourceKind: r.sourceKind, confidence: r.confidence,
    ...(r.note === undefined ? {} : { note: r.note }) };
}

// Constructed only over an injected, already-scoped query client. No
// connection discovery, environment reads, schema installation or production
// caller. The trusted catalog is keyed by event kind, never supplied in append.
function createRecordEvidenceStore({ enabled = false, client, callerRef, targets, merchantAliases } = {}) {
  if (enabled !== true) fail('record-evidence-disabled');
  if (!opaque(callerRef) || typeof client?.query !== 'function' || !exact(targets, KINDS)
      || !KINDS.every(kind => Array.isArray(targets[kind]) && targets[kind].every(opaque))
      || !Array.isArray(merchantAliases) || !merchantAliases.every(opaque)) fail('record-evidence-unconfigured');
  const catalog = new Map(KINDS.map(kind => [kind, new Set(targets[kind])]));
  const aliases = new Set(merchantAliases);

  async function queryOne(sql, args, failure) {
    try {
      const result = await client.query(sql, args);
      if (result.rowCount === 0 && result.rows.length === 0) return null;
      if (result.rowCount === 1 && result.rows.length === 1) {
        const row = result.rows[0];
        if (opaque(row.event_id) && opaque(row.operation_id) && Number.isInteger(row.revision) && row.revision > 0
            && row.recorded_at instanceof Date && Number.isFinite(row.recorded_at.getTime())
            && typeof row.request_digest === 'string' && /^[a-f0-9]{64}$/.test(row.request_digest)) return row;
      }
    } catch { /* Driver details may contain private parameters. */ }
    fail(failure);
  }

  function receipt(row) {
    return { eventId: row.event_id, operationId: row.operation_id, revision: row.revision,
      recordedAt: row.recorded_at.toISOString() };
  }

  function lookup(operationId) {
    return queryOne(LOOKUP, [callerRef, operationId], 'record-evidence-read-unavailable');
  }

  async function readReceipt(operationId, kinds = KINDS) {
    if (!opaque(operationId) || !Array.isArray(kinds) || !kinds.every(kind => KINDS.includes(kind))) fail('record-evidence-invalid');
    const row = await queryOne(LOOKUP + ' AND kind = ANY($3::text[])', [callerRef, operationId, kinds],
      'record-evidence-read-unavailable');
    return row && receipt(row);
  }

  function validateTarget(record) {
    if (!catalog.get(record.kind).has(record.targetRef)
        || (record.description !== record.kind && !aliases.has(record.description))) fail('record-evidence-invalid');
  }

  function prepare(input) {
    const command = normalizeCommand(input);
    validateTarget(command.record);
    return command;
  }

  async function append(input, allowedKinds = KINDS) {
    const { eventId, operationId, expectedRevision, record } = normalizeCommand(input);
    if (!Array.isArray(allowedKinds) || !allowedKinds.includes(record.kind)
        || !allowedKinds.every(kind => KINDS.includes(kind))) fail('record-evidence-invalid');
    const kinds = [...allowedKinds];
    const revision = expectedRevision + 1;
    const facts = [record.kind, record.targetRef, record.amountCents, record.currency, record.date,
      record.description, record.sourceKind, record.confidence, record.note ?? null];
    const digest = createHash('sha256').update(JSON.stringify([callerRef, eventId, operationId, revision, facts])).digest('hex');
    // A committed retry still returns its original receipt after the catalog
    // changes or a later correction supersedes this revision.
    let row = await lookup(operationId);
    if (!row) {
      validateTarget(record);
      row = await queryOne(INSERT, [callerRef, operationId, eventId, revision, digest, ...facts, kinds],
        'record-evidence-commit-uncertain');
      // A competing INSERT may commit while ours waits. A fresh statement
      // sees its receipt. A different operation winning this revision has none.
      if (!row) row = await lookup(operationId);
      if (!row) fail('record-evidence-revision-conflict');
    }
    if (row.request_digest !== digest) fail('record-evidence-operation-conflict');
    return receipt(row);
  }

  return Object.freeze({ callerRef, prepare, append, readReceipt });
}

module.exports = { createRecordEvidenceStore, exact, opaque, normalizeRecord, KINDS: Object.freeze(KINDS) };
