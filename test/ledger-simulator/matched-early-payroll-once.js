'use strict';

// #2479. The morning cash includes a prior-day posted salary, but the pay
// belongs in Income on its scheduled day. Compare equal bank histories that
// differ only in which side of midnight the deposit landed on.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const { loadStackPage } = require('../lib/budget-page-harness');
const Live = require('../../scripts/live-plan');
const F = require('../../public/forecast');
const Recurring = require('../../scripts/provider-recurring-items');

const PRIOR = '2026-10-09', EARLY = '2026-10-22', DUE = '2026-10-23', NEXT = '2026-11-06';
const AS_OF = '2026-10-27';
function observed(postedOn, { bill = 3500, actual = 1400, native = false, outside = false } = {}) {
  const w = H.baseWorld(AS_OF);
  w.windowStart = '2026-10-01';
  w.budget = [];
  w.accounts[0].value = 2000; // Oct 9 balance after the prior pay
  w.accounts[0].raw = { balance: String(2000 + actual) }; // Oct 27 posted balance
  w.accounts[1].value = 0;
  w.identityRules[0].earlyPayrollNote = true;
  w.bills = [{ id: 'test-bill', label: 'Invented bill', frequency: 'monthly', day: 29,
    amount: bill, confidence: 'confirmed', payingAccount: 'chequing-a' }];
  if (outside) {
    const destination = w.accounts.find(row => row.id === 'savings');
    Object.assign(destination, { reserve: false, role: 'household-cash', value: 0,
      raw: { balance: String(actual) } });
    w.accounts[0].raw.balance = '2000';
    w.identityRules[0].atlasAccountId = destination.id;
    w.identityRules[0].postingDateRule = 'covers-early-or-due-on-or-before-posting';
    w.identityRules[0].earlyPayLookaheadDays = 3;
  }
  w.transactions = [
    H.lm({ id: 101, date: PRIOR, amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    H.lm({ id: 102, date: postedOn, amount: -actual, category: 'Payroll', account: outside ? 'savings' : 'chequing-a',
      payee: native ? 'Invented renamed deposit' : 'Invented employer',
      notes: !native && postedOn === EARLY ? 'early pay for scheduled payday ' + DUE : null,
      raw: native ? { recurring_id: 301 } : {} }),
  ];
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  if (native) {
    const item = Recurring.mapRecurringItem({
      id: 301, description: 'Invented payroll', status: 'reviewed',
      transaction_criteria: {
        granularity: 'week', quantity: 2, anchor_date: PRIOR, start_date: PRIOR, end_date: null,
        payee: null, amount: '-1400.0000', currency: 'cad', plaid_account_id: null, manual_account_id: null,
      },
      overrides: {}, matches: { expected_occurrence_dates: [DUE], missing_transaction_dates: [],
        found_transactions: [{ date: postedOn, transaction_id: 102 }] },
      created_by: 1, created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z', source: 'manual',
    });
    payload.payrollRecurringItemId = '301';
    payload.recurringItems = { status: 'read', read: { schema: Recurring.SCHEMA, complete: true,
      unexpectedPaginationEvidence: false, window: { startDate: PRIOR, endDate: NEXT }, items: [item] } };
  }
  const result = Live.fromObservation({ data: H.canonicalOf(w, H.planOf(w)), payload,
    accountMap: H.accountMapOf(w), identity: H.identityOf(w) });
  assert.ifError(result.error);
  const data = result.data;
  assert.equal(data.liveOverlay.operatingPlan, 'live');
  const link = data.liveOverlay.currentPeriodActuals.representedActuals.find(r => r.id === 'payroll' && r.date === DUE);
  assert.equal(link.postedOn, postedOn);
  if (native) assert.equal(link.occurrenceLink, 'provider-matched');
  return data;
}

function periods(advice) {
  return [DUE, NEXT].map(start => advice.payPeriodViews.find(p => p.start === start));
}
function forecast(data) {
  return periods(F.recommend(data.plan, AS_OF, F.budgetRecommendInputs(data, { periods: null })));
}

async function proveMatchedEarlyPayrollOnce() {
  // 2000 + one receipt − one bill. Move a positive remainder to Savings
  // on the next payday, then retain that payday's new 1400 in Bills.
  for (const [bill, actual, close, surplus, firstTransfer, nextOpening, sweep] of [
    [3500, 1400, -100, -2100, 0, -100, 1300],
    [3500, 1375.26, -124.74, -2124.74, 0, -124.74, 1275.26],
    [500, 1400, 2900, 900, 2900, 0, 1400],
    [4900, 1400, -1500, -3500, 0, -1500, 0],
  ]) {
    for (const [postedOn, native] of [[DUE, false], ['2026-10-26', false], [EARLY, false], [EARLY, true]]) {
      const data = observed(postedOn, { bill, actual, native });
      const [active, next] = forecast(data);
      assert.equal(active.openingSource, 'snapshot');
      assert.equal(active.opening, postedOn === EARLY ? 2000 + actual : 2000);
      assert.equal(active.income.length, 1);
      assert.equal(active.income[0].date, DUE);
      assert.equal(active.income[0].status, 'received');
      assert.equal(active.stackSummary.income.total.amount, actual);
      assert.equal(active.stackSummary.surplus.amount, surplus);
      assert.equal(active.incomeAdded, postedOn === EARLY ? 0 : actual);
      assert.deepEqual([active.plannedPeriodClose, active.paydaySweep, next.opening, next.paydaySweep],
        [close, firstTransfer, nextOpening, sweep]);
    }
  }

  // A credit in Savings does not prove that money arrived in either
  // chequing account. Keep the known Income row and hold the cash close.
  const outside = observed(EARLY, { outside: true });
  const [separate] = forecast(outside);
  assert.equal(separate.role, 'active');
  assert.ok(!separate.capturedClose);
  assert.equal(separate.stackSummary.income.total.amount, 1400);
  assert.equal(separate.incomeAdded, null);
  assert.equal(separate.plannedPeriodClose, null);
  assert.match(separate.plannedPeriodCloseReason, /early-receipt-membership-unproven/);

  const original = observed(EARLY);
  const page = await loadStackPage({ data: original });
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectedKey(), DUE);
  const [current, next] = periods(page.context().recommendation);
  assert.deepEqual([current.plannedPeriodClose, next.opening, next.paydaySweep], [-100, -100, 1300]);

  // Break one piece of proof after the observer. The dated snapshot is
  // independent, but the close cannot establish how much is already there.
  for (const [why, breakProof] of [
    ['missing transaction', link => { delete link.transactionId; }],
    ['missing date with early linked credit', link => { delete link.postedOn; }],
    ['unproved zero', link => { link.actual = 0; }],
    ['conflicting links', link => { link.transactionIds = [link.transactionId, 'another']; }],
    ['ambiguous occurrence', (link, tx, packet) => packet.representedActuals.push({ ...link })],
    ['receipt claimed twice', (link, tx, packet) => packet.representedActuals.push({ ...link, id: 'another' })],
    ['amount conflict', (link, tx) => { tx.amount = -1399.99; }],
    ['fraction of a cent', (link, tx) => { tx.amount = -1400.001; }],
    ['unknown posting state', (link, tx) => { delete tx.savingsPostingEvidence; }],
    ['currency conflict', (link, tx) => { tx.currency = 'usd'; }],
    ['pending', (link, tx) => { tx.pending = true; }],
    ['conflicting account', (link, tx) => { tx.account = 'chequing-b'; }],
    ['posting date conflict', (link, tx) => { tx.date = DUE; }],
  ]) {
    const data = structuredClone(original);
    const packet = data.liveOverlay.currentPeriodActuals;
    const link = packet.representedActuals.find(r => r.id === 'payroll' && r.date === DUE);
    breakProof(link, packet.transactions.find(tx => tx.id === link.transactionId), packet);
    const [held, later] = forecast(data);
    assert.equal(held.opening, 3400, why);
    assert.deepEqual([held.incomeAdded, held.plannedPeriodClose, later.opening, later.paydaySweep],
      [null, null, null, null], why);
    assert.match(held.plannedPeriodCloseReason, /early-receipt-membership-unproven/, why);
  }
}

module.exports = { proveMatchedEarlyPayrollOnce };
if (require.main === module) proveMatchedEarlyPayrollOnce().catch(error => { console.error(error); process.exitCode = 1; });
