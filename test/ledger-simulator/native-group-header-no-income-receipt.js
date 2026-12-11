'use strict';

// #2461 (Dot's FINISH, #2307 7614230579; Grok Bot notice by the lead before merge). A native Lunch Money group header (the parent row of
// a transaction group) cannot itself prove that income arrived: not when it is the only credit matching a scheduled benefit's account,
// amount and posting window, not when it carries income metadata, and not for a planned one-off income row. A genuine member of the group
// (a non-group row) still qualifies through the existing receipt rules, counted once. Invented household from test/acceptance/harness.js,
// through the real observer, Live.fromObservation and Forecast.recommend. Observation 2026-10-16 (a Friday); the benefit is due Saturday
// 2026-10-17 and posts the Friday before it (the existing rule); the one-off is planned for 2026-10-20. The same-date settlement path needs cash-inclusion proof the harness does not carry, so test/test-native-group-header-no-income-receipt.js
// covers it directly. Every expected state is worked by hand: received means the planned row is settled and counted once, arriving means it is
// still expected.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const Live = require('../../scripts/live-plan');
const Forecast = require('../../public/forecast');

const BENEFIT = 219.45;
const ONE_OFF = 175;
const INCOME_CATEGORY = 108;

function read(stream, build, { identity = false } = {}) {
  const w = H.baseWorld('2026-10-16');
  if (identity) w.identityRules = w.identityRules.concat([{ eventId: stream.id, payeePattern: 'Invented benefit payer', atlasAccountId: 'chequing-b', direction: 'credit' }]);
  w.income = w.income.concat([stream]);
  w.transactions = [H.lm({ id: 659999, date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })];
  H.productionOpening(w);
  const credit = (id, amount, extra) => ({ ...H.lm({ id, date: '2026-10-16', amount: -amount, category: 'Uncategorised', account: 'chequing-b', payee: 'Invented payer' }), ...extra });
  const header = (id, amount, children = [], extra) => ({ ...credit(id, amount, extra), is_group_parent: true,
    children: children.map(kid => ({ id: kid, plaid_account_id: 9002, group_parent_id: id })) });
  const member = (id, amount, parent) => credit(id, amount, { group_parent_id: parent });
  const payload = H.rawPayload(w);
  payload.transactions.push(...build({ credit, header, member }));
  const out = Live.fromObservation({ data: H.canonicalOf(w, H.planOf(w)), payload, accountMap: H.accountMapOf(w), identity: H.identityOf(w) });
  assert.equal(out.error, undefined, 'the invented observation qualifies');
  const advice = Forecast.recommend(out.data.plan, Forecast.budgetAsOf(out.data), Forecast.budgetRecommendInputs(out.data, {}));
  const period = advice.defaultView.calendarPeriods.find(p => p.id === 'this-pay-period');
  const rows = (period.income || []).filter(r => r.id === stream.id);
  const items = (period.otherIncome && period.otherIncome.items) || [];
  const planned = items.find(r => r.id === stream.id);
  return { rows, planned, total: period.incomeTotal };
}

async function proveNativeGroupHeaderNoIncomeReceipt() {
  const benefit = { id: 'childBenefit', label: 'Child benefit', frequency: 'monthly', day: 17, amount: BENEFIT, confidence: 'confirmed' };
  const isReceived = r => r.status === 'received' && r.settlement === 'represented';
  // Scheduled benefit.
  const solo = read(benefit, ({ credit }) => [credit(7101, BENEFIT)]);
  assert.equal(solo.rows.length, 1);
  assert.ok(isReceived(solo.rows[0]), 'control: a standalone exact credit settles the benefit, once');
  for (const [label, build] of [
    ['a parent-only header', ({ header }) => [header(7001, BENEFIT)]],
    ['a header carrying income metadata', ({ header }) => [header(7001, BENEFIT, [], { category_id: INCOME_CATEGORY })]],
    ['a header carrying only child references', ({ header }) => [header(7001, BENEFIT, [7999])]],
  ]) {
    const got = read(benefit, build);
    assert.equal(got.rows.length, 1, label + ': one benefit row');
    assert.equal(got.rows[0].status, 'arriving', label + ' cannot mark the benefit received');
    assert.notEqual(got.rows[0].settlement, 'represented', label + ' represents nothing');
  }
  // Identity path: the observer's identity rule links the credit to the occurrence (payee 'Invented benefit payer').
  const linked = (id, extra) => ({ payee: 'Invented benefit payer', original_name: 'INVENTED BENEFIT PAYER', ...extra, id });
  const idSolo = read(benefit, ({ credit }) => [credit(7301, BENEFIT, linked(7301))], { identity: true });
  assert.ok(isReceived(idSolo.rows[0]), 'control: an identity-linked standalone credit settles the benefit');
  const idHeader = read(benefit, ({ header }) => [header(7003, BENEFIT, [], linked(7003))], { identity: true });
  assert.equal(idHeader.rows[0].status, 'arriving', 'an identity-linked native header cannot mark the benefit received');
  assert.notEqual(idHeader.rows[0].settlement, 'represented');
  // A legacy split parent (has_children alone, no group fields) is not a native header: read exactly as it was before this change.
  const legacy = read(benefit, ({ credit }) => [credit(7401, BENEFIT, { has_children: true })]);
  assert.deepEqual([legacy.rows[0].status, legacy.rows[0].settlement], [solo.rows[0].status, solo.rows[0].settlement],
    'a legacy parent-only split is unchanged by the native-header rule');
  const withMember = read(benefit, ({ header, member }) => [header(7001, BENEFIT, [7101]), member(7101, BENEFIT, 7001)]);
  assert.equal(withMember.rows.length, 1);
  assert.ok(isReceived(withMember.rows[0]), 'a genuine member credit still settles the benefit, once');
  assert.equal(withMember.total, solo.total, 'header plus member counts once: the same total as the standalone credit');

  // One-off planned income (an Other-income row of a 'once' stream).
  const oneOff = date => ({ id: 'planned-refund', label: 'Planned refund', frequency: 'once', date, amount: ONE_OFF, confidence: 'estimated', incomeClass: 'other' });
  const soloOne = read(oneOff('2026-10-20'), ({ credit }) => [credit(7201, ONE_OFF)]);
  assert.equal(soloOne.planned.status, 'received');
  assert.equal(soloOne.planned.reconciledFrom, 'unique-exact-amount-credit', 'control: a standalone unflagged exact credit settles the one-off');
  const bare = read(oneOff('2026-10-20'), ({ header }) => [header(7002, ONE_OFF)]);
  assert.equal(bare.planned.status, 'arriving', 'a parent-only header cannot settle the one-off');
  assert.equal(bare.planned.reconciledFrom ?? null, null);
  const memberOne = read(oneOff('2026-10-20'), ({ header, member }) => [header(7002, ONE_OFF, [7102]), member(7102, ONE_OFF, 7002)]);
  assert.equal(memberOne.planned.status, 'received', 'a genuine member credit still settles the one-off');
  assert.equal(memberOne.planned.reconciledFrom, 'unique-exact-amount-credit');
  assert.equal(memberOne.total, soloOne.total, 'header plus member counts once');
}

module.exports = { proveNativeGroupHeaderNoIncomeReceipt };

if (require.main === module) {
  proveNativeGroupHeaderNoIncomeReceipt().then(() => console.log('PASS simulator native group header no income receipt'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
