'use strict';
// #2268: invented provider rows through the observer's real packet and Savings funding.
const assert = require('node:assert/strict');
const F = require('../../public/forecast');
const O = require('../../scripts/provider-observe');
const { fixture } = require('../fixtures/savings-daily-allocation-contract');

const mappings = [
  { providerAccountId: '60101', canonical: { collection: 'cash', id: 'chequing-a' }, atlasRole: 'household-cash' },
  { providerAccountId: '60102', canonical: { collection: 'cash', id: 'chequing-b' }, atlasRole: 'household-cash' },
];
const raw = (id, amount, account, overrides = {}) => ({
  id, date: '2026-10-03', amount: String(amount), currency: 'cad', plaid_account_id: account,
  payee: 'Invented shop', category_name: 'Groceries', is_pending: false, status: 'reviewed', ...overrides,
});
const parts = [raw(70102, 8, 60101), raw(70103, 12, 60102)];
const grouped = (children = parts, overrides = {}) => [
  raw(70101, 20, null, { is_group_parent: true, children: parts, ...overrides }),
  ...children.map(row => ({ ...row, group_parent_id: 70101 })),
];
function observe(rows, { netZero = false } = {}) {
  const input = fixture();
  if (netZero) input.plan.startingCash.breakdown[0].value = 220;
  const parentAndChildren = rows.map(row => O.normalizeLunchMoneyTransaction(row, new Map(), new Map()));
  const income = O.normalizeLunchMoneyTransaction(raw(70100, -200, 60101, {
    date: '2026-10-02', payee: 'Invented payroll', category_name: 'Income', is_income: true,
  }), new Map(), new Map());
  const packet = O.sanitizedCurrentPeriodActuals({
    fetchedAt: input.asOf + 'T18:00:00.000Z',
    transactionWindow: { startDate: '2026-10-02', endDate: input.asOf, complete: true },
    pendingCoverage: { complete: true, basis: O.PENDING_COVERAGE_BASIS },
    collapsedTransactions: [income, ...parentAndChildren],
    representedEventCandidates: [{ id: 'payroll', date: '2026-10-02', observedAmount: -200, providerTransactionId: '70100' }],
  }, { asOf: input.asOf, plan: input.plan, accountMap: { mappings } });
  assert.ok(O.currentPeriodActualsLooksSanitized(packet));
  input.opts.currentPeriodActuals = packet;
  const read = () => F.savingsDailyFunding(input.plan, input.debts, input.asOf, input.opts);
  return { packet, read };
}

function proveSavingsGroupParentFunding() {
  const baseline = observe(parts).read();
  assert.equal(baseline.status, 'ready', 'independent child movements reconcile the invented cash opening');
  const full = observe(grouped());
  assert.equal(full.packet.transactionCoverage, 'complete', 'the observer certifies the complete child roster');
  const parent = full.packet.transactions.find(tx => tx.isLedgerGroup);
  assert.ok(parent && parent.accountRole === 'unmapped' && parent.atlasAccountId === null && parent.account === null);
  assert.equal(full.packet.transactions.filter(tx => tx.parentId === parent.id).length, 2);
  const mapped = observe(grouped(parts, { plaid_account_id: 60101 })).read();
  assert.equal(mapped.status, 'ready');
  assert.equal(mapped.period.currentCash, baseline.period.currentCash, 'cash is bridged by the real children once');
  assert.deepEqual(full.read(), mapped, 'a proved accountless header preserves the established grouped Savings result');

  // The nested roster can name the children but omit their account fields.
  // Their separately emitted, fully mapped rows are still independent evidence.
  const sameAccount = parts.map(row => ({ ...row, plaid_account_id: 60101 }));
  const idsOnly = sameAccount.map(({ id }) => ({ id }));
  const rosterOnly = observe(grouped(sameAccount, { children: idsOnly }));
  const mappedRoster = observe(grouped(sameAccount, { children: sameAccount })).read();
  assert.equal(rosterOnly.packet.transactionCoverage, 'complete');
  assert.equal(rosterOnly.packet.transactions.find(tx => tx.isLedgerGroup).accountRole, 'unmapped');
  assert.equal(mappedRoster.status, 'ready');
  assert.deepEqual(rosterOnly.read(), mappedRoster, 'the separately mapped child rows also suffice on one account');

  const offsetting = [parts[0], { ...parts[1], amount: '-8' }];
  const emptyAccount = observe(grouped(offsetting, { amount: '0' }), { netZero: true });
  const mappedZero = observe(grouped(offsetting, { amount: '0', plaid_account_id: 60101 }), { netZero: true }).read();
  assert.equal(mappedZero.status, 'ready');
  assert.deepEqual(emptyAccount.read(), mappedZero, 'a zero-net signed group does not hide Savings');

  for (const [label, rows] of [
    ['childless', grouped([])], ['partial', grouped(parts.slice(0, 1))],
    ['unmapped child', grouped([parts[0], { ...parts[1], plaid_account_id: null }])],
    ['duplicate child', grouped([parts[0], { ...parts[1], id: parts[0].id }])],
    ['ungrouped unmapped transaction', [...parts, raw(70199, 0, null)]],
  ]) {
    const checked = observe(rows);
    assert.equal(checked.packet.transactionCoverage, 'incomplete', label + ' keeps the observer hold');
    assert.equal(checked.read().status, 'unavailable', label + ' keeps Savings unavailable');
  }
  assert.equal(observe(grouped(parts, { amount: '21' })).read().status, 'unavailable',
    'an inconsistent signed header amount is not eligible');
  const badCash = observe(grouped());
  const child = badCash.packet.transactions.find(tx => tx.parentId != null);
  child.account = 'inconsistent-invented-alias';
  assert.match(badCash.read().reason, /aliases are missing or contradictory/,
    'the header exception does not bypass child validation');
  const standalone = observe([raw(70109, 20, 60101, { is_group_parent: true })]).read();
  assert.equal(standalone.status, 'ready', 'a mapped standalone parent remains supported');
  assert.equal(standalone.period.currentCash, baseline.period.currentCash,
    'a mapped standalone parent still represents its own movement');
}
module.exports = { proveSavingsGroupParentFunding };
if (require.main === module) proveSavingsGroupParentFunding();
