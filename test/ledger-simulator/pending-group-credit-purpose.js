'use strict';

// #2457 (Dot's FINISH, #2307 7614230265). An unproved PENDING native group credit on a card must take the same unresolved-purpose path as the
// identical standalone pending credit: the card's purchase coverage is withheld and Available now, which depends on it, stays withheld. It
// applies no refund and releases no reserve. A bare group flag is not proof. Posted credits, proved group refunds and cards the credit is not
// on are unchanged. Invented observer-to-served; the only difference between each pair of worlds is the group flag on the one credit row.
const assert = require('node:assert/strict');
const { loadWithInventedIdentity } = require('../lib/invented-identity');
const Live = require('../../scripts/live-plan');
const { world, run } = loadWithInventedIdentity('card-coverage-aggregate-world');
const { loadStackPage } = require('../lib/budget-page-harness');

const CODE = 'coverage-payment-or-credit-purpose-unconfirmed';
const purchase = ['card', 80, null, 'purchase'];
const secondPurchase = ['card2', 40, null, 'purchase'];
// A refund-category credit (a merchant-style credit). `group` flips only the group flag (and the row id a group parent carries).
const credit = (account, { group = false, pending = false } = {}) => [account, -30, null, 'refund',
  { ...(pending ? { is_pending: true } : {}), ...(group ? { id: 880201, is_group_parent: true } : {}) }];
// A native group that proves its refund: a parent, the original purchase and the refund inside it.
const provedGroup = (pending = false) => [
  ['card', 50, null, 'purchase', { id: 991000, is_group_parent: true }],
  ['card', 80, null, 'purchase', { id: 991001, group_parent_id: 991000, ...(pending ? { is_pending: true } : {}) }],
  ['card', -30, null, 'refund', { id: 991002, group_parent_id: 991000, ...(pending ? { is_pending: true } : {}) }],
];

const view = s => ({
  status: s.coverage.status,
  codes: (s.coverage.issues || []).map(i => i.code).sort(),
  reservedCash: s.coverage.reservedCash,
  availableNow: s.period.fromTodayFunding.availableNow,
  toConfirm: (s.coverage.toConfirm || []).length,
});
const read = (rows, opts) => run(world(rows, opts));

async function proveGroupCreditPurpose() {
  // 0. Control: the purchase alone. Coverage ready, 80 reserved, Available now 325 (500 Bills - 80 - 70 other reserve - 25 minimum = 325).
  const base = view(read([purchase]));
  assert.deepEqual([base.status, base.reservedCash, base.availableNow], ['ready', 80, 325]);

  // 1. Pending: the standalone credit withholds (unchanged); the same row with only the group flag set must withhold identically.
  const standalonePending = view(read([purchase, credit('card', { pending: true })]));
  assert.equal(standalonePending.status, 'unavailable');
  assert.deepEqual(standalonePending.codes, [CODE]);
  assert.equal(standalonePending.availableNow, null);
  const groupPending = view(read([purchase, credit('card', { pending: true, group: true })]));
  assert.deepEqual(groupPending, standalonePending, 'flipping only the group flag changes nothing');

  // 2. Posted credits are unchanged: To confirm, not withheld, and the same with or without the flag; nothing is refunded (80 stays reserved).
  const standalonePosted = view(read([purchase, credit('card')]));
  const groupPosted = view(read([purchase, credit('card', { group: true })]));
  assert.deepEqual(groupPosted, standalonePosted);
  assert.deepEqual([groupPosted.status, groupPosted.reservedCash, groupPosted.availableNow, groupPosted.toConfirm], ['ready', 80, 325, 1]);

  // 3. A group that proves its refund keeps today's treatment (the proved refund applies), whether or not anything else is pending.
  const proved = view(read(provedGroup()));
  assert.equal(proved.status, 'ready');
  assert.deepEqual(proved.codes, [], 'a proved group refund is not an unresolved purpose');
  const beside = view(read([...provedGroup(), credit('card', { pending: true, group: true })]));
  assert.equal(beside.status, 'unavailable', 'an unproved pending group credit beside a proved refund still withholds');
  assert.ok(beside.codes.includes(CODE));

  // 3b. A legacy split credit (has_children, not a native ledger group) keeps today's treatment: it is not a group credit, and nothing here widens
  //     the rule to it. A pending native group credit is the only shape newly withheld.
  const pendingSplit = view(read([purchase, ['card', -30, null, 'refund', { is_pending: true, id: 880305, has_children: true }]]));
  assert.deepEqual([pendingSplit.status, pendingSplit.codes, pendingSplit.availableNow], ['ready', [], 325], 'a pending legacy split credit is unchanged');

  // 4. The credit is on one card; the other card has its own purchase. Same verdict flag-on or flag-off, and nothing is released for either.
  const two = { twoCards: true };
  const standaloneTwo = view(read([purchase, secondPurchase, credit('card2', { pending: true })], two));
  const groupTwo = view(read([purchase, secondPurchase, credit('card2', { pending: true, group: true })], two));
  assert.deepEqual(groupTwo, standaloneTwo, 'the second-card credit takes the identical path with the group flag');
  assert.equal(groupTwo.status, 'unavailable');
  assert.equal(groupTwo.reservedCash, null, 'no reserve is released');
  // A posted group credit on the second card leaves both cards' purchases reserved (80 + 40), exactly as the standalone credit does.
  const postedTwo = view(read([purchase, secondPurchase, credit('card2', { group: true })], two));
  assert.deepEqual(postedTwo, view(read([purchase, secondPurchase, credit('card2')], two)));
  assert.equal(postedTwo.reservedCash, 120);

  // 5. Served: the real Budget page reads the same withheld Available now for the group credit as for the standalone one.
  async function served(rows) {
    const observed = Live.fromObservation(world(rows));
    const page = await loadStackPage({ data: observed.data });
    assert.equal(page.status(), 'rendered');
    const advice = page.context().recommendation;
    const period = advice.payPeriodViews.find(p => p.role === 'active') || advice.payPeriodViews[0];
    return { coverage: advice.cardPurchaseCoverage && advice.cardPurchaseCoverage.status, availableNow: period.fromTodayFunding.availableNow };
  }
  const servedStandalone = await served([purchase, credit('card', { pending: true })]);
  const servedGroup = await served([purchase, credit('card', { pending: true, group: true })]);
  assert.deepEqual(servedGroup, servedStandalone, 'served: identical with only the group flag flipped');
  assert.equal(servedGroup.availableNow, null, 'served: Available now is withheld');
}

module.exports = { proveGroupCreditPurpose };
if (require.main === module) proveGroupCreditPurpose().then(() => console.log('PASS pending group credit takes the unresolved-purpose path'),
  error => { console.error(error); process.exitCode = 1; });
