'use strict';

// Upstream audit finding 5: a conflicting pending row (`contradictoryEvidence: true`)
// on a credit card must keep that card's pending exposure unknown even when an
// ordinary pending charge or an aged settled pending row is also present on the
// same card. Previously `pendingObservationsFromTransactions` checked
// `components.every(c => c.conflict)`, so adding one ordinary pending charge of 40
// flipped `unknown` to false and published 40 instead of failing closed.
//
// Invented Ledger simulator household only. Does not add any automatic writer
// for `contradictoryEvidence` (see `test/test-contradictory-evidence-no-writer.js`).
//
//   node test/ledger-simulator/pending-conflict-with-normal-stays-unknown.js

const assert = require('node:assert/strict');
const Observe = require('../../scripts/provider-observe');
const Live = require('../../scripts/live-plan');
const { world } = require('./household');
const { fetchPayload } = require('./transport');

const CONFLICT_AMOUNT = 120;
const ORDINARY_AMOUNT = 40;
const AGED_BILL_AMOUNT = 35;

async function observeCardPending(extraRows, extraBillPayees = []) {
  const input = world(73, 5, []);
  input.payload = await fetchPayload(input.payload, 5, null, input.previousWeekly, input.historyDays);
  if (extraBillPayees.length) {
    input.billPaymentPayees = [...(input.billPaymentPayees || []), ...extraBillPayees];
  }
  const cards = input.accountMap.mappings.filter((m) => m.atlasRole === 'revolving-credit');
  const card = cards[0];
  const otherCard = cards[1];
  assert.ok(card && otherCard, 'invented simulator world has at least two revolving credit cards');

  const cardAcct = Number(card.providerAccountId);
  const asOf = input.payload.fetchedAt.slice(0, 10);

  input.payload.transactions = (input.payload.transactions || []).filter(
    (t) => String(t.account_id ?? t.plaid_account_id) !== String(cardAcct) || t.is_pending !== true
  );
  for (const row of extraRows) {
    input.payload.transactions.push({
      account_id: cardAcct,
      currency: 'cad',
      is_pending: true,
      status: 'pending',
      date: asOf,
      ...row,
    });
  }

  const report = Observe.observe({ ...input, provider: 'lunchmoney' });
  const obs = report.observations.find((o) => o.fact === 'pending' && o.cardId === card.canonical.id);
  const inf = (report.cardInferences || []).find((i) => i.cardId === card.canonical.id);
  const otherObs = report.observations.find((o) => o.fact === 'pending' && o.cardId === otherCard.canonical.id);

  let live = null;
  let liveError = null;
  try {
    live = Live.fromObservation(input);
  } catch (err) {
    liveError = err;
  }

  return { cardId: card.canonical.id, otherCardId: otherCard.canonical.id, asOf, obs, inf, otherObs, live, liveError };
}

function daysBefore(isoDate, days) {
  const ms = Date.parse(isoDate + 'T00:00:00.000Z') - days * 24 * 60 * 60 * 1000;
  return new Date(ms).toISOString().slice(0, 10);
}

