'use strict';

// #2460 (Dot's FINISH, #2307 7614239630): an eligible native group credit that the group proof already calls unmatched is disclosed
// exactly once in the existing unmatched detail when its category is blank, unknown or uncategorized. No category is guessed, and
// nothing is counted: spend, Other spending, the card reserve and Available now are identical with and without the credit.
// Invented observer -> served Budget witness. Hand arithmetic: one 60.00 purchase, one 25.00 credit, so the unmatched total is 25.00.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const { loadRefundPeriod } = require('../lib/stack-refund-period');

const BANK_TEXT = 'INVENTED CREDIT DESCRIPTION 5721';
const purchase = (amount, raw = {}) => H.lm({ date: '2026-10-10', amount, category: 'Restaurants', payee: 'Invented diner', account: 'chequing-a', raw });
const credit = (amount, category, raw = {}) => H.lm({ date: '2026-10-12', amount: -amount, category, payee: '', account: 'chequing-a',
  raw: { original_name: BANK_TEXT, ...raw } });
async function read(rows) {
  const w = H.baseWorld();
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }), ...rows];
  H.resetCaptures();
  const r = H.dataOf(w);
  assert.equal(r.error, null);
  return { ...await loadRefundPeriod(r.data), packet: r.packet };
}
const figures = s => ({
  restaurants: s.category('restaurants').spent,
  other: s.period.householdBudget.find(row => row.otherSpending || row.id === 'other-spending')?.spent ?? null,
  available: s.period.fromTodayFunding?.availableNow ?? null,
  budget: s.period.householdBudget.map(row => [row.id, row.spent, row.hold]),
  unlinkedCount: s.period.unlinkedRefunds ? s.period.unlinkedRefunds.recon.length : 0,
});
const listed = (s, name) => {
  const unlinked = s.period.unlinkedRefunds;
  assert.equal(unlinked?.total, 25, name + ': the credit is disclosed once, at its own amount');
  assert.equal(unlinked.recon.length, 1, name + ': exactly one row');
  const [row] = unlinked.recon;
  assert.equal(row.amount, -25, name);
  assert.equal(row.includeReason, 'refund-unlinked', name + ': the existing unmatched reason');
  assert.ok(!row.categoryLabel && !row.categoryId && !row.bankDescription, name + ': no category guessed, no source text');
  assert.ok(!JSON.stringify(row).includes(BANK_TEXT), name + ': no raw text');
};

async function proveUnmatchedGroupCreditBlankCategory() {
  const control = figures(await read([purchase(60)]));
  assert.equal(control.restaurants, 60);
  assert.equal(control.unlinkedCount, 0);
  const flags = [{ id: 880301, is_group_parent: true }, { id: 880301, is_group: true },
    { id: 880301, is_group_parent: true, children: [{ id: 880302, group_parent_id: 880301 }] }];
  for (const [label, category] of [['blank', ''], ['no category', null], ['Uncategorized', 'Uncategorized'], ['unknown category', 'Invented Unknown Category']]) {
    for (const raw of flags) {
      const name = label + ' / ' + Object.keys(raw).filter(k => k !== 'id').join('+');
      const s = await read([purchase(60), credit(25, category, raw)]);
      assert.equal(s.packet.transactionCoverage, 'complete', name);
      listed(s, name);
      const got = figures(s);
      assert.equal(JSON.stringify({ ...got, unlinkedCount: 0 }), JSON.stringify({ ...control, unlinkedCount: 0 }), name + ': spend, Other, hold and Available now are unchanged');
      assert.equal((s.category('restaurants').groupsToConfirm || []).length, 0, name + ': no category row is invented');
    }
  }
  // A known-category unmatched native group credit still appears exactly once, as before.
  for (const raw of flags.slice(0, 2)) {
    const s = await read([purchase(60), credit(25, 'Restaurants', raw)]);
    listed(s, 'named category');
    assert.equal(s.category('restaurants').groupsToConfirm.length, 1, 'named category: its existing To confirm group is unchanged');
  }
  // Not eligible: a standalone credit (no native group), a pending group credit, a legacy split parent.
  const standalone = await read([purchase(60), credit(25, '')]);
  assert.ok(!standalone.period.unlinkedRefunds, 'a standalone blank-category credit (no native group) is not listed through this path');
  const pending = await read([purchase(60), credit(25, '', { id: 880401, is_group_parent: true, is_pending: true, status: 'pending' })]);
  assert.ok(!pending.period.unlinkedRefunds, 'a pending group credit is never listed as an unmatched refund');
  const legacy = await read([purchase(60), credit(25, '', { has_children: true })]);
  assert.ok(!legacy.period.unlinkedRefunds, 'a legacy split parent keeps its existing reading');
  // Scope pin: this path discloses only a credit whose category is blank, unknown or uncategorized. A group credit in a category the
  // budget names but cannot confirm for a refund (Fuel here) keeps its existing reading and is not widened by this change.
  const unconfirmed = await read([purchase(60), credit(25, 'Fuel', { id: 880703, is_group_parent: true })]);
  assert.ok(!unconfirmed.period.unlinkedRefunds, 'a named category the budget cannot confirm is outside this path');
  // Not eligible: a credit that is not in the household currency is not listed through this path.
  const foreign = await read([purchase(60), credit(25, '', { id: 880702, is_group_parent: true, currency: 'usd' })]);
  assert.ok(!foreign.period.unlinkedRefunds, 'a group credit outside the household currency is not listed');
  // Proved members and the positive net are untouched.
  const members = await read([
    purchase(35, { id: 880501, is_group_parent: true }),
    purchase(60, { id: 880502, group_parent_id: 880501 }),
    credit(25, 'Restaurants', { id: 880503, group_parent_id: 880501 }),
  ]);
  assert.equal(members.category('restaurants').spent, 35, 'proved members still net once under the cap');
  assert.ok(!members.period.unlinkedRefunds, 'a proved matched portion is not listed as unmatched');
  const positive = await read([purchase(35, { is_group_parent: true })]);
  assert.equal(positive.category('restaurants').spent, 35);
  assert.ok(!positive.period.unlinkedRefunds);
}

module.exports = { proveUnmatchedGroupCreditBlankCategory };

if (require.main === module) proveUnmatchedGroupCreditBlankCategory().then(
  () => console.log('PASS #2460 an unmatched group credit with no category is disclosed once'),
  error => { console.error(error); process.exitCode = 1; },
);
