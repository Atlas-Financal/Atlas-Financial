'use strict';

// Invented observer -> served Budget witness for #2374.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const { loadRefundPeriod, assertRefundCategory } = require('../lib/stack-refund-period');
const BANK_TEXT = 'INVENTED CREDIT DESCRIPTION 5721';
const purchase = (amount, raw = {}) => H.lm({
  date: '2026-10-10', amount, category: 'Restaurants', payee: 'Invented diner',
  account: 'chequing-a', raw,
});
const credit = (amount, raw = {}) => H.lm({
  date: '2026-10-12', amount: -amount, category: 'Restaurants', payee: '',
  account: 'chequing-a', raw: { original_name: BANK_TEXT, ...raw },
});
async function read(rows) {
  const w = H.baseWorld();
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll',
    account: 'chequing-a', payee: 'Invented employer' }), ...rows];
  H.resetCaptures();
  const r = H.dataOf(w);
  assert.equal(r.error, null);
  return { ...await loadRefundPeriod(r.data), packet: r.packet };
}
async function proveParentOnlyGroupCredit() {
  for (const raw of [{ is_group: true }, { is_group_parent: true },
    { is_group_parent: true, children: [{ id: 880102, group_parent_id: 880101 }] }]) {
    const s = await read([purchase(60), credit(25, { id: 880101, ...raw })]);
    assert.equal(s.packet.transactionCoverage, 'complete');
    const parent = s.packet.transactions.find(row => row.isLedgerGroup && row.amount === -25);
    assert.ok(parent, 'native negative parent survives both normalizers');
    assert.ok(!Object.hasOwn(parent, 'bankDescription'), 'the observer never restores the header source text (#2459)');
    const html = assertRefundCategory(s, 'restaurants', {
      spent: 60, headline: '$60', transactions: [['Invented diner', '$60']],
    });
    // Amendment 3.3 item 3: the page carries no confirmation wording (nothing to confirm, unconfirmed, waiting or
    // unassigned explanations). The money and the row that carried the wording are asserted above (spent 60, $60 headline, the diner row).
    assert.doesNotMatch(html, /to confirm|unconfirmed|waiting for confirmation|unassigned/i, 'no confirmation wording on the page');
    assert.equal(s.category('restaurants').groupsToConfirm.length, 1);
    const unlinked = s.period.unlinkedRefunds;
    assert.equal(unlinked?.total, 25);
    assert.equal(unlinked.recon.length, 1);
    const [row] = unlinked.recon;
    assert.equal(row.amount, -25);
    assert.equal(row.includeReason, 'refund-unlinked');
    assert.ok(!row.categoryLabel && !row.categoryId && !row.bankDescription);
    assert.ok(!JSON.stringify(row).includes(BANK_TEXT));
    assert.ok(!s.period.householdBudget.find(row => row.otherSpending)?.recon?.some(row => row.amount === -25));
  }
  const positive = await read([purchase(35, { is_group_parent: true })]);
  assert.equal(positive.category('restaurants').spent, 35);
  assert.ok(!positive.period.unlinkedRefunds);
  const members = await read([
    purchase(35, { id: 880201, is_group_parent: true }),
    purchase(60, { id: 880202, group_parent_id: 880201 }),
    credit(25, { id: 880203, group_parent_id: 880201 }),
  ]);
  assert.equal(members.category('restaurants').spent, 35);
  assert.ok(!members.period.unlinkedRefunds);
  // Standalone refund, no group: ruling Dec 19 (standalone-refund names are not a fault; a refund
  // raises Surplus): the 25 credit nets against its category, 60 - 25 = 35, and is no longer carried as a separate
  // unlinked-refund line (counted once; conditional +25 on Surplus only in an over-budget period).
  const standalone = await read([purchase(60), credit(25)]);
  assert.equal(standalone.category('restaurants').spent, 35);
  assert.ok(!standalone.period.unlinkedRefunds);
  assert.ok(!(standalone.category('restaurants').groupsToConfirm || []).length);
  const split = await read([purchase(60), credit(25, { has_children: true })]);
  assert.equal(split.category('restaurants').spent, 35, 'legacy split behavior is unchanged');
  assert.ok(!split.period.unlinkedRefunds);
}
module.exports = { proveParentOnlyGroupCredit };
if (require.main === module) proveParentOnlyGroupCredit().then(
  () => console.log('PASS parent-only group credit'),
  error => { console.error(error); process.exitCode = 1; },
);
