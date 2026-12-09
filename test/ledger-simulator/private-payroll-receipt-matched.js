'use strict';
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const O = require('../../scripts/provider-observe');
const Recurring = require('../../scripts/provider-recurring-items');

function provePrivatePayrollReceiptMatched() {
  const previous = '2026-10-09';
  const due = '2026-10-23';
  const posting = '2026-10-22';
  const postedAt = posting + 'T19:00:00.000Z';
  const itemId = 777101;
  const payrollTxId = 88801;
  const unrelatedTxId = 88802;

  const w = H.baseWorld(posting);
  w.windowStart = '2026-10-01';
  w.transactions = [
    H.lm({ id: 88800, date: previous, amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    H.lm({
      id: payrollTxId, date: posting, amount: -1375, category: 'Other', account: 'chequing-a',
      payee: 'Invented Renamed Deposit', raw: { is_income: false, recurring_id: itemId },
    }),
    H.lm({
      id: unrelatedTxId, date: posting, amount: -45, category: 'Other', account: 'chequing-a',
      payee: 'Invented Store Credit', raw: { is_income: false },
    }),
  ];
  w.identityRules[0].earlyPayrollNote = true;
  H.productionOpening(w);

  const raw = H.rawPayload(w);
  const item = Recurring.mapRecurringItem({
    id: itemId,
    description: 'Invented Private Payroll Item',
    status: 'reviewed',
    transaction_criteria: {
      granularity: 'week', quantity: 2, anchor_date: previous, start_date: previous, end_date: null,
      payee: null, amount: '-1400.0000', currency: 'cad', plaid_account_id: null, manual_account_id: null,
    },
    overrides: {},
    matches: {
      expected_occurrence_dates: [due],
      missing_transaction_dates: [],
      found_transactions: [{ date: posting, transaction_id: payrollTxId }],
    },
    created_by: 1,
    created_at: '2026-10-01T00:00:00Z',
    updated_at: '2026-10-01T00:00:00Z',
    source: 'manual',
  });
  const payload = {
    ...raw,
    fetchedAt: postedAt,
    payrollRecurringItemId: String(itemId),
    recurringItems: {
      status: 'read',
      read: {
        schema: Recurring.SCHEMA,
        complete: true,
        unexpectedPaginationEvidence: false,
        window: { startDate: previous, endDate: '2026-11-06' },
        items: [item],
      },
    },
  };

  const report = O.observe({
    provider: 'lunchmoney',
    accountMap: H.accountMapOf(w),
    data: H.canonicalOf(w, H.planOf(w)),
    identity: H.identityOf(w),
    payload,
  });

  const settled = report.representedEventCandidates.find(c => c.id === 'payroll' && c.date === due);
  assert.ok(settled, 'private recurring item settles the payroll occurrence');
  assert.equal(settled.postingDateRelation, 'lunchmoney-matched-occurrence');

  const receipt = report.obligationReconciliationReceipt;
  assert.equal(O.reconciliationReceiptLooksSanitized(receipt), true, 'receipt stays sanitized');
  assert.doesNotMatch(JSON.stringify(receipt), /777101|Invented Private Payroll Item/,
    'private recurring item ID and description never enter the reconciliation receipt');
  assert.doesNotMatch(JSON.stringify(report.currentPeriodActuals), /777101|Invented Private Payroll Item/,
    'private recurring item ID and description never enter the public actuals packet');

  const payrollFp = O.sanitizedEvidenceFingerprint(String(payrollTxId));
  const unrelatedFp = O.sanitizedEvidenceFingerprint(String(unrelatedTxId));
  const unmatchedFps = (receipt.unmatchedCashEvidence || []).map(row => row.evidenceFingerprint);
  assert.equal(unmatchedFps.includes(payrollFp), false,
    'payroll deposit settled by private recurring item is not listed as unmatched cash evidence');
  assert.equal(unmatchedFps.includes(unrelatedFp), true,
    'unrelated unmatched cash credit still appears in unmatchedCashEvidence');
  assert.equal(receipt.counts.unmatchedCashEvidence, receipt.unmatchedCashEvidence.length);
}

module.exports = { provePrivatePayrollReceiptMatched };
if (require.main === module) provePrivatePayrollReceiptMatched();
