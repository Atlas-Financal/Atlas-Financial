'use strict';

const assert = require('node:assert/strict');
const { world } = require('./ledger-simulator/household');
const Observer = require('../scripts/provider-observe');

const day = 4;
function purchase(extra) {
  const row = { id: 555001, key: 'card', label: 'Groceries', cents: 4187, when: day,
    sync: day, pending: true, payee: 'Invented bakery', ...extra };
  const input = world(73, day, [{ start: day, entries: [], rows: [row] }]);
  const { acquisition, report } = Observer.observeWithSettlementCrosswalk({ ...input, provider: 'lunchmoney' });
  assert.ok(acquisition);
  const id = acquisition.join.find(join => join.transactionId === String(row.id)).localId;
  const card = report.observations.find(obs => obs.fact === 'pending' && obs.components?.some(
    component => component.providerTransactionId === String(row.id)));
  return { row: acquisition.packet.transactions.find(tx => tx.id === id), card };
}

const counted = purchase();
assert.equal(counted.row.pendingTreatment, 'counted-for-current-forecast');
assert.equal(counted.row.pending, true);
assert.equal(counted.row.savingsPostingEvidence, 'pending');
const component = counted.card.components.find(tx => tx.providerTransactionId === '555001');
assert.equal(component.amount, 41.87);
assert.equal(component.contributesToCurrentPending, true, 'the issuer exposure still includes the authorization');

for (const control of [
  { label: 'Uncategorised' },
  { label: null, raw: { category_id: null } },
  { cents: -4187 },
  { key: 'weekly' },
  { raw: { kind: 'card-payment' } },
  { raw: { contradictoryEvidence: true } },
]) {
  assert.equal(purchase(control).row.pendingTreatment, 'unresolved');
}
console.log('PASS sorted pending purchase in the observer');