async function provePendingConflictWithNormalStaysUnknown() {
  const conflictRow = {
    id: 995001,
    amount: CONFLICT_AMOUNT.toFixed(2),
    payee: 'Invented Conflict Merchant',
    contradictoryEvidence: true,
  };
  const ordinaryRow = {
    id: 995002,
    amount: ORDINARY_AMOUNT.toFixed(2),
    payee: 'Invented Ordinary Merchant',
  };

  // 1. Conflicting pending row alone stays unknown and fails closed.
  const alone = await observeCardPending([conflictRow]);
  assert.equal(alone.obs.unknown, true, 'conflict alone: pending observation is unknown');
  assert.equal(alone.obs.evidenceValue, null, 'conflict alone: pending evidenceValue is null');
  assert.equal(alone.inf.unknown, true, 'conflict alone: card inference is unknown');
  assert.equal(alone.inf.pending, null, 'conflict alone: card inference pending is null');
  assert.equal(alone.inf.exposure, null, 'conflict alone: card inference exposure is null');
  assert.ok(alone.liveError, 'conflict alone: Live.fromObservation fails closed');
  assert.match(alone.liveError.message, new RegExp(`pending-freshness-unproven: debts:${alone.cardId}#pending`));
  assert.equal(alone.otherObs.unknown, false, 'conflict alone: unrelated card stays known');

  // 2. Same conflicting pending row beside an ordinary pending charge of 40 must still fail closed.
  const mixed = await observeCardPending([conflictRow, ordinaryRow]);
  assert.equal(mixed.obs.unknown, true, 'conflict + ordinary 40: pending observation stays unknown');
  assert.equal(mixed.obs.evidenceValue, null, 'conflict + ordinary 40: does not publish partial sum 40');
  assert.equal(alone.obs.pendingProof, null, 'conflict alone: pendingProof is null when unknown');
  assert.equal(mixed.obs.pendingProof, null, 'conflict + ordinary 40: pendingProof is null when unknown');
  assert.equal(mixed.obs.components.length, 2, 'conflict + ordinary 40: both pending components are retained');
  assert.equal(
    mixed.obs.components.find((c) => c.providerTransactionId === '995001')?.conflict,
    true,
    'conflict + ordinary 40: conflicted component keeps conflict: true'
  );
  assert.equal(
    mixed.obs.components.find((c) => c.providerTransactionId === '995002')?.conflict,
    false,
    'conflict + ordinary 40: ordinary component keeps conflict: false'
  );
  assert.equal(mixed.inf.unknown, true, 'conflict + ordinary 40: card inference stays unknown');
  assert.equal(mixed.inf.pending, null, 'conflict + ordinary 40: card inference pending is null');
  assert.equal(mixed.inf.exposure, null, 'conflict + ordinary 40: card inference exposure is null');
  assert.ok(mixed.liveError, 'conflict + ordinary 40: Live.fromObservation fails closed instead of applying 40');
  assert.match(mixed.liveError.message, new RegExp(`pending-freshness-unproven: debts:${mixed.cardId}#pending`));
  assert.equal(mixed.otherObs.unknown, false, 'conflict + ordinary 40: unrelated card stays known');

  // 3. Same conflicting pending row beside an aged presumed-settled pending bill (>90 days) must still fail closed (not 0).
  const agedDate = daysBefore(alone.asOf, 105);
  const agedBillRow = {
    id: 995003,
    date: agedDate,
    amount: AGED_BILL_AMOUNT.toFixed(2),
    payee: 'Invented Aged Utility',
  };
  const mixedAged = await observeCardPending([conflictRow, agedBillRow], ['Invented Aged Utility']);
  assert.equal(
    mixedAged.obs.components.find((c) => c.providerTransactionId === '995003')?.settlementTreatment,
    'presumed-settled-for-current-forecast',
    'conflict + aged settled bill: aged bill component is presumed settled'
  );
  assert.equal(mixedAged.obs.unknown, true, 'conflict + aged settled bill: pending observation stays unknown');
  assert.equal(mixedAged.obs.evidenceValue, null, 'conflict + aged settled bill: does not publish 0');
  assert.equal(mixedAged.obs.pendingProof, null, 'conflict + aged settled bill: pendingProof is null when unknown');

  // 4. Control: ordinary pending charge of 40 alone still publishes 40 normally.
  const control = await observeCardPending([ordinaryRow]);
  assert.equal(control.obs.unknown, false, 'control ordinary 40: pending observation is known');
  assert.equal(control.obs.evidenceValue, ORDINARY_AMOUNT, 'control ordinary 40: publishes 40');
  assert.equal(control.obs.pendingProof, 'is_pending-unbounded', 'control ordinary 40: keeps pendingProof');
  assert.equal(control.inf.unknown, false, 'control ordinary 40: card inference is known');
  assert.equal(control.inf.pending, ORDINARY_AMOUNT, 'control ordinary 40: card inference pending is 40');
  assert.equal(control.liveError, null, 'control ordinary 40: Live.fromObservation succeeds');
  const debt = control.live.data.debts.find((d) => d.id === control.cardId);
  assert.equal(debt.pending, ORDINARY_AMOUNT, 'control ordinary 40: live debt pending is 40');
  assert.equal(debt.pendingUnknown, false, 'control ordinary 40: live debt pendingUnknown is false');
}

if (require.main === module) {
  provePendingConflictWithNormalStaysUnknown()
    .then(() => {
      console.log('PASS pending-conflict-with-normal-stays-unknown');
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}

module.exports = { provePendingConflictWithNormalStaysUnknown };
