'use strict';

const assert = require('node:assert/strict');
const { world, date } = require('./household');
const { build } = require('./habits');
const { observation, publish, remember, digest } = require('./replay');
const { faults, targetFor } = require('./transport');
const { inspect } = require('./oracle');
const { transferEventsForAdvice } = require('./payment-evidence');
const { unprovedTopupControl } = require('./unproved-topup');

// Cache only the immutable observation, never a display built against a prior
// household. Complete input identity includes opening stock, plan, accounts,
// identities and the bank rows visible on that date.
function observationReader(limit = 256) {
  const cache = new Map();
  return async (seed, day, events, fault) => {
    const input = world(seed, day, events),
      key = digest([fault || null, input]);
    if (!cache.has(key)) {
      if (cache.size >= limit) cache.delete(cache.keys().next().value);
      cache.set(key, await observation(seed, day, events, fault, input));
    }
    return cache.get(key);
  };
}

async function evaluate(c, events, read = observation, record = false, compareAdvice = true) {
  const rows = [],
    rowIndex = new Map(),
    observations = [];
  const selected = new Set(events.flatMap((e) => e.rows.map((r) => r.id)));
  function capture(raw, role, fault) {
    if (!record) return;
    const source = raw.history.at(-1)?.day ?? raw.day;
    const target = targetFor(raw.payload, raw.day, fault);
    const refs = [];
    for (const tx of raw.payload.transactions) {
      if (!selected.has(tx.id) && !(tx.id === target && (faults[fault]?.row || faults[fault]?.between)))
        continue;
      const key = JSON.stringify(tx);
      if (!rowIndex.has(key)) {
        rowIndex.set(key, rows.length);
        rows.push(tx);
      }
      refs.push(rowIndex.get(key));
    }
    observations.push({
      day: date(raw.day),
      role,
      fault: fault || null,
      qualified: raw.qualified,
      sourceDay: date(source),
      inputDigest: raw.inputDigest,
      rows: refs,
    });
  }
  let previous, prior;
  for (let d = c.firstDay; d < c.day; d++) {
    const fault = c.priorFaults?.[d];
    const observed = await read(c.seed, d, events, fault);
    if (d === c.day - 1) {
      prior = publish(observed, previous);
      previous = prior.raw;
    } else previous = remember(observed, previous);
    capture(previous, 'history', fault);
  }
  let clean;
  if (c.fault) {
    clean = publish(await read(c.seed, c.day, events), previous);
    capture(clean.raw, 'clean');
  }
  const current = publish(await read(c.seed, c.day, events, c.fault), previous);
  capture(current.raw, 'reading', c.fault);
  let baseline;
  if (c.baselineDay != null) {
    baseline = publish(await read(c.seed, c.baselineDay, []));
    capture(baseline.raw, 'baseline');
  }
  const input = {
    ...c,
    events,
    view: current.view,
    prior: prior?.view,
    clean: clean?.view,
    baseline: baseline?.view,
  };
  const result = compareAdvice ? await inspectReading(input, read) : inspect(input);
  return { ...result, rows, observations, current, prior, clean, baseline };
}

async function retainedTopupControl(seed) {
  const panel = 'retained-pending-topup';
  const day = 5, priorDay = day - 1;
  const event = build(seed, 'topup-pending', 3);
  const events = [event];
  const { current, prior, clean, baseline, rows, observations } = await evaluate(
    { seed, day, firstDay: event.start, baselineDay: priorDay, fault: 'missing-balance', panel, knownOnly: true },
    events, observation, true
  );
  // Each pending receipt was visible yesterday and has since been replaced
  // by its posting. Only the qualified read on the new day can use that posting.
  const pendingIds = event.rows.filter((r) => r.pending).map((r) => r.id);
  const readIds = (r, pending) => r.rows.map((index) => rows[index])
    .filter((tx) => Boolean(tx.is_pending) === pending).map((tx) => tx.id);
  const yesterday = observations.find((r) => r.role === 'history' && r.day === date(priorDay));
  const today = observations.find((r) => r.role === 'reading');
  assert.equal(pendingIds.length, event.transfers.length);
  assert.deepEqual(readIds(yesterday, true).sort((a, b) => a - b), pendingIds.sort((a, b) => a - b));
  assert.deepEqual(readIds(today, true), []);
  const posted = new Set(readIds(today, false));
  assert.ok(event.transfers.every((move) => posted.has(move.receipt)));

  unprovedTopupControl({ seed, day: priorDay, events, baseline: baseline.view }, prior.view);
  const v = current.view;
  assert.ok(!v.qualified && v.retained && v.sourceDay === priorDay);
  assert.equal(v.publishedAsOf, date(priorDay));
  assert.equal(v.retainedReceipt?.asOf, date(priorDay));
  assert.equal(v.retainedReceipt?.observedAt, prior.raw.payload.fetchedAt);
  assert.equal(v.retainedReceipt?.attempt?.attemptedAt, current.raw.payload.fetchedAt);
  assert.equal(v.retainedReceipt?.attempt?.reason, 'missing-live-cash-evidence');
  assert.deepEqual(v.heldRows, prior.view.heldRows, 'retain the same debits and amounts');
  assert.equal(v.held, prior.view.held);
  assert.deepEqual(v.unassignedCashRows, prior.view.unassignedCashRows, 'retain the same Other debit evidence');
  assert.deepEqual(v.amounts, prior.view.amounts, 'retain the qualified figures and withheld Bills close');
  assert.ok(v.tileIssues.includes('unpaired-bills-transfer'));
  assert.ok(clean.view.qualified && Number.isSafeInteger(clean.view.amounts.billsEnd));
  const debitIds = new Set(event.transfers.map((move) => move.debit));
  assert.ok(!clean.view.heldRows.some((row) => debitIds.has(row.id)),
    'the qualified read with posted receipts clears these holds');
  return { seed, panel, reads: observations, rows };
}

// Preserve the broad observation on every read. Only the same scheduled
// instruction on a qualified, otherwise identical timeline clears the finding.
async function inspectReading(input, read) {
  const result = inspect(input);
  const finding = result.failures.find((item) => item.cause === 'advice/unresolved');
  if (!finding) return result;
  const diagnostic = { moves: input.view.moves, status: 'dependency-unresolved' };
  result.adviceDiagnostic = diagnostic;
  const transfers = transferEventsForAdvice(input);
  if (!transfers.length) return result;
  const remaining = input.events.filter((event) => !transfers.includes(event));
  const paired = await evaluate(input, remaining, read, false, false);
  const after = paired.current.view;
  if (!after.qualified || after.retained || after.unresolved || after.sourceDay !== input.day ||
    after.actionMode !== 'between-paydays' || paired.failures.some((item) => item.cause === 'advice/unresolved') ||
    JSON.stringify(after.moves) !== JSON.stringify(input.view.moves)) return result;
  diagnostic.status = 'independent-scheduled-payment';
  diagnostic.heldIds = [...input.view.heldRows, ...(input.view.unassignedCashRows || [])].map((row) => row.id);
  result.failures = result.failures.filter((item) => item !== finding);
  return result;
}

module.exports = { evaluate, observationReader, retainedTopupControl, inspectReading };
