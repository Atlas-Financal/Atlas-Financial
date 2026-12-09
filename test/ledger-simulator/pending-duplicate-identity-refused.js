'use strict';

// Upstream audit finding 3: repeated pending copies sharing one provider
// transaction ID (with no posted replacement) must fail closed rather than
// summing both copies, marking transaction coverage complete, and emitting
// duplicate local row IDs.
//
// Invented Ledger simulator household (seed 73, day 5) with synthetic pending
// rows on the invented primary card (`travelvisa`) and an unrelated second card
// (`cashback`):
// 1. Two identical 75.00 pending copies sharing one provider ID -> refused as
//    `pending-duplicate`, coverage incomplete, no duplicate local IDs, primary
//    card pending unknown (never 150), second card pending unaffected.
// 2. Two conflicting pending copies (75.00 and 95.00) sharing one provider ID
//    -> refused as `pending-duplicate-conflict` (`disagreeingFields: ['amount']`),
//    coverage incomplete, no duplicate local IDs, primary card pending unknown
//    (never 170), second card pending unaffected.
// 3. Two conflicting pending copies disagreeing on account (primary card vs
//    second card) -> both cards' pending exposure unknown, coverage incomplete,
//    no duplicate local IDs.
// 4. Controls: a single pending copy counts normally (75.00), and one posted
//    replacement beside one or two pending copies with the same provider ID
//    still takes the existing `pending-to-posted` branch with complete coverage.
const assert = require('node:assert/strict');
const { world, providerId, date } = require('./household');
const { fetchPayload } = require('./transport');
const Live = require('../../scripts/live-plan');
const O = require('../../scripts/provider-observe');
const F = require('../../public/forecast');

const SEED = 73;
const DAY = 5;
const CARD_A = 'travelvisa';
const CARD_B = 'cashback';
const GROCERY_CATEGORY_ID = 601;

function pendingRow(id, accountKey, amount, extra) {
  return Object.assign({
    id,
    date: date(DAY),
    payee: 'SYNTHETIC GROCER',
    original_name: 'SYNTHETIC GROCER',
    amount: String(amount.toFixed(2)),
    currency: 'cad',
    plaid_account_id: providerId(accountKey),
    category_id: GROCERY_CATEGORY_ID,
    is_pending: true,
    status: 'uncleared',
    is_income: false,
    exclude_from_totals: false,
    exclude_from_budget: false,
    is_group: false,
    parent_id: null,
  }, extra || {});
}

async function runScenario(extraRows) {
  const input = world(SEED, DAY, []);
  input.payload = await fetchPayload(input.payload, DAY, null, input.previousWeekly, input.historyDays);
  input.payload.transactions = input.payload.transactions.concat(extraRows);
  const directInput = { ...input, provider: 'lunchmoney' };
  const report = O.observe(directInput);
  let live = null;
  let liveError = null;
  try {
    live = Live.fromObservation(directInput);
  } catch (error) {
    liveError = error;
  }
  const asOf = (live && live.data && live.data.meta && live.data.meta.asOf) || date(DAY);
  const plan = (live && live.data && live.data.plan) || input.data.plan;
  const action = F.currentPeriodAction(
    plan,
    asOf,
    { currentPeriodActuals: report.currentPeriodActuals }
  );
  return { report, live, liveError, action };
}

function assertUniqueLocalIds(report, label) {
  const ids = (report.currentPeriodActuals.transactions || []).map(t => t.id);
  assert.equal(new Set(ids).size, ids.length, label + ': no duplicate local row IDs emitted');
}

function pendingObs(report, cardId) {
  return (report.observations || []).find(o => o.fact === 'pending' && o.cardId === cardId);
}

function cardInference(report, cardId) {
  return (report.cardInferences || []).find(c => c.cardId === cardId);
}

