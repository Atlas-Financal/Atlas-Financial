'use strict';

// #819: current-period linked-settlement display, through the real Stack scripts.
// All transaction evidence, plan rows and expected values are invented.
const assert = require('node:assert/strict');
const fx = require('../fixtures/savings-daily-allocation-contract');
const { policy } = require('../fixtures/chronological-savings-data');

function input(day) {
  const x = policy(fx.advance(fx.fixture(), day));
  x.plan.savingsEarmarks.pools[0].goalRefs = [{ kind: 'commitment', id: 'near' }];
  return x;
}
function evidence(cents) {
  const date = '2026-10-07';
  return { commitments: [{ goalId: 'commitment:near', links: [{ operationId: 'operation-' + '1'.repeat(32),
    txRef: 'tx-' + '1'.repeat(32), evidenceDigest: 'a'.repeat(64), effectiveDate: date, asOf: date,
    assignedCents: cents, reversals: [] }] }] };
}

async function proveLinkedSavingsPaidRow() {
  const { loadStackPage, stripMarkup } = require('../lib/budget-page-harness');
  const key = 'commitment:near';
  async function read({ cents = 6000, grouped = true, day = '2026-10-07', reversal = false } = {}) {
    const x = input(day);
    const near = x.plan.commitments[0];
    if (!grouped) delete near.group;
    x.plan.commitments[1].date = '2026-11-10';
    const eff = evidence(cents);
    if (reversal) eff.commitments[0].links[0].reversals = [{ operationId: 'operation-' + '2'.repeat(32), counterTxRef: 'tx-' + '2'.repeat(32), cents: 500, date: '2026-10-07' }];
    const data = { plan: x.plan, debts: [], meta: { asOf: day },
      settlementEvidenceStatus: { status: 'qualified' }, settlementEvidence: eff };
    data.periodHistory = [{ schema: 'atlas-private-period-history-projection/v1', capturedAt: '2026-10-04T18:00:00Z',
      content: { kind: 'closing', period: { start: '2026-09-18', end: '2026-10-01', timezone: 'America/Vancouver' },
        publication: { balanceAfterDeductions: 42, balanceAfterDeductionsTrust: 'calculated' } } }];
    const page = await loadStackPage({ data, periods: { periods: {} } });
    assert.equal(page.status(), 'rendered');
    const view = page.context().recommendation.payPeriodViews.find(v => v.timelineRole === 'current');
    const savings = view.stackSummary.savings;
    const paidForGoal = () => (page.blockHtml('cards').match(/<li[^>]*>[\s\S]*?<\/li>/g) || [])
      .filter(row => row.includes('sc-paid') && row.includes('data-stack-sheet="savings:' + key + '"'));
    const sheetOf = () => page.sandbox.StackSheet.html(page.context(), 'savings:' + key);
    return { page, view, savings, paidForGoal, sheetOf };
  }
  for (const grouped of [false, true]) {
    const a = await read({ grouped });
    const backing = a.page.context().recommendation.savingsFunding.backing.items.find(i => i.id === 'near');
    assert.equal(backing?.paymentStatus, 'paid', 'the incumbent linked lifecycle already proves payment');
    assert.equal(a.paidForGoal().length, 1, 'one green Paid row for the paid occurrence, not the group');
    assert.match(stripMarkup(a.paidForGoal()[0]), /Paid \$60/);
    assert.match(stripMarkup(a.sheetOf()), /Paid \$60/);
    assert.ok(!a.savings.items.some(i => i.id === key), 'the Paid item is not put back into the funding roster');
    assert.equal(a.savings.items.find(i => i.id === 'group:club')?.saved, 95, 'the unpaid sibling keeps its share');
    assert.equal(a.savings.totals.balance, 119, 'the combined pot is not moved');
    const next = a.page.context().recommendation.payPeriodViews.find(v => v.timelineRole === 'next');
    assert.equal(a.page.selectPeriod(next.start), next.start);
    assert.equal(a.paidForGoal().length, 0); assert.equal(a.sheetOf(), null);
    assert.equal(a.page.selectPeriod('2026-09-18'), '2026-09-18');
    const archive = a.page.context().recommendation.payPeriodViews.find(v => v.start === '2026-09-18');
    assert.ok(archive.capturedClose); assert.equal(archive.balanceAfterDeductions, 42);
    assert.equal(a.paidForGoal().length, 0); assert.equal(a.sheetOf(), null);
  }
  for (const options of [{ cents: 2500 }, { cents: 6100 }, { reversal: true },
    { day: '2026-10-16' }]) {
    const a = await read(options);
    assert.equal(a.paidForGoal().length, 0, 'partial, ambiguous or retired evidence never renders Paid');
  }
}

module.exports = { proveLinkedSavingsPaidRow };
if (require.main === module) proveLinkedSavingsPaidRow().then(() => {
  console.log('PASS linked Savings settlement renders Paid once in its completion period');
}, error => {
  console.error(error);
  process.exitCode = 1;
});
