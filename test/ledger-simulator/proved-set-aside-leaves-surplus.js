'use strict';

// #1877 (OD-024: "it nets to zero"; Dot's FINISH, #2307 7546212250): an outside receipt that Lunch Money itself
// groups with the Bills-side leg of a proved, posted Bills-to-Savings transfer is a set-aside. The group is the link;
// equal cents only validate it. The receipt stays listed as Other Income, the two legs stay one internal movement, the
// set-aside comes off the planned close and Surplus once, and the Bills ending balance comes from its own cash evidence.
// Rule 17 (Grok Bot 7347526110; LEAD 15 7347564605): only a Lunch Money group or link counts; amount and timing alone
// never link a receipt to a transfer; no new marker, no bank-reference path (the observer carries no such field).
//
// Read through the observer, Forecast and the served Stack page; every figure is read from the published view, never
// recomputed here. Expected values are hand-written from the invented amounts (receipt 125 = 12,500 cents):
//   - receipt only                                  planned +125, Surplus +125, Bills end +125
//   - receipt + proved pair, no group (negative)    planned +125, Surplus +125, Bills end at control
//   - receipt + complete group with the pair's leg  planned 0,    Surplus 0,    Bills end at control   (positive)
//   - controls, each exactly as before the change: incomplete group (no parent row), no savings counterpart, a pair
//     into another cash account, a group of different cents, a group with a third row, an unrelated smaller pair.
//   - pair only                                     planned 0,    Surplus 0,    Bills end -125
// Invented data only.
const assert = require('node:assert/strict');
const { world } = require('./household');
const { observation, publish } = require('./replay');
const { loadStackPage } = require('../lib/budget-page-harness');

const DAY = 7, RECEIPT = 920001, BILLS_LEG = 930002, DEST_LEG = 930003, GROUP = 940001, EXTRA = 920009;
const receipt = (cents, raw, id = RECEIPT, when = DAY) => ({ id, when, sync: DAY, key: 'bills', cents: -cents, label: 'Income',
  payee: 'Invented tenant rent', ...(raw ? { raw } : {}) });
const legs = (cents, rawBills, to = 'pool', when = DAY) => [
  { id: BILLS_LEG, when, sync: DAY, key: 'bills', cents, pending: false, label: 'Transfer', payee: 'AB101 TFR-TO ACCT', ...(rawBills ? { raw: rawBills } : {}) },
  { id: DEST_LEG, when: DAY, sync: DAY, key: to, cents: -cents, pending: false, label: 'Transfer', payee: 'AB101 TFR-FR ACCT' },
];
const parent = (ids, net = 0, roster = ids) => ({ id: GROUP, when: DAY, sync: DAY, key: 'bills', cents: net, parent: true, label: 'Transfer',
  payee: 'Invented group parent', raw: { is_group_parent: true, ...(roster ? { children: roster.map(id => ({ id })) } : {}) } });
const inGroup = { group_parent_id: GROUP };

async function read(rows, at = DAY) {
  const events = [{ start: DAY, rows, entries: rows.filter(r => !r.parent).map(r => ({ key: r.key, day: DAY, cents: r.cents, id: r.id })) }];
  const reading = await observation(73, at, events, undefined, world(73, at, events));
  assert.ok(reading.qualified, 'the invented observation qualifies');
  const { view } = publish(reading, null);
  const a = view.amounts;
  // The served Stack page: the same figure the owner reads, printed on the Budget waterfall.
  const page = await loadStackPage({ data: reading.data });
  assert.equal(page.status(), 'rendered');
  const active = page.context().recommendation.payPeriodViews.find(v => v.role === 'active');
  const printed = page.blockHtml('waterfall').match(/data-source="stackSummary\.surplus\.amount">([^<]*)</)?.[1] ?? null;
  const past = Array.from(page.context().recommendation.payPeriodViews).filter(v => v.role !== 'active' && v.stackSummary)
    .map(v => JSON.stringify(v.stackSummary.surplus));
  return { past, planned: a.bad, surplus: a.surplus, billsEnd: a.billsEnd, listed: (view.incomeRows || []).length,
    issues: (view.tileIssues || []).join(','), stack: active.stackSummary.surplus.amount, printed };
}
const away = (x, c) => ({ planned: x.planned - c.planned, surplus: x.surplus - c.surplus,
  billsEnd: x.billsEnd == null ? null : x.billsEnd - c.billsEnd });

