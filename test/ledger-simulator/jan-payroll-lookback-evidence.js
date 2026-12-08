'use strict';

// A completed new-year period cannot reuse the old stream amount as
// salary history. Only invented inputs reach the real served Stack.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const payrollLabel = require('../fixtures/budget-surface-data').canonical().plan.income[0].label;
const { loadStackPage } = require('../lib/budget-page-harness');

const START = '2027-01-01', END = '2027-01-14', NEXT = '2027-01-15';
const AMOUNT = 1377;

async function read({ receipt = false, archive = false } = {}) {
  // Each world owns its archive. The harness otherwise offers this world's
  // close to the next world, masking a new receipt with the earlier close.
  H.resetCaptures();
  const world = H.baseWorld(NEXT);
  Object.assign(world.income[0], { anchor: '2026-12-04', label: payrollLabel });
  world.transactions = receipt ? [H.lm({ date: START, amount: -AMOUNT,
    account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' })] : [];
  world.planPatch = plan => {
    plan.payrollPlanningAssumptions = {
      salaryRaiseFactor: 1, bonusRate: 0, authorizedThroughYear: 2027,
      trust: 'estimated', provenance: 'invented',
    };
  };
  const observed = H.dataOf(world);
  assert.ifError(observed.error);
  assert.equal(observed.data.liveOverlay.operatingPlan, 'live');
  const data = observed.data;
  if (receipt) {
    const matches = observed.packet.representedActuals.filter(entry => entry.id === 'payroll' && entry.date === START);
    assert.equal(matches.length, 1, 'the observer provides one qualified posting link');
    assert.ok(matches[0].transactionId);
    assert.equal(matches[0].actual, -AMOUNT);
  }
  if (archive) data.periodHistory = [{
    schema: 'atlas-private-period-history-projection/v1',
    revisionId: 'invented-january-close', capturedAt: NEXT + 'T17:00:00Z',
    content: { kind: 'closing', closingState: 'complete-at-capture', asOf: END,
      period: { start: START, end: END, timezone: 'America/Vancouver' },
      publication: { start: START, end: END, incomeTotal: AMOUNT,
        available: AMOUNT, incomeTrust: 'calculated', income: [],
        periodBillLoad: 500, periodBillLoadTrust: 'calculated',
        budgetHold: 200, budgetHoldTrust: 'calculated',
        balanceAfterDeductions: 677, balanceAfterDeductionsTrust: 'calculated' },
    },
  }];
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectPeriod(START), START);
  const view = page.context().recommendation.payPeriodViews.find(v => v.start === START);
  assert.equal(view.role, 'lookback');
  const row = view.income.find(row => row.id === 'payroll');
  return { page, view, row };
}

async function proveJanPayrollLookbackEvidence() {
  const absent = await read();
  assert.equal(absent.view.capturedClose, undefined);
  assert.equal(absent.row.actual, null);
  assert.equal(absent.row.amount, null, 'no stale stream amount in the completed payroll row');
  assert.equal(absent.row.planned, null);
  assert.equal(absent.view.stackSummary.income.total.amount, null);
  assert.doesNotMatch(absent.page.blockHtml('waterfall'), /data-source="stackSummary\.income\.dale\.amount">\$1,400/);
  const received = await read({ receipt: true });
  assert.equal(received.view.capturedClose, undefined, 'test an uncaptured receipt, not the prior world’s close');
  assert.equal(received.row.status, 'received');
  assert.equal(received.row.actual, -AMOUNT);
  assert.equal(received.view.stackSummary.income.total.amount, AMOUNT, 'the qualified old receipt still counts once');
  const saved = await read({ archive: true });
  assert.equal(saved.view.capturedClose?.source, 'period-history');
  assert.equal(saved.view.stackSummary.income.total.amount, AMOUNT, 'a saved close keeps its own income');
}

module.exports = { proveJanPayrollLookbackEvidence };
if (require.main === module) {
  proveJanPayrollLookbackEvidence().then(() => console.log('PASS new-year payroll history'))
    .catch(error => { console.error(error); process.exitCode = 1; });
}
