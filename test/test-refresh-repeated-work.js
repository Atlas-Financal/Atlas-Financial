'use strict';
// Count full history identifications and bank-description reads in the actual
// observer. No wall-clock cutoff, provider, database or household files.
const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const fs = require('node:fs');
const Module = require('node:module');
const Fixture = require('./fixtures/budget-surface-data');

function measuredObserver() {
  const counts = { history: 0, descriptions: 0 };
  function load(name) {
    const file = require.resolve('../scripts/' + name);
    const mod = new Module(file, module);
    mod.filename = file;
    mod.paths = Module._nodeModulePaths(path.dirname(file));
    const original = mod.require.bind(mod);
    mod.require = id => id === './provider-observe-bills.js' ? load('provider-observe-bills') : original(id);
    const source = fs.readFileSync(file, 'utf8');
    const [signature, key] = name === 'provider-observe'
      ? ['function offDueBankDescription(tx) {', 'descriptions']
      : ['function identifiedHistoryPayments(history, opts) {', 'history'];
    assert.equal(source.split(signature).length, 2);
    mod.counts = counts;
    mod._compile(source.replace(signature, signature + ' module.counts.' + key + '++;'), file);
    return mod.exports;
  }
  return { observer: load('provider-observe'), counts };
}

function invented() {
  const data = Fixture.canonical(), payload = Fixture.payload();
  const identity = structuredClone(Fixture.identity);
  for (const [i, bill] of data.plan.bills.entries()) {
    if (bill.id === 'mortgage') continue;
    identity.rules.push({ eventId: bill.id, atlasAccountId: 'chequing-a', direction: 'debit',
      lunchMoneyRecurringIds: [String(8000 + i)], payeePattern: 'Synthetic service ' + i });
  }
  for (let i = 0; i < 32; i++) {
    payload.transactions.push({ ...payload.transactions[2], id: 300000 + i, notes: 'Ordinary note',
      original_name: 'Synthetic ordinary store' });
  }
  payload.amountHistory = {
    transactionWindow: { ...payload.transactionWindow, startDate: '2026-02-02' },
    transactions: [{ ...payload.transactions[1], id: 701, date: '2026-05-15', amount: 345.67 }],
  };
  return { data, payload, identity, accountMap: Fixture.map, provider: 'lunchmoney', fetchedAt: payload.fetchedAt };
}

test('one identification serves both history outputs and the next observation sees edits', () => {
  const { observer, counts } = measuredObserver();
  const input = invented();
  const first = observer.observe(input);
  assert.equal(first.derivedAmountFixed.status, 'complete');
  assert.deepEqual(first.derivedAmountFixed.billIds, []);
  const paid = reading => reading.billPaymentHistory.bills.find(b => b.billId === 'mortgage').payments;
  assert.deepEqual(paid(first), [{ date: '2026-05-15', amount: 345.67 }]);
  assert.equal(counts.history, 1);
  input.payload.amountHistory.transactions[0].amount = 123.45;
  assert.deepEqual(paid(observer.observe(input)), [{ date: '2026-05-15', amount: 123.45 }]);
  assert.equal(counts.history, 2);
  input.payload.amountHistory.transactionWindow.complete = false;
  const held = observer.observe(input);
  assert.equal(held.derivedAmountFixed.status, 'unavailable');
  assert.equal(held.billPaymentHistory.status, 'unavailable');
});

test('ordinary purchases without a link or prior payment never need an off-date descriptor search', () => {
  const { observer, counts } = measuredObserver();
  const report = observer.observe(invented());
  assert.ok(report.observationReceipt.readyForReconciliation);
  assert.equal(counts.descriptions, 0);
});

test('a skipped pending row with an unreadable merchant does not become a new match or exception', () => {
  const { observer } = measuredObserver();
  const groups = observer.representedEventHitGroups({
    plan: { bills: [], obligations: [], income: [] }, accountMap: { mappings: [] },
    transactions: [{ pending: true, payee: { toString: null } }],
    identityRules: [{ eventId: 'invented', direction: 'credit', payeePattern: 'abc' }],
  });
  assert.deepEqual(groups.unique, []);
});

test('publication reuses only the exact display calculation the worker already made', t => {
  const Memory = require('../scripts/server-observation-memory');
  const Forecast = require('../public/forecast');
  const read = fs.readFileSync;
  const periods = path.resolve(__dirname, '../public/periods.json');
  t.mock.method(fs, 'readFileSync', (file, ...args) => file === periods
    ? '{"monthly":[]}' : read(file, ...args));
  const payload = { ...Fixture.payload(), tags: [] };
  const data = Fixture.served();
  const prepared = Memory.recommendForDisplay?.(data).reading;
  const original = Forecast.recommend;
  let count = 0;
  t.mock.method(Forecast, 'recommend', (...args) => { count++; return original(...args); });
  // The figures are worked out when a lost purchase asks for them (last-known-figures.js), so this test asks.
  const Known = require('../scripts/last-known-figures'), create = Known.create;
  let known = null, asked = 0;
  t.mock.method(Known, 'create', (...args) => (known = create(...args)));
  function publish(input, answer) {
    const memory = Memory.create(), before = count;
    memory.publish('invented', { schema: Memory.SCHEMA, payload },
      { data: input, context: {}, credentialSource: 'env', checkedAt: payload.fetchedAt,
        householdAccountId: '7', lastBudgetAccountId: '7' }, null, null, null, answer);
    assert.equal(count, before, 'publishing itself makes no recommendation');
    if (Number.isFinite(known.read()?.surplus)) asked++;
    return memory.exportClear();
  }
  const saved = publish(data, structuredClone(prepared));
  assert.ok(saved);
  assert.equal(count, 0, 'no second full projection to publish an unchanged input');
  assert.deepEqual(publish(data, undefined), saved);
  assert.equal(count, 1);
  for (const mutate of [
    d => { d.plan.defaults.targetBuffer++; },
    d => { d.liveOverlay.currentPeriodActuals.transactions[1].amount += 0.01; },
    d => { d.liveOverlay.scopedCardRefresh = true; },
    d => { d.liveOverlay.fetchedAt = '2026-08-20T19:00:00.000Z'; },
  ]) {
    const copy = structuredClone(data);
    mutate(copy);
    const before = count;
    publish(copy, structuredClone(prepared));
    assert.equal(count, before + 1, 'any changed question is recalculated');
  }
  assert.ok(asked >= 2, 'the figures that were asked for are there: ' + asked);
});
