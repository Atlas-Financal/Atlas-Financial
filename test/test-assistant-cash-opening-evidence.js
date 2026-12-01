'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const Fixture = require('./fixtures/budget-surface-data');
const { providerPayload } = require('./ledger-simulator/early-employer-picture');
const Live = require('../scripts/live-plan');
const { buildPacket } = require('../scripts/assistant-packet');

function readCash(data) {
  return buildPacket({ data, periods: { monthly: [] }, questionsMarkdown: '', env: {},
    now: Fixture.AS_OF + 'T18:00:00Z' }).current.spendableHouseholdCash;
}

function originalOpening() {
  const data = Fixture.canonical();
  data.liveOverlay = { applied: false, operatingPlan: 'unavailable', historicalOpeningAsOf: Fixture.OPENING,
    observedAsOf: Fixture.AS_OF };
  return data;
}

function unavailable(cash) {
  assert.equal(cash.status, 'unavailable');
  assert.equal(cash.value ?? null, null);
}

for (const openingDay of [Fixture.OPENING, Fixture.AS_OF]) {
  test('a held deposit cannot replace the original cash dated ' + openingDay, () => {
    const original = Fixture.canonical();
    original.plan.opening.asOf = original.meta.asOf = openingDay;
    const { data } = Live.fromObservation({ data: original, payload: providerPayload(true),
      accountMap: Fixture.map, identity: Fixture.identity });
    assert.equal(data.liveOverlay.applied, true);
    assert.equal(data.liveOverlay.operatingPlan, 'unavailable');
    assert.equal(data.liveOverlay.historicalOpeningAsOf, openingDay);
    assert.equal(data.plan.opening.asOf, Fixture.AS_OF);
    unavailable(readCash(data));
  });
}

test('a declined refresh preserves the intact opening and its own date', () => {
  const cash = readCash(originalOpening());
  assert.deepEqual([cash.status, cash.current, cash.asOf, cash.value],
    ['dated-opening', false, Fixture.OPENING, (1500 + 60449) / 100]);
});

test('an opening label cannot supply a date for undated cash beneath a later report', () => {
  const data = originalOpening();
  delete data.plan.opening.asOf;
  data.meta.asOf = Fixture.AS_OF;
  unavailable(readCash(data));
});

test('a different historical date cannot borrow the opening amount', () => {
  const data = originalOpening();
  data.liveOverlay.historicalOpeningAsOf = '2026-08-11';
  unavailable(readCash(data));
});

test('one missing account makes the opening total unavailable', () => {
  const data = originalOpening();
  delete data.plan.startingCash.breakdown.find(row => row.id === 'chequing-a').value;
  unavailable(readCash(data));
});

test('a live plan uses the two posted household balances', () => {
  const cash = readCash(Fixture.served());
  assert.equal(cash.status, 'ok');
  assert.equal(cash.value, 1215 + 160);
});