async function provePendingDuplicateIdentityRefused() {
  const base = await runScenario([]);
  assert.equal(base.report.currentPeriodActuals.transactionCoverage, 'complete', 'control: clean baseline coverage is complete');
  assertUniqueLocalIds(base.report, 'control baseline');
  const basePendingA = pendingObs(base.report, CARD_A);
  const basePendingB = pendingObs(base.report, CARD_B);
  assert.equal(basePendingA.unknown, false, 'control: baseline card A pending is known');
  assert.equal(basePendingB.unknown, false, 'control: baseline card B pending is known');
  const baseA = basePendingA.evidenceValue;
  const baseB = basePendingB.evidenceValue;

  // Control: single pending 75.00 row on card A + 20.00 on card B counts normally.
  const single = await runScenario([
    pendingRow(96006, 'card', 75),
    pendingRow(96099, 'second', 20),
  ]);
  assert.equal(single.report.currentPeriodActuals.transactionCoverage, 'complete', 'control: single pending row keeps coverage complete');
  assertUniqueLocalIds(single.report, 'control single pending');
  assert.equal(pendingObs(single.report, CARD_A).unknown, false, 'control: single pending card A is known');
  assert.equal(pendingObs(single.report, CARD_A).evidenceValue, Number((baseA + 75).toFixed(2)),
    'control: single pending card A adds 75 once');
  assert.equal(pendingObs(single.report, CARD_B).evidenceValue, Number((baseB + 20).toFixed(2)),
    'control: single pending card B adds 20 once');

  // Case 1: two identical 75.00 pending copies sharing provider ID 96001 on card A.
  const identical = await runScenario([
    pendingRow(96001, 'card', 75),
    pendingRow(96001, 'card', 75),
    pendingRow(96099, 'second', 20),
  ]);
  assertUniqueLocalIds(identical.report, 'identical pending copies');
  const identEv = identical.report.identityEvidence.filter(e => e.providerTransactionId === '96001');
  assert.equal(identEv.length, 1, 'identical pending copies: one identityEvidence record');
  assert.equal(identEv[0].transition, 'pending-duplicate', 'identical pending copies: transition is pending-duplicate');
  assert.equal(identEv[0].pendingCount, 2, 'identical pending copies: pendingCount is 2');
  assert.equal(identEv[0].postedCount, 0, 'identical pending copies: postedCount is 0');
  assert.equal(identEv[0].dropped, true, 'identical pending copies: dropped is true');
  assert.equal(identEv[0].reason, 'pending-duplicate-identity', 'identical pending copies: reason recorded');
  assert.equal(identical.report.currentPeriodActuals.transactionCoverage, 'incomplete',
    'identical pending copies: transactionCoverage degrades to incomplete');
  assert.equal(identical.action.remainingClaim, 'unavailable',
    'identical pending copies: Forecast withholds remaining under incomplete coverage');
  const identPendA = pendingObs(identical.report, CARD_A);
  assert.equal(identPendA.unknown, true, 'identical pending copies: affected card pending is unknown (never 150)');
  assert.equal(identPendA.unknownReason, 'pending-duplicate-identity', 'identical pending copies: unknownReason recorded');
  assert.equal(identPendA.evidenceValue, null, 'identical pending copies: evidenceValue is null');
  assert.equal(cardInference(identical.report, CARD_A).unknown, true, 'identical pending copies: card A inference is unknown');
  assert.equal(pendingObs(identical.report, CARD_B).unknown, false, 'identical pending copies: unrelated card B stays known');
  assert.equal(pendingObs(identical.report, CARD_B).evidenceValue, Number((baseB + 20).toFixed(2)),
    'identical pending copies: unrelated card B pending unchanged');
  assert.ok(identical.liveError && /pending-freshness-unproven/.test(identical.liveError.message),
    'identical pending copies: live overlay refuses unproven pending freshness');

  // Case 2: two conflicting pending copies (75.00 and 95.00) sharing provider ID 96002 on card A.
  const conflicting = await runScenario([
    pendingRow(96002, 'card', 75),
    pendingRow(96002, 'card', 95),
    pendingRow(96099, 'second', 20),
  ]);
  assertUniqueLocalIds(conflicting.report, 'conflicting pending copies');
  const confEv = conflicting.report.identityEvidence.filter(e => e.providerTransactionId === '96002');
  assert.equal(confEv.length, 1, 'conflicting pending copies: one identityEvidence record');
  assert.equal(confEv[0].transition, 'pending-duplicate-conflict', 'conflicting pending copies: transition is pending-duplicate-conflict');
  assert.equal(confEv[0].reason, 'pending-duplicate-disagrees', 'conflicting pending copies: reason recorded');
  assert.deepEqual(confEv[0].disagreeingFields, ['amount'], 'conflicting pending copies: amount disagreement recorded');
  assert.equal(conflicting.report.currentPeriodActuals.transactionCoverage, 'incomplete',
    'conflicting pending copies: transactionCoverage degrades to incomplete');
  assert.equal(pendingObs(conflicting.report, CARD_A).unknown, true, 'conflicting pending copies: card A pending is unknown (never 170)');
  assert.equal(pendingObs(conflicting.report, CARD_A).evidenceValue, null, 'conflicting pending copies: card A evidenceValue is null');
  assert.equal(pendingObs(conflicting.report, CARD_B).unknown, false, 'conflicting pending copies: unrelated card B stays known');
  assert.equal(pendingObs(conflicting.report, CARD_B).evidenceValue, Number((baseB + 20).toFixed(2)),
    'conflicting pending copies: unrelated card B pending unchanged');
  assert.ok(conflicting.liveError && /pending-freshness-unproven/.test(conflicting.liveError.message),
    'conflicting pending copies: live overlay refuses unproven pending freshness');

  // Case 3: conflicting pending copies disagreeing on account (card A vs card B).
  const crossCard = await runScenario([
    pendingRow(96003, 'card', 75),
    pendingRow(96003, 'second', 75),
  ]);
  assertUniqueLocalIds(crossCard.report, 'cross-card conflicting pending copies');
  const crossEv = crossCard.report.identityEvidence.find(e => e.providerTransactionId === '96003');
  assert.equal(crossEv.transition, 'pending-duplicate-conflict', 'cross-card conflict: transition is pending-duplicate-conflict');
  assert.deepEqual(crossEv.disagreeingFields, ['account'], 'cross-card conflict: account disagreement recorded');
  assert.equal(crossCard.report.currentPeriodActuals.transactionCoverage, 'incomplete',
    'cross-card conflict: coverage is incomplete');
  assert.equal(pendingObs(crossCard.report, CARD_A).unknown, true, 'cross-card conflict: card A pending is unknown');
  assert.equal(pendingObs(crossCard.report, CARD_B).unknown, true, 'cross-card conflict: card B pending is unknown');

  // Case 4: control — one posted replacement beside one or two pending copies keeps pending-to-posted.
  for (const [id, pendingCopies] of [[96004, 1], [96005, 2]]) {
    const rows = [];
    for (let i = 0; i < pendingCopies; i += 1) rows.push(pendingRow(id, 'card', 75));
    rows.push(pendingRow(id, 'card', 75, { is_pending: false, status: 'cleared' }));
    const replaced = await runScenario(rows);
    assertUniqueLocalIds(replaced.report, `posted replacement (${pendingCopies} pending)`);
    const ev = replaced.report.identityEvidence.filter(e => e.providerTransactionId === String(id));
    assert.equal(ev.length, 1, `posted replacement (${pendingCopies} pending): one identityEvidence record`);
    assert.equal(ev[0].transition, 'pending-to-posted', `posted replacement (${pendingCopies} pending): pending-to-posted`);
    assert.equal(ev[0].pendingCount, pendingCopies, `posted replacement (${pendingCopies} pending): pendingCount`);
    assert.equal(ev[0].postedCount, 1, `posted replacement (${pendingCopies} pending): postedCount is 1`);
    assert.equal(replaced.report.currentPeriodActuals.transactionCoverage, 'complete',
      `posted replacement (${pendingCopies} pending): coverage stays complete`);
    assert.equal(pendingObs(replaced.report, CARD_A).unknown, false,
      `posted replacement (${pendingCopies} pending): card A pending stays known`);
    assert.equal(pendingObs(replaced.report, CARD_A).evidenceValue, baseA,
      `posted replacement (${pendingCopies} pending): replaced pending does not add to card A pending`);
    assert.equal(replaced.liveError, null,
      `posted replacement (${pendingCopies} pending): live overlay succeeds`);
  }
}

module.exports = { provePendingDuplicateIdentityRefused };

if (require.main === module) {
  provePendingDuplicateIdentityRefused().then(
    () => console.log('PASS repeated pending copies sharing one provider ID fail closed with unique local IDs (upstream finding 3)'),
    error => {
      console.error(error);
      process.exitCode = 1;
    }
  );
}
