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
function proveIndependentHelocInterest() {
  const O = require('../../scripts/provider-observe');
  const data = fixture();
  const { payload, accountMap } = require('../fixtures/savings-v2-observation-data').input();
  accountMap.mappings.push({ providerAccountId: 'invented-debt-account', atlasRole: 'heloc',
    canonical: { collection: 'debts', id: 'heloc' } });
  accountMap.savingsLinks = { version: 1, anchorRevision: 1, links: [{
    tagId: 501, goalRef: { kind: 'commitment', id: 'near' }, occurrenceDate: '2026-10-12',
    effectiveFrom: '2026-10-02', effectiveThrough: '2026-10-31',
  }] };
  const raw = { id: 'invented-debt-interest', account_id: 'invented-debt-account', date: '2026-10-03',
    amount: '7', currency: 'cad', notes: null, tags: [], original_name: 'PURCHASE INTEREST', is_pending: false };
  const advise = d => F.recommend(d.plan, d.meta.asOf, { weeklyVariable: 40, ...d.liveOverlay });
  const before = advise(data);
  assert.equal(before.savingsFunding.status, 'ready');
  const read = (amend, mutate = () => {}) => {
    const ledgerInput = { ...raw, ...amend };
    mutate(ledgerInput);
    const report = O.observe({ provider: 'lunchmoney', data, accountMap,
      payload: { ...payload, transactions: [ledgerInput] }, fetchedAt: payload.fetchedAt });
    const packet = report.currentPeriodActuals;
    assert.equal(packet.transactions.length, 1);
    return packet.transactions[0];
  };
  const add = (row, d = fixture()) => {
    d.liveOverlay.currentPeriodActuals.transactions.push(row);
    return d;
  };
  const row = read({});
  const actual = advise(add(row));
  assert.equal(actual.savingsFunding.status, 'ready', 'independent issuer interest no longer blocks daily Savings');
  assert.equal(row.savingsItemMarkersAbsent, true);
  assert.deepEqual(actual.savingsFunding.period, before.savingsFunding.period);
  assert.deepEqual(actual.savingsFunding.rows, before.savingsFunding.rows);
  assert.equal(actual.payPeriodViews.find(p => p.timelineRole === 'current').afterHouseholdBudget,
    before.payPeriodViews.find(p => p.timelineRole === 'current').afterHouseholdBudget);
  assert.doesNotMatch(JSON.stringify(row), /invented-debt|PURCHASE INTEREST|501|savings-marker-input/);

  for (const [amend, mutate] of [
    [{ notes: 'item: invented goal' }], [{ notes: 'memo; item: invented goal' }],
    [{ notes: 'memo\nitem: invented goal' }], [{ tag_ids: [501] }], [{ tags: [{ id: 501 }] }],
    [{ tags: 'unreadable' }], [{ notes: { text: 'unreadable' } }],
    [{}, raw => { delete raw.notes; }], [{}, raw => { delete raw.tags; }],
    [{ recurring_id: 91 }], [{ is_group_parent: true }], [{ kind: 'payment' }],
  ]) {
    const candidate = read(amend, mutate);
    assert.equal(candidate.savingsItemMarkersAbsent, undefined);
    assert.equal(advise(add(candidate)).savingsFunding.status, 'unavailable');
  }
  return row;
}

function proveSavingsTransactionHoldStatus() {
  proveIndependentHelocInterest();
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
module.exports = { proveSavingsTransactionHoldStatus, proveIndependentHelocInterest };
if (require.main === module) proveSavingsTransactionHoldStatus();
