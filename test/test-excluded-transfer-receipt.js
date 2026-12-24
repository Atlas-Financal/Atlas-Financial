'use strict';
/* One posted debit filed Payment/Transfer in a category left out of the totals, as the observer's receipt lists it. A transfer the row
 * itself proves (the bank's own transfer words, a card note) is not unmatched household cash. A row that proves nothing left the
 * household: it is counted once, listed as unmatched, and never proposed as a ledger write. Invented household, 19.03. */
const assert = require('node:assert/strict'), path = require('node:path');
const Live = require('../scripts/live-plan'), Refresh = require('../scripts/canonical-refresh');
const CASH = { 'chequing-a': 1001, 'chequing-b': 1002, savings: 1003 };
const map = { schema: 'atlas-provider-account-map/v1', provider: 'lunchmoney', scope: 'live', mappings:
  Object.entries(CASH).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection: 'cash', id }, atlasRole: 'household-cash' })) };
const canonical = () => ({ meta: { asOf: '2026-11-06', title: 'Invented household' }, accounts: [], revolvingExtra: [], debts: [],
  plan: { opening: { asOf: '2026-11-06', representedEvents: [] }, windowDays: 28, defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
    startingCash: { breakdown: Object.keys(CASH).map(id => ({ id, label: 'Invented ' + id, value: 5000, evidenceDate: '2026-11-06', confidence: 'confirmed' })) },
    income: [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: '2026-11-06', amount: 1000, confidence: 'confirmed' }],
    bills: [], obligations: [], commitments: [], groups: [], funding: { options: [] }, budget: { categories: [] } } });
function read(payee, notes) {
  const at = '2026-12-09T20:00:00.000Z';
  return Live.fromObservation({ data: canonical(), accountMap: map, identity: { rules: [], billPaymentPayees: [] }, payload: {
    provider: 'lunchmoney', fetchedAt: at, pendingCoverage: { complete: true, basis: 'is_pending-unbounded', hasMore: false, startDate: null, endDate: null },
    transactionWindow: { startDate: '2026-11-06', endDate: '2026-12-09', complete: true, hasMore: false, truncated: false },
    accounts: Object.entries(CASH).map(([id, n]) => ({ id: n, name: 'Invented ' + id, type: 'depository', subtype: 'checking', currency: 'cad',
      balance: id === 'chequing-a' ? '4980.97' : '5000.00', balance_last_update: at, status: 'active' })),
    categories: [{ id: 520, name: 'Payment/Transfer', is_income: false, exclude_from_totals: true }],
    transactions: [{ id: 1, date: '2026-12-08', amount: '19.0300', currency: 'cad', payee, original_name: payee, notes: notes || null,
      category_id: 520, plaid_account_id: 1001, is_pending: false, status: 'reviewed' }] } });
}
const near = value => Math.abs(Number(value) - 19.03) < 0.005;
let failed = 0;
for (const [name, payee, notes, listed] of [
  ['an own-account transfer by the bank\'s words', 'AB987 TFR-TO ACCT', null, false],
  ['a noted card payment', 'INTERNAL TRANSFER', 'card payment: Travel Visa', false],
  ['a row that proves no own account', 'INTERNAL TRANSFER', null, true],
  ['money sent to a person', 'SEND E-TFR ***A1b', null, true]]) {
  try {
    const result = read(payee, notes), preview = Refresh.buildPreview(result.report, { data: canonical() });
    assert.equal(result.data.liveOverlay.applied, true, 'applied');
    assert.equal(result.report.obligationReconciliationReceipt.unmatchedCashEvidence.some(row => near(row.amount)), listed, 'unmatched');
    assert.equal(preview.unresolved.some(row => row.reason === 'unmatched-household-cash-must-not-write' && near(row.amount)), listed, 'unresolved');
    assert.equal(preview.proposed.some(row => near(row.proposedValue) || near(row.currentValue)), false, 'never a proposed write');
    console.log('PASS ' + name);
  } catch (error) { failed++; console.log('FAIL ' + name + ': ' + error.message.split('\n')[0]); }
}
process.exit(failed ? 1 : 0);
