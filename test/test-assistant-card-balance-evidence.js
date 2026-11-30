'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildPacket } = require('../scripts/assistant-packet');
const { AS_OF, served } = require('./fixtures/budget-surface-data');

// The invented card has 2,000 posted, no pending charges and a 5,000 limit.
function facility({ date = AS_OF, retained = false, pendingUnknown = false, balance = 2000, noCurrentView = false } = {}) {
  const data = served();
  if (noCurrentView) data.plan.income = [];
  const card = data.debts[0];
  Object.assign(card, { balance, pendingUnknown });
  if (date) card.evidenceDate = date;
  else delete card.evidenceDate;
  if (retained) {
    data.liveOverlay.retainedRefresh = { asOf: AS_OF, observedAt: AS_OF + 'T17:45:00Z', figureTrust: 'estimated' };
  }
  const packet = buildPacket({ data, periods: { monthly: [] }, questionsMarkdown: '', env: {}, now: AS_OF + 'T18:00:00Z' });
  return packet.current.debts.facilities.find(row => row.id === card.id);
}

for (const [scenario, input, trust, date] of [
  ['current dated reading', {}, 'calculated', AS_OF],
  ['retained dated reading', { retained: true }, 'estimated', AS_OF],
  ['undated reading', { date: null }, 'estimated', null],
  ['earlier reading without a statement cycle', { date: '2026-08-17' }, 'estimated', '2026-08-17'],
]) {
  test(scenario, () => {
    const row = facility(input);
    assert.equal(row.posted, 2000);
    assert.equal(row.available, 3000);
    assert.equal(row.trust, trust);
    assert.equal(row.balanceAsOf ?? null, date);
  });
}

test('unknown pending keeps the facility unknown even with a retained balance', () => {
  const row = facility({ retained: true, pendingUnknown: true });
  assert.equal(row.trust, 'unknown');
  assert.equal(row.posted, 2000);
  assert.equal(row.pending, null);
  assert.equal(row.available, null);
});

test('a missing posted amount cannot be given a calculated trust or a reading date', () => {
  const row = facility({ balance: null });
  assert.equal(row.posted, null);
  assert.ok(['unknown', 'unavailable'].includes(row.trust));
  assert.equal(row.balanceAsOf ?? null, null);
});

test('a missing current Credit view cannot certify a dated card balance', () => {
  const row = facility({ noCurrentView: true });
  assert.equal(row.trust, 'unknown');
  assert.equal(row.posted, null);
  assert.equal(row.balanceAsOf, null);
  assert.equal(row.available, null);
  assert.equal(row.overLimit, null);
});
