'use strict';
// The cutoff allocation alone, against invented already published figures. The read-side acquisition
// and both savers are covered separately. Expose the private helper only in this test; real date helpers.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const F = require('../public/forecast');
const file = require.resolve('../public/forecast-period-waterfall');
const source = fs.readFileSync(file, 'utf8');
const at = source.lastIndexOf('\n  return {');
assert.ok(at > 0);
const mod = new Module(file, module);
mod.filename = file;
mod._compile(source.slice(0, at) + source.slice(at).replace('return {', 'return { lateListedIncomeRows,', 1), file);
const stream = 'amandaSalary15', payDay = '2027-05-18';
const { lateListedIncomeRows } = mod.exports({
  currentPeriodActualsPacket: opts => opts.packet,
  addDays: F.addDays, financialDate: F.financialDate,
  savingsDate: day => typeof day === 'string' && F.financialDate(day) === day,
  savingsCents: n => Number.isFinite(n) ? Math.round(n * 100) : null,
  calendarIncomeContribution: r => Math.abs(r.actual ?? r.amount ?? 0),
  calendarIncomeSections: (_plan, _asOf, windows) => Object.fromEntries(windows.map(w => [w.id,
    [{ id: stream, date: payDay, actual: -300 }]])),
});
const period = { start: '2027-05-07', end: '2027-05-20' };
const window = { role: 'active', start: '2027-05-21', end: '2027-06-03' };
const cutoff = '2027-05-25T18:00:00.000Z', late = '2027-05-27T18:00:00.000Z';
const carry = { id: stream + ':late-listed:2027-04-09', actual: -700, date: '2027-05-10' };
const payroll = { id: 'payroll', actual: -2000 };
const part = (amount, listedAt = late) => ({ amount, listedAt });
const packet = (parts, tx = null) => ({ transactionCoverage: 'complete', transactionWindow: { complete: true, hasMore: false },
  transactions: tx ? [tx] : [], representedActuals: tx ? [{ id: stream, date: payDay, actual: -300, transactionId: tx.id }] : [],
  ...(parts ? { salarySourceReceipts: { [stream + '@' + payDay]: { actual: -300, postedOn: payDay, lateListedParts: parts } } } : {}),
});
function result(income, reading) {
  const earlier = { content: { kind: 'closing', closingState: 'complete-at-capture', period, publication: {
    budgetCloseReadAt: cutoff, incomeTotal: 2700, closeStackSurplus: { amount: 2700, basis: 'period-formula' },
    balanceAfterDeductions: 2700, income,
  } } };
  const before = JSON.stringify(earlier);
  const rows = lateListedIncomeRows(window, { income: [{ id: stream, label: 'Invented second pay' }] }, '2027-05-27',
    { periodHistory: [earlier], packet: reading });
  assert.equal(JSON.stringify(earlier), before, 'saved inputs are immutable');
  assert.ok(rows.every(row => row.alreadyInCash === true), 'income attribution never adds the cash a second time');
  return rows.reduce((sum, row) => sum - row.actual, 0);
}
assert.equal(result([payroll, carry], packet([part(300)])), 300, 'a different earlier occurrence carried into this saved period is not this payday');
assert.equal(result([payroll, { id: stream, actual: -300 }], packet([part(300)])), 0, 'already included pay is not carried');
assert.equal(result([payroll, { id: stream, actual: -200 }, carry], packet([part(100)])), 100, 'only the outstanding proved part is carried');
assert.equal(result([payroll], packet([part(100, '2027-05-26T18:00:00.000Z'), part(200)])), 300, 'two late parts count once');
assert.equal(result([payroll], packet([part(300, '2027-05-25T17:00:00.000Z')])), 0, 'first listed before the saved cutoff is not released');
const direct = { id: 'tx-1', accountRole: 'household-cash', amount: -300, pending: false, savingsPostingEvidence: 'posted', lateSecondPayListedAt: late };
assert.equal(result([payroll], packet(null, direct)), 0, 'a lone presumed payday amount does not establish the new carry');
assert.equal(result([payroll], packet(null, { ...direct, lateListedSecondPay: true })), 300, 'positive payer proof establishes the new carry');
assert.equal(result([payroll], packet(null, { ...direct, pending: true, lateListedSecondPay: true })), 0, 'pending pay cannot establish the new carry');
assert.equal(result([payroll], packet([part(300)], { ...direct, lateListedSecondPay: true })), 300, 'source and destination evidence for same pay do not sum');
console.log('PASS 9 second-pay cutoff controls');
