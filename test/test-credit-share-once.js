'use strict';
// Isolate allocation from merchant recognition. Two credits use the same
// posted room. The earlier credit gets 7.25, the later one 2.75 of 4.00.
const assert = require('node:assert/strict');
const create = require('../public/forecast-ledger-reading');
let purchaseReads = 0;
function classify(tx) {
  if (tx.amount < 0) return { kind: 'refund' };
  purchaseReads++;
  return { kind: 'spend', categoryId: 'food', householdSpending: true };
}
classify.identifiedCategoryRefund = () => 'food';
const no = () => false;
const { sumCategoryActuals } = create({
  classifyCurrentPeriodTransaction: classify,
  roundCent: x => Math.round(x * 100) / 100,
  emptyCategoryActuals: () => ({ byId: new Map(), excluded: {} }),
  recommendationCardAnswers: () => null, // asked outside a recommend
  currentPeriodActualsPacket: opts => opts.packet,
  transactionPendingState: () => 'posted',
  spendingCycle: () => null, spendDuplicateKey: () => null, otherSpendPayPeriodTarget: () => null,
  normalizeCategoryLabel: x => x, savingsItemMember: no, isTdCardPaymentIdentity: no,
  skipSplitParent: no, isPossibleReplacementPending: no, linkedCategoryRefund: no,
  classificationIncompleteHouseholdSpend: no,
});
const row = (id, amount, day) => ({ id, amount, date: '2026-10-' + day, accountRole: 'revolving-credit' });
const purchase = row('p', 10, 10);
const packet = { transactions: [row('later', -4, 12), purchase, row('earlier', -7.25, 11)] };
function check(day, posted, excess, count) {
  purchaseReads = 0;
  const totals = sumCategoryActuals({}, '2026-10-' + day, '2026-10-10', { packet });
  assert.deepEqual(totals.byId.get('food'), { posted, pending: 0, count });
  assert.equal(totals.excluded.refunds || 0, excess);
  assert.equal(purchaseReads, 2, 'one purchase classification plus one room scan');
}
check(12, 0, -1.25, 3);
check(11, 2.75, 0, 2);
purchase.amount = 12;
check(12, 0.75, 0, 3);
console.log('PASS category credits share one scan per window');