async function proveSetAsideLeavesSurplus() {
  const control = await read([]);
  assert.equal(control.issues, '', 'the control has no tile issue');
  assert.match(control.printed, /\$/, 'the Stack waterfall prints the control Surplus');

  const only = await read([receipt(12500)]);
  assert.deepEqual(away(only, control), { planned: 12500, surplus: 12500, billsEnd: 12500 }, 'a receipt alone raises all three');

  const unlinked = await read([receipt(12500), ...legs(12500)]);
  assert.deepEqual(away(unlinked, control), { planned: 12500, surplus: 12500, billsEnd: 0 },
    'negative: a proved pair beside a receipt with no group does not remove the receipt (amount and timing never link)');
  assert.equal(unlinked.issues, '');
  assert.notEqual(unlinked.printed, control.printed, 'negative: the Stack still prints the raised Surplus');

  const linked = await read([parent([RECEIPT, BILLS_LEG]), receipt(12500, inGroup), ...legs(12500, inGroup)]);
  assert.deepEqual(away(linked, control), { planned: 0, surplus: 0, billsEnd: 0 },
    'positive: the receipt and the pair’s Bills leg in one complete group return planned close, Surplus and the Bills end to the control');
  assert.equal(linked.issues, '', 'the grouped Bills leg still proves its pair by the TFR reference: no unpaired-transfer withhold');
  assert.equal(linked.listed, 1, 'the receipt stays listed as Other Income');
  assert.equal(linked.stack, control.stack, 'positive: the served Stack Surplus is the control');
  assert.equal(linked.printed, control.printed, 'positive: the Stack waterfall prints the control Surplus');

  // Not the set-aside shape: each stays exactly as the negative or as before the change, never a guessed link.
  const incomplete = await read([receipt(12500, inGroup), ...legs(12500, inGroup)]);
  assert.equal(incomplete.planned - control.planned, 12500, 'a group read without its parent row is incomplete and proves nothing');
  assert.equal(incomplete.surplus - control.surplus, 12500);
  assert.equal(incomplete.issues, 'unpaired-bills-transfer');

  const orphan = await read([parent([RECEIPT, BILLS_LEG]), receipt(12500, inGroup), legs(12500, inGroup)[0]]);
  assert.equal(orphan.planned - control.planned, 12500, 'a grouped leg with no savings counterpart is not a proved transfer');
  assert.equal(orphan.surplus - control.surplus, 12500);

  const elsewhere = await read([parent([RECEIPT, BILLS_LEG]), receipt(12500, inGroup), ...legs(12500, inGroup, 'weekly')]);
  assert.equal(elsewhere.planned - control.planned, 12500, 'a pair into another cash account is not a Bills-to-Savings set-aside');
  assert.equal(elsewhere.surplus - control.surplus, 12500);

  const mismatch = await read([parent([RECEIPT, BILLS_LEG], 8000 - 12500), receipt(12500, inGroup), ...legs(8000, inGroup)]);
  assert.equal(mismatch.planned - control.planned, 12500, 'a group of different cents is not a set-aside');
  assert.equal(mismatch.surplus - control.surplus, 12500);

  const crowded = await read([parent([RECEIPT, BILLS_LEG, EXTRA], -1000), receipt(12500, inGroup), receipt(1000, inGroup, EXTRA),
    ...legs(12500, inGroup)]);
  assert.equal(crowded.planned - control.planned, 13500, 'a group with a third row is not a set-aside (the extra receipt still counts)');

  // The parent's own child roster must agree with the two rows read; its absence or a disagreement proves nothing.
  const noRoster = await read([parent([RECEIPT, BILLS_LEG], 0, null), receipt(12500, inGroup), ...legs(12500, inGroup)]);
  assert.equal(noRoster.planned - control.planned, 12500, 'a parent with no child roster does not establish the group');
  assert.equal(noRoster.surplus - control.surplus, 12500);
  const wrongRoster = await read([parent([RECEIPT, BILLS_LEG], 0, [RECEIPT, 950001]), receipt(12500, inGroup), ...legs(12500, inGroup)]);
  assert.equal(wrongRoster.planned - control.planned, 12500, 'a roster that names a different row does not establish the group');
  assert.equal(wrongRoster.surplus - control.surplus, 12500);
  // Scope: a leg dated after the as-of date, or a receipt in an earlier pay period, is outside the selected period.
  const laterLeg = await read([parent([RECEIPT, BILLS_LEG]), receipt(12500, inGroup), ...legs(12500, inGroup, 'pool', DAY + 3)]);
  assert.equal(laterLeg.planned - control.planned, 12500, 'a leg dated after the as-of date is not in scope');
  assert.equal(laterLeg.surplus - control.surplus, 12500);
  const earlier = await read([parent([RECEIPT, BILLS_LEG]), receipt(12500, inGroup, RECEIPT, DAY - 20), ...legs(12500, inGroup)]);
  assert.equal(earlier.planned - control.planned, 0, 'a receipt from an earlier pay period is not this period’s income and is not set aside here');
  assert.equal(earlier.surplus - control.surplus, 0);

  const unrelated = await read([receipt(12500), ...legs(8000)]);
  assert.deepEqual(away(unrelated, control), { planned: 12500, surplus: 12500, billsEnd: 4500 }, 'an unrelated smaller pair clears nothing');

  const pairOnly = await read(legs(12500));
  assert.deepEqual(away(pairOnly, control), { planned: 0, surplus: 0, billsEnd: -12500 }, 'a pair alone moves neither figure');

  // Existing closed periods: read two weeks later, the receipt and its group sit in the previous (closed) period. The
  // active period is the control, and every past period publishes the same Surplus it did before (unavailable, never
  // rewritten by the set-aside); only the group's own proof differs from the ungrouped negative.
  const later = await read([], 21);
  const closedLinked = await read([parent([RECEIPT, BILLS_LEG]), receipt(12500, inGroup), ...legs(12500, inGroup)], 21);
  assert.equal(closedLinked.stack, later.stack, 'a closed-period set-aside leaves the active Surplus at the control');
  assert.deepEqual(closedLinked.past, later.past, 'closed periods publish the Surplus they published before');
}

module.exports = { proveSetAsideLeavesSurplus };
if (require.main === module) proveSetAsideLeavesSurplus().then(() => console.log('PASS a grouped set-aside leaves Surplus and the planned close (#1877)'), error => {
  console.error(error);
  process.exitCode = 1;
});
