'use strict';

// #2371. Use native group membership from the observer, not an amount,
// category or a parent-only flag as proof of the original purchase.
const assert = require('node:assert/strict');
const { loadStackPage } = require('../lib/budget-page-harness');

const OTHER = ['card', 18, '2026-09-18', 'purchase', { id: 7000 }];
const IDENTITY = { rules: [], billPaymentPayees: [] };
const SECOND_CARD = ['card2', 30, '2026-09-19', 'purchase', { id: 7100 }];
const original = (account = 'card', extra = {}) =>
  [account, 40, '2026-09-19', 'purchase', { id: 7002, group_parent_id: 7001, ...extra }];
const refund = (amount, id = 7003, extra = {}) =>
  ['card', -amount, '2026-09-20', 'refund', { id, group_parent_id: 7001, ...extra }];

function fixture() {
  const identity = require.resolve('../../docs/connectivity/transaction-identity.json');
  const backfill = require.resolve('../fixtures/card-backfill-data');
  const aggregate = require.resolve('../fixtures/card-coverage-aggregate-world');
  const modules = [identity, backfill, aggregate];
  const prior = modules.map(id => require.cache[id]);
  require.cache[identity] = { id: identity, loaded: true, exports: IDENTITY };
  try { return require(aggregate); }
  finally {
    modules.forEach((id, i) => { if (prior[i]) require.cache[id] = prior[i]; else delete require.cache[id]; });
  }
}
const { world, run } = fixture();

function read(members, { outside = [OTHER, SECOND_CARD], asOf, minimumDate } = {}) {
  return run(world([...outside, ...members], {
    twoCards: true, asOf, minimumDate, identity: IDENTITY,
    edit(candidate) {
      const rows = candidate.payload.transactions;
      const children = rows.filter(row => row.group_parent_id === 7001);
      rows.push({ id: 7001, date: '2026-09-19', amount: children.reduce((sum, row) => sum + row.amount, 0),
        is_group_parent: true, is_pending: false, status: 'reviewed', payee: 'Invented group',
        currency: 'cad', category_name: 'Groceries',
        children: children.map(row => ({ id: row.id, account_id: row.account_id, group_parent_id: 7001 })) });
    },
  }));
}

