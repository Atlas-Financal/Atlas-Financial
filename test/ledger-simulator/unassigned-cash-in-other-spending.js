'use strict';
const assert = require('node:assert/strict');
const H = require('../acceptance/harness.js');
const { loadStackPage } = require('../lib/budget-page-harness');

const make = args => H.lm({ date: '2026-10-12', account: 'chequing-a', ...args });
const transfer = make({ id: 88101, amount: 25, category: 'Transfer',
  payee: 'Sample ATM payee', originalName: 'ATM W/D SAMPLE RAW', notes: 'ATM Cash Withdrawal' });
const ordinary = make({ id: 88102, amount: 25, category: 'Transfer',
  payee: 'Sample ledger payee', notes: 'sample private note' });
const noteMismatch = { ...ordinary, payee: 'ATM Cash Withdrawal', notes: 'ATM Cash Withdrawal ' };
const pending = { ...transfer, id: 88103, is_pending: true, status: 'pending' };
const replaced = { ...transfer, pending_transaction_id: pending.id };
const groceries = make({ id: 88104, amount: 25, category: 'Groceries', payee: 'Sample grocer' });

async function proveUnassignedCashInOtherSpending() {
  // All values are invented. Income 1,400, other named targets 400, Other spent 40 before the test debit.
  // Old Surplus deducted this debit separately. New Other reserve follows max(target, spent).
  const cases = [
    { target: 100, txs: [], expected: [40, 100, 900], names: [], prior: 900 },
    { target: 100, txs: [transfer], expected: [65, 100, 900], names: ['ATM Cash Withdrawal'], prior: 875 },
    { target: 50, txs: [ordinary], expected: [65, 65, 935], names: ['Unassigned cash debit'], prior: 925 },
    { target: 30, txs: [ordinary], expected: [65, 65, 935], names: ['Unassigned cash debit'], prior: 935 },
    { target: 100, txs: [noteMismatch], expected: [65, 100, 900], names: ['Unassigned cash debit'], prior: 875 },
    { target: 100, txs: [pending], expected: [40, 100, 900], names: [], prior: 900 },
    { target: 100, txs: [pending, replaced], expected: [65, 100, 900], names: ['ATM Cash Withdrawal'], prior: 875 },
    { target: 100, txs: [groceries], expected: [40, 100, 900], names: [], prior: 900 },
  ];
  for (const { target, txs, expected, names, prior } of cases) {
    const w = H.baseWorld();
    w.budget.push({ id: 'other-spend', label: 'Other spending', class: 'essential', plannedPayday: target,
      targetEffectiveFrom: '2026-10-01', confidence: 'confirmed', from: [] });
    w.transactions = [
      make({ date: '2026-10-09', amount: -1400, category: 'Payroll', payee: 'Invented employer' }),
      make({ date: '2026-10-10', amount: 40, category: 'Uncategorised', payee: 'Sample existing Other' }),
      ...txs,
    ];
    const { data, packet, error } = H.dataOf(w);
    assert.doesNotMatch(JSON.stringify(packet), /Sample ATM payee|SAMPLE RAW|Sample ledger payee|sample private note|ATM Cash Withdrawal|unassignedCashPayee/i);
    assert.equal(packet.transactions.filter(row => row.unassignedCashAtm === true).length,
      names.includes('ATM Cash Withdrawal') ? 1 : 0, 'only the exact note and posted unassigned status yield the closed flag');
    if (error) throw error;
    const page = await loadStackPage({ data });
    assert.equal(page.status(), 'rendered');
    const period = page.context().recommendation.payPeriodViews.find(v => v.role === 'active');
    assert.equal(page.selectPeriod(period.start), period.start);
    const other = period.householdBudget.find(r => r.id === 'other-spending');
    const surplus = period.stackSummary.surplus;
    assert.deepEqual([other.spent, other.hold, surplus.amount], expected, 'hand-computed spend, hold and Surplus');
    const [spent, reserve] = expected;
    assert.equal(surplus.terms.household, 400 + reserve);
    assert.equal(period.balanceAfterDeductions, surplus.amount);
    assert.equal(surplus.amount - prior, Math.min(spent - 40, Math.max(0, target - 40)));
    assert.ok(!Object.hasOwn(surplus.terms, 'unexplainedPostedCash'));
    assert.doesNotMatch(page.blockHtml('waterfall'), /Unassigned cash debits/);
    assert.equal(other.reconMatchesSpent, true);
    assert.deepEqual(Array.from(other.recon, r => r.displayedPayee), ['Sample existing Other', ...names]);
    assert.ok(!period.heldOutflowsToConfirm?.recon.some(r => names.includes(r.displayedPayee)));
    const details = page.sandbox.StackSheet.html(page.context(), 'budget:other-spending');
    assert.ok(details);
    for (const name of names) assert.ok(details.includes(name), 'real sheet renders the closed label');
    assert.doesNotMatch(details, /SAMPLE RAW|Sample ATM payee|Sample ledger payee|sample private note/);
    if (txs.includes(groceries)) {
      const grocer = period.householdBudget.find(r => r.id === 'groceries');
      assert.equal(grocer.spent, 25);
      assert.equal(grocer.recon.length, 1);
    }
  }
}
module.exports = { proveUnassignedCashInOtherSpending };
if (require.main === module) proveUnassignedCashInOtherSpending().catch(error => { console.error(error); process.exitCode = 1; });
