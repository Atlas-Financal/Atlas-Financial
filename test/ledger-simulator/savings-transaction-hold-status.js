'use strict';
// #2268 status-only follow-up: use the invented ready ledger and the actual
// assistant packet path. Malformed packet rows exercise the validation seam.
const assert = require('node:assert/strict');
const A = require('../../scripts/assistant-packet');
const F = require('../../public/forecast');
const fixture = require('../fixtures/savings-daily-consumer-data');

function probe(change, expected) {
  const data = fixture();
  const rows = data.liveOverlay.currentPeriodActuals.transactions;
  Object.assign(rows[1], { displayedPayee: 'Invented diagnostic privacy witness' });
  change(rows);
  const advice = F.recommend(data.plan, data.meta.asOf, { weeklyVariable: 40, ...data.liveOverlay });
  assert.equal(advice.savingsFunding.status, 'unavailable');
  assert.equal(advice.savingsFunding.reason, 'A transaction has unavailable date, currency, amount or account identity.',
    'Forecast / page wording stays intact');
  assert.equal(advice.savingsFunding.period.proposal, null, 'the diagnostic cannot release a hold');
  const status = A.buildPacket({ data, periods: null, questionsMarkdown: '', env: {},
    now: data.meta.asOf + 'T19:00:00Z' }).forecast.savingsStatus;
  assert.deepEqual(status.funding, { status: 'unavailable', reason: expected }, 'first failing condition and coarse role only');
  assert.deepEqual(status.period, status.funding);
  assert.doesNotMatch(JSON.stringify(status), /diagnostic privacy witness|invented-unknown-role|chequing-a|food-1|2026-10/);
}
function proveSavingsTransactionHoldStatus() {
  const field = patch => rows => Object.assign(rows[1], patch);
  probe(field({ id: null, date: 'invalid', amount: null, currency: 'usd' }), 'row-identity-unavailable:household-cash');
  probe(field({ date: 'invalid', amount: null, currency: 'usd' }), 'row-date-unavailable:household-cash');
  probe(field({ amount: null, currency: 'usd' }), 'row-amount-unavailable:household-cash');
  probe(field({ currency: 'usd', accountRole: 'heloc' }), 'row-currency-unavailable:heloc');
  probe(rows => {
    rows[1].accountRole = 'mortgage';
    rows.push({ ...rows[1], id: 'invented-later-row', date: 'invalid' });
  }, 'row-role-unavailable:mortgage');
  for (const accountRole of ['heloc', 'mortgage', 'unmapped']) {
    probe(field({ accountRole, pending: true }), 'row-role-unavailable:' + accountRole);
  }
  probe(field({ accountRole: 'invented-unknown-role' }), 'row-role-unavailable:unknown');
  probe(field({ accountRole: 'unmapped', isGroup: true, isLedgerGroup: true }), 'row-group-unproven:unmapped');
  const data = fixture();
  const ready = A.buildPacket({ data, periods: null, questionsMarkdown: '', env: {},
    now: data.meta.asOf + 'T19:00:00Z' }).forecast.savingsStatus;
  assert.deepEqual(ready.funding, { status: 'ready', reason: null });

  data.liveOverlay.currentPeriodActuals.transactions[1].accountRole = 'heloc';
  const recommend = F.recommend;
  try {
    F.recommend = (...args) => {
      const advice = recommend(...args);
      advice.savingsFunding.transactionDiagnostic = 'row-role-unavailable:invented-unknown-role';
      return advice;
    };
    const blocked = A.buildPacket({ data, periods: null, questionsMarkdown: '', env: {},
      now: data.meta.asOf + 'T19:00:00Z' }).forecast.savingsStatus;
    assert.equal(blocked.funding.reason, 'A transaction has unavailable date, currency, amount or account identity.',
      'the assistant refuses a diagnostic outside the closed code list');
  } finally { F.recommend = recommend; }
}
module.exports = { proveSavingsTransactionHoldStatus };
if (require.main === module) proveSavingsTransactionHoldStatus();
