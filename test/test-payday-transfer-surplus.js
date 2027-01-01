'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Capture = require('../scripts/period-history-refresh-capture');
const { create: createGate } = require('../scripts/period-history-session-gate');
const { test } = require('node:test');
const { provePaydayTransferSurplus } = require('./ledger-simulator/payday-transfer-surplus');

test('A posted payday transfer closes the preceding period and survives an archive reload', provePaydayTransferSurplus);

test('A later qualified transfer gets a worker after the first close has the archive session', async () => {
  const workers = [];
  const answer = worker => { worker.emit('message', done); worker.emit('exit', 0); }; // as the real worker ends
  const turn = () => new Promise(resolve => setImmediate(resolve));
  const owner = Capture.create({ gate: createGate(), log() {}, spawn(request) {
    const worker = new EventEmitter();
    workers.push({ worker, request });
    return worker;
  } });
  const input = { env: { [Capture.FLAG]: 'on' }, day: '2026-10-23', evidence: { payload: {} }, canonical: {} };
  const offer = amount => owner.offer({ ...input, transferPeriods: [{ start: '2026-10-09', amount }] });
  assert.equal(owner.offer(input), 'started');
  await turn();
  assert.equal(offer(12.34), 'busy');
  assert.equal(offer(35.79), 'busy');
  const done = { closing: 'appended', opening: 'already-captured' };
  answer(workers[0].worker);
  await turn();
  await turn();
  assert.deepEqual(workers[1].request.transferPeriods, [{ start: '2026-10-09', amount: 35.79 }]);
  answer(workers[1].worker);
  assert.equal(offer(35.79), 'done');
  assert.equal(offer(38.21), 'started');
  await turn();
  answer(workers[2].worker);
  assert.equal(workers.length, 3);
});