async function proveCardGroupedRefundOriginal() {
  for (const [name, members, expected] of [
    ['capped, never reaches the older same-card purchase', [original(), refund(50)], [18, 30, 0]],
    ['a smaller refund still applies to the linked purchase, not the oldest', [original(), refund(10)], [18, 30, 30]],
    ['several refunds share one cap', [refund(25, 7004), original(), refund(25)], [18, 30, 0]],
    ['an original from another account proves nothing', [original('card2'), refund(25)], [18, 30, 40]],
    ['a pending original proves nothing', [original('card', { is_pending: true }), refund(25)], [18, 30, 40]],
    ['an original in another currency proves nothing', [original('card', { currency: 'usd' }), refund(25)], null],
    ['a parent with refund but no original proves nothing', [refund(25)], [18, 30]],
  ]) {
    const state = read(members);
    const remaining = state.coverage.purchases.slice().sort((a, b) => a.amount - b.amount).map(row => row.remaining);
    if (expected) {
      assert.equal(state.coverage.status, 'ready', name);
      assert.deepEqual(remaining, expected, name);
      assert.equal(state.coverage.reservedCash, expected.reduce((sum, cents) => sum + cents, 0), name);
    } else {
      assert.equal(state.coverage.status, 'unavailable', 'the existing foreign-currency guard remains');
      assert.ok(state.coverage.purchases.every(row => !row.refunded), name);
    }
    assert.equal(state.coverage.payments.length, 0, 'the isolated credit never becomes payment');
  }
  // A later refund of an already settled original takes nothing from a
  // different period's purchase and does not rewrite the closed allocations.
  const covered = read([original(), ['card', -25, '2026-10-03', 'refund', { id: 7003, group_parent_id: 7001 }]], {
    asOf: '2026-10-03', minimumDate: '2026-09-26',
    outside: [
      ['card', 18, '2026-10-02', 'purchase', { id: 7000 }],
      ['bills', 65, '2026-09-28', 'cash', { id: 7100, payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C',
        category_name: 'Transfer', notes: 'card payment: Travel Visa' }],
      ['card', -65, '2026-09-28', 'credit', { id: 7101, payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU',
        category_name: 'Transfer' }],
    ],
  }).coverage;
  assert.equal(covered.status, 'ready');
  assert.deepEqual(covered.purchases.map(row => [row.covered, row.refunded, row.remaining]), [[40, 0, 0], [0, 0, 18]]);
  assert.deepEqual(covered.periods.map(row => [row.minimumCovered, row.refunds, row.uncoveredCarried]), [[25, 0, 0], [0, 0, 18]]);
  assert.equal(covered.reservedCash, 18);
  // Unlike the fully paid control, some of this original is left to match.
  // The refund is below the original's face amount but above its unpaid part.
  const partiallyPaid = read([original(), ['card', -32, '2026-10-03', 'refund', { id: 7003, group_parent_id: 7001 }]], {
    asOf: '2026-10-03', minimumDate: '2026-09-26',
    outside: [
      ['card', 18, '2026-10-02', 'purchase', { id: 7000 }],
      SECOND_CARD,
      ['bills', 40, '2026-09-28', 'cash', { id: 7110, payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C',
        category_name: 'Transfer', notes: 'card payment: Travel Visa' }],
      ['card', -40, '2026-09-28', 'credit', { id: 7111, payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU',
        category_name: 'Transfer' }],
    ],
  });
  const partialPage = await loadStackPage({ data: partiallyPaid.observed.data });
  assert.equal(partialPage.status(), 'rendered');
  const partialPublished = partialPage.context().recommendation;
  const partialCoverage = partialPublished.cardPurchaseCoverage;
  const partialRows = partialCoverage.purchases.slice().sort((a, b) => a.amount - b.amount);
  assert.deepEqual(Array.from(partialRows, row => [row.covered, row.refunded, row.remaining]),
    // RE-POINT: rule 3.8 one hold per card = the larger of purchases to pay back and the minimum, never both: the 40 payment is applied to the purchases, so the original is paid in full
    // and a later refund of it takes nothing (as the fully paid control above). Pinned [15, 25, 0] (a separate 25 minimum slice, refund 25 on the unpaid part) before.
    [[0, 0, 18], [0, 0, 30], [40, 0, 0]], 'the original is paid in full by the payment, so the later refund applies nothing');
  assert.equal(partialCoverage.periods.find(row => row.start === '2026-10-02' && row.purchases === 18).refunds, 0,
    'the period counts what was applied, not the full grouped credit');
  assert.equal(partialCoverage.reservedCash, 48);
  const partialView = partialPublished.payPeriodViews.find(row => row.start === partialPage.selectedKey());
  assert.equal(partialView.stackSummary.credit.lines.find(row => row.id === 'mbna').balance.amount, 30);

  // Partly paid (hand): a payment of only 15 on Sep 28 covers 15 of the 40 original; 25 of it is still unpaid. The grouped refund of 32
  // (below the face amount, above the unpaid part) applies only to that unpaid 25, so the rows read [covered, refunded, remaining]:
  // 18 purchase [0,0,18], 30 purchase [0,0,30], original [15,25,0]; the period counts the applied 25 (not 32), and the card holds
  // 18 + 30 = 48. The fully paid control above (payment 40) takes nothing.
  const partly = read([original(), ['card', -32, '2026-10-03', 'refund', { id: 7003, group_parent_id: 7001 }]], {
    asOf: '2026-10-03', minimumDate: '2026-09-26',
    outside: [
      ['card', 18, '2026-10-02', 'purchase', { id: 7000 }],
      SECOND_CARD,
      ['bills', 15, '2026-09-28', 'cash', { id: 7120, payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C',
        category_name: 'Transfer', notes: 'card payment: Travel Visa' }],
      ['card', -15, '2026-09-28', 'credit', { id: 7121, payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU',
        category_name: 'Transfer' }],
    ],
  });
  const partlyPage = await loadStackPage({ data: partly.observed.data });
  assert.equal(partlyPage.status(), 'rendered');
  const partlyCoverage = partlyPage.context().recommendation.cardPurchaseCoverage;
  assert.deepEqual(Array.from(partlyCoverage.purchases.slice().sort((a, b) => a.amount - b.amount), row => [row.covered, row.refunded, row.remaining]),
    [[0, 0, 18], [0, 0, 30], [15, 25, 0]], 'a payment of 15 leaves 25 of the original unpaid, and the refund applies to exactly that 25');
  assert.equal(partlyCoverage.periods.find(row => row.start === '2026-10-02' && row.purchases === 18).refunds, 25,
    'the period counts the 25 applied, not the full grouped credit of 32');
  assert.equal(partlyCoverage.reservedCash, 48);
  const partlyView = partlyPage.context().recommendation.payPeriodViews.find(row => row.start === partlyPage.selectedKey());
  assert.equal(partlyView.stackSummary.credit.lines.find(row => row.id === 'mbna').balance.amount, 30);

  // Both debits are separate eligible posted originals in the same native
  // group: a single bound cannot be proved, so neither receives the refund.
  const ambiguous = read([original(), ['card', 11, '2026-09-19', 'purchase', { id: 7004, group_parent_id: 7001 }], refund(25)]);
  const ambiguousPage = await loadStackPage({ data: ambiguous.observed.data });
  assert.equal(ambiguousPage.status(), 'rendered');
  const ambiguousPublished = ambiguousPage.context().recommendation;
  const ambiguousCoverage = ambiguousPublished.cardPurchaseCoverage;
  const ambiguousRows = ambiguousCoverage.purchases.slice().sort((a, b) => a.amount - b.amount);
  assert.deepEqual(Array.from(ambiguousRows, row => [row.refunded, row.remaining]),
    [[0, 11], [0, 18], [0, 30], [0, 40]], 'neither eligible original nor an unrelated purchase is released');
  assert.equal(ambiguousCoverage.reservedCash, 99);
  assert.equal(ambiguousCoverage.payments.length, 0);
  const ambiguousView = ambiguousPublished.payPeriodViews.find(row => row.start === ambiguousPage.selectedKey());
  assert.equal(ambiguousView.stackSummary.credit.lines.find(row => row.id === 'mbna').balance.amount, 30);
  const ambiguousSheet = ambiguousPage.sandbox.StackSheet.html(ambiguousPage.context(), 'budget:groceries')
    .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  // RE-POINT: 3.3 decision 3 no confirmation wording on the page: the sheet prints no group status. Pinned the "To confirm" line before.
  assert.doesNotMatch(ambiguousSheet, /To confirm|Transaction group/);
  // RE-POINT (#1706): which of the two came back is open, but 25 did, off the same line: 18 + 30 + 40 + 11 - 25 = 74. The card still owes all 99.
  assert.match(ambiguousSheet, /Groceries \$74 \/ \$150/);

  // User-facing path: the observer's normalized observation is served to the
  // real Stack scripts, which must retain the independent card figures and
  // present the unmatched amount on the existing Budget confirmation path.
  const state = read([original(), refund(50)]);
  const page = await loadStackPage({ data: state.observed.data });
  assert.equal(page.status(), 'rendered');
  const { recommendation } = page.context();
  assert.equal(recommendation.cardPurchaseCoverage.reservedCash, 48);
  const view = recommendation.payPeriodViews.find(row => row.start === page.selectedKey());
  assert.equal(view.stackSummary.credit.lines.find(row => row.id === 'mbna').balance.amount, 30);
  const sheet = page.sandbox.StackSheet.html(page.context(), 'budget:groceries')
    .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.doesNotMatch(sheet, /To confirm|Transaction group/);
  // Hand: 18 + 30 + 40 - 40 (the refund 50 is capped at its original, 40) = 48 of the 150 budget, 102 left.
  // The sheet prints no amount left (removed on purpose) and no block does, so the 102 is read from the publication.
  assert.match(sheet, /Groceries \$48 \/ \$150/);
  assert.equal(view.householdBudget.find(row => row.id === 'groceries').remaining, 102);
}

module.exports = { proveCardGroupedRefundOriginal };
if (require.main === module) {
  proveCardGroupedRefundOriginal().then(() => console.log('PASS grouped card refund original'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
