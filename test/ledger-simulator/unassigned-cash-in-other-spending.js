'use strict';
const assert = require('node:assert/strict');
const H = require('../acceptance/harness.js');
const { withInventedCards } = require('../lib/invented-card-evidence');
const { loadStackPage } = require('../lib/budget-page-harness');

const make = args => H.lm({ date: '2026-10-12', account: 'chequing-a', ...args });
const transfer = make({ id: 88101, amount: 25, category: 'Transfer',
  payee: 'Sample ATM payee', originalName: 'ATM W/D SAMPLE RAW', notes: 'ATM Cash Withdrawal' });
const ordinary = make({ id: 88102, amount: 25, category: 'Transfer',
  payee: 'Sample ledger payee', notes: 'sample private note' });
const noteMismatch = { ...ordinary, payee: 'ATM Cash Withdrawal', notes: 'ATM Cash Withdrawal ' };
// #2739: a debit whose note names the item shows it, and only that text: never the payee, the bank text or a later line.
const itemAtm = { ...ordinary, id: 88107, notes: 'item: ATM Cash Withdrawal\nsample private note' };
const itemOther = { ...ordinary, id: 88108, notes: 'PayPal: Sample books (receipt 2026-10-12)' };
const pending = { ...transfer, id: 88103, is_pending: true, status: 'pending' };
const replaced = { ...transfer, pending_transaction_id: pending.id };
const groceries = make({ id: 88104, amount: 25, category: 'Groceries', payee: 'Sample grocer' });
// A posted unmatched debit in a Mortgage-labelled category is a held outflow on its first reading
// but still moves to Other spending, so the packet must redact it the same way.
const MORTGAGE_ID = 22903;
const mortgageAtm = make({ id: 88105, amount: 25, category: MORTGAGE_ID,
  payee: 'Sample mortgage payee', originalName: 'MTG SAMPLE RAW', notes: 'ATM Cash Withdrawal' });
const mortgageOther = make({ id: 88106, amount: 25, category: MORTGAGE_ID,
  payee: 'Sample mortgage payee', originalName: 'MTG SAMPLE RAW', notes: 'sample private note' });

