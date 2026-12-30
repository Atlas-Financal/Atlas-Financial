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
// RE-POINT (#1706): a pending one comes from another store, because the purchase's own shop would say what the credit is.
const credit = (account, { group = false, pending = false } = {}) => [account, -30, null, 'refund',
  { ...(pending ? { is_pending: true, payee: 'Another Store', original_name: 'ANOTHER STORE' } : {}), ...(group ? { id: 880201, is_group_parent: true } : {}) }];
// A native group that proves its refund: a parent, the original purchase and the refund inside it.
const provedGroup = (pending = false) => [
  ['card', 50, null, 'purchase', { id: 991000, is_group_parent: true }],
  ['card', 80, null, 'purchase', { id: 991001, group_parent_id: 991000, ...(pending ? { is_pending: true } : {}) }],
  ['card', -30, null, 'refund', { id: 991002, group_parent_id: 991000, ...(pending ? { is_pending: true } : {}) }],
];
// 30 bought last period and paid (the 30 also covers the minimum of 25), 80 bought now, then 30 back: filed to Groceries, or proved in a group
// with the old purchase it belongs to.
const oldBought = ['card', 30, '2026-09-19', 'purchase'];
const oldPaid = [['bills', 30, '2026-09-20', 'cash', { payee: 'TFR-TO C/C', notes: 'card payment: Travel Visa ...9999' }], ['card', -30, '2026-09-20', 'credit']];
const oldGrouped = [
  ['card', 0, null, 'purchase', { id: 991000, is_group_parent: true }],
  ['card', 30, '2026-09-19', 'purchase', { id: 991001, group_parent_id: 991000 }],
  ['card', -30, null, 'refund', { id: 991002, group_parent_id: 991000 }],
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

  // 2. Posted credits: To confirm, not withheld, and nothing is released (80 stays reserved), with or without the flag. Filed to Groceries, the
  //    plain credit gives that row its 30 back at once: 500 - 80 - 100 - 25 = 295. While nothing proves which purchase it belongs to, that is the
  //    cautious figure (Amendment 3.3: low, never high). The bare flag applies no refund, so Groceries still counts 80: 500 - 80 - 70 - 25 = 325.
  const standalonePosted = view(read([purchase, credit('card')]));
  const groupPosted = view(read([purchase, credit('card', { group: true })]));
  assert.deepEqual({ ...groupPosted, availableNow: null }, { ...standalonePosted, availableNow: null });
  assert.equal(standalonePosted.availableNow, 295);
  assert.deepEqual([groupPosted.status, groupPosted.reservedCash, groupPosted.availableNow, groupPosted.toConfirm], ['ready', 80, 325, 1]);

  // 3. A group that proves its refund keeps today's treatment (the proved refund applies), whether or not anything else is pending.
  const proved = view(read(provedGroup()));
  assert.equal(proved.status, 'ready');
  assert.deepEqual(proved.codes, [], 'a proved group refund is not an unresolved purpose');
  assert.deepEqual([proved.reservedCash, proved.availableNow], [50, 325], 'grouped with this purchase: 500 - 50 - 100 - 25 = 325');
  //    The same credit can belong to an old purchase that is paid already. Then this period's 80 stays owed: 500 - 30 paid - 80 - 100 = 290,
  //    before and after the grouping. A figure that released the 30 early would say 320 and come too late here.
  const later = { asOf: '2026-10-04' };
  for (const [name, rows, left] of [
    ['before the credit: 500 - 30 - 80 - 70', [oldBought, ...oldPaid, purchase], 320],
    ['filed, not proved', [oldBought, ...oldPaid, purchase, credit('card')], 290],
    ['grouped with the old purchase', [...oldPaid, purchase, ...oldGrouped], 290],
  ]) {
    const seen = view(read(rows, later));
    assert.deepEqual([seen.status, seen.reservedCash, seen.availableNow], ['ready', 80, left], name);
  }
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
  // Left: 500 - 120 - 30 - 25 = 325 with the bare flag, 500 - 120 - 60 - 25 = 295 with the 30 back in Groceries.
  const standalonePostedTwo = view(read([purchase, secondPurchase, credit('card2')], two));
  assert.deepEqual({ ...postedTwo, availableNow: null }, { ...standalonePostedTwo, availableNow: null });
  assert.deepEqual([postedTwo.reservedCash, postedTwo.availableNow, standalonePostedTwo.availableNow], [120, 325, 295]);

  // 5. Served: the real Budget page reads the same withheld Available now for the group credit as for the standalone one.
  async function served(rows, opts) {
    const observed = Live.fromObservation(world(rows, opts));
    const page = await loadStackPage({ data: observed.data });
    assert.equal(page.status(), 'rendered');
    const advice = page.context().recommendation;
    const period = advice.payPeriodViews.find(p => p.role === 'active') || advice.payPeriodViews[0];
    return { coverage: advice.cardPurchaseCoverage && advice.cardPurchaseCoverage.status, availableNow: period.fromTodayFunding.availableNow,
      mark: page.blockHtml('cards').includes('Payday shortfall reported') };
  }
  const servedStandalone = await served([purchase, credit('card', { pending: true })]);
  const servedGroup = await served([purchase, credit('card', { pending: true, group: true })]);
  assert.deepEqual(servedGroup, servedStandalone, 'served: identical with only the group flag flipped');
  assert.equal(servedGroup.availableNow, null, 'served: Available now is withheld');

  // 6. Served: the mark "Payday shortfall reported". With 190 on Bills the filed credit asks for 80 + 100 + 25 = 205, 15 short: the mark is
  //    early while nothing is proved. Grouped with its purchase it asks for 50 + 100 + 25 = 175, and the mark goes. Beside an old purchase that
  //    is paid already, 170 are left on Bills for 80 + 100: 10 short, and the mark is right before and after the grouping.
  const onBills = (cash, opts = {}) => ({ ...opts, edit: x => { x.payload.accounts[0].balance = cash; } });
  for (const [name, rows, opts, mark] of [
    ['filed, not proved', [purchase, credit('card')], onBills(190), true],
    ['grouped with this purchase', provedGroup(), onBills(190), false],
    ['old purchase, filed', [oldBought, ...oldPaid, purchase, credit('card')], onBills(170, later), true],
    ['old purchase, grouped', [...oldPaid, purchase, ...oldGrouped], onBills(170, later), true],
  ]) assert.equal((await served(rows, opts)).mark, mark, 'served: the shortfall mark, ' + name);
}

module.exports = { proveGroupCreditPurpose };
if (require.main === module) proveGroupCreditPurpose().then(() => console.log('PASS pending group credit takes the unresolved-purpose path'),
  error => { console.error(error); process.exitCode = 1; });