async function proveUnassignedCashInOtherSpending() {
  // All values are invented. Income 1,400, other named targets 400, Other spent 40 before the test debit.
  // Old Surplus deducted this debit separately. New Other reserve follows max(target, spent).
  const cases = [
    { target: 100, txs: [], expected: [40, 100, 900], names: [], prior: 900 },
    { target: 100, txs: [transfer], expected: [65, 100, 900], names: ['ATM Cash Withdrawal'], prior: 875 },
    // Amendment 3.7 (one Budget pot, owner 2026-12-18; tech lead ruling in SWITCH2c): the Budget holds ONE amount, max(budgeted, spent), not a max per row.
    // Hand arithmetic: budgeted = 400 (other named targets) + 50 (Other target) = 450; spent = 65 (Other: 40 existing + 25 unassigned cash debit).
    // Household term = max(450, 65) = 450; Surplus = 1400 - 450 = 950. The old per-row rule held 400 + max(50, 65) = 465 and gave 935; 3.7 replaced it.
    { target: 50, txs: [ordinary], expected: [65, 65, 950], household: 450, delta: 25, names: ['Unassigned cash debit'], prior: 925 },
    // Same amendment 3.7 rule, applied to the 30 target (SWITCH2c; the ruling named case 3, this case follows from the identical formula, flagged in the report):
    // budgeted = 400 + 30 = 430, spent 65, household term max(430, 65) = 430, Surplus = 1400 - 430 = 970. The old per-row rule held 400 + max(30, 65) = 465 (935).
    { target: 30, txs: [ordinary], expected: [65, 65, 970], household: 430, delta: 35, names: ['Unassigned cash debit'], prior: 935 },
    { target: 100, txs: [noteMismatch], expected: [65, 100, 900], names: ['Unassigned cash debit'], prior: 875 },
    { target: 100, txs: [itemAtm], expected: [65, 100, 900], names: ['Unassigned cash debit'], shown: ['ATM Cash Withdrawal'], prior: 875 },
    { target: 100, txs: [itemOther], expected: [65, 100, 900], names: ['Unassigned cash debit'], shown: ['Sample books'], prior: 875 },
    { target: 100, txs: [pending], expected: [40, 100, 900], names: [], prior: 900 },
    { target: 100, txs: [pending, replaced], expected: [65, 100, 900], names: ['ATM Cash Withdrawal'], prior: 875 },
    { target: 100, txs: [groceries], expected: [40, 100, 900], names: [], prior: 900 },
    { target: 100, txs: [mortgageAtm], expected: [65, 100, 900], names: ['ATM Cash Withdrawal'], prior: 875 },
    { target: 100, txs: [mortgageOther], expected: [65, 100, 900], names: ['Unassigned cash debit'], prior: 875 },
  ];
  for (const { target, txs, expected, names, shown = names, prior, household, delta } of cases) {
    const w = H.baseWorld();
    w.debts = withInventedCards(w.asOf, w.debts || []);
    w.categories.push({ id: MORTGAGE_ID, name: 'Mortgage', is_income: false, exclude_from_totals: false });
    w.budget.push({ id: 'other-spend', label: 'Other spending', class: 'essential', plannedPayday: target,
      targetEffectiveFrom: '2026-10-01', confidence: 'confirmed', from: [] });
    w.transactions = [
      make({ date: '2026-10-09', amount: -1400, category: 'Payroll', payee: 'Invented employer' }),
      make({ date: '2026-10-10', amount: 40, category: 'Uncategorised', payee: 'Sample existing Other' }),
      ...txs,
    ];
    const { data, packet, error } = H.dataOf(w);
    const published = JSON.stringify(packet, (key, value) => (key === 'displayedNote' ? undefined : value));
    assert.deepEqual(packet.transactions.filter(row => row.displayedNote).map(row => row.displayedNote), shown === names ? [] : shown);
    assert.doesNotMatch(published, /Sample ATM payee|SAMPLE RAW|Sample ledger payee|Sample mortgage payee|MTG SAMPLE RAW|sample private note|ATM Cash Withdrawal|unassignedCashPayee/i);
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
    assert.equal(surplus.terms.household, household ?? 400 + reserve);
    assert.equal(period.balanceAfterDeductions, surplus.amount);
    // Amendment 3.7 case: the old Surplus (925 = 1400 - 400 - 50 - 25) deducted the 25 debit beside the 50 target; the one pot (450) absorbs all of it, so 950 - 925 = 25.
    assert.equal(surplus.amount - prior, delta ?? Math.min(spent - 40, Math.max(0, target - 40)));
    assert.ok(!Object.hasOwn(surplus.terms, 'unexplainedPostedCash'));
    assert.doesNotMatch(page.blockHtml('waterfall'), /Unassigned cash debits/);
    assert.equal(other.reconMatchesSpent, true);
    assert.deepEqual(Array.from(other.recon, r => r.displayedPayee), ['Sample existing Other', ...names]);
    assert.ok(!period.heldOutflowsToConfirm?.recon.some(r => names.includes(r.displayedPayee)));
    const details = page.sandbox.StackSheet.html(page.context(), 'budget:other-spending');
    assert.ok(details);
    for (const name of shown) assert.ok(details.includes(name === 'Unassigned cash debit' ? 'Unknown payment' : name), 'real sheet renders plain words (#2806) or the item text');
    assert.ok(!details.includes('Unassigned cash debit') && (shown === names || !details.includes('Unknown payment')), 'the item text replaces the closed label');
    assert.doesNotMatch(details, /SAMPLE RAW|MTG SAMPLE RAW|Sample ATM payee|Sample ledger payee|Sample mortgage payee|sample private note/);
    if (txs.includes(groceries)) {
      const grocer = period.householdBudget.find(r => r.id === 'groceries');
      assert.equal(grocer.spent, 25);
      assert.equal(grocer.recon.length, 1);
    }
  }
}
module.exports = { proveUnassignedCashInOtherSpending };
if (require.main === module) proveUnassignedCashInOtherSpending().catch(error => { console.error(error); process.exitCode = 1; });
