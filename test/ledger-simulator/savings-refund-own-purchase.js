'use strict';

// A posted refund belongs to its proved purchase. Another charge with the
// same tag cannot hide a refund that exceeds that purchase, even in parts.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const { refundWorld, grouped } = require('./savings-refund-posting');
const { loadStackPage } = require('../lib/budget-page-harness');
const { walk } = require('../lib/served-visibility');

async function read(refunds, variant) {
  H.resetCaptures();
  const w = refundWorld('absent');
  w.commitments[0].sinkingFund = true;
  w.commitments[0].amount = 650;
  const [income, charge] = w.transactions;
  charge.amount = 100;
  const other = { ...charge, id: 934005, amount: 50, payee: 'Invented separate' };
  const members = [charge, ...refunds.map((amount, i) => ({ ...charge, id: 934006 + i,
    date: '2026-10-13', amount: -amount }))];
  if (variant === 'ambiguous') members.push(other);
  if (variant === 'untagged') delete members[1].tag_ids;
  if (variant === 'pending') members[1].is_pending = true;
  const group = grouped(members);
  if (variant === 'missing-parent') group.pop();
  w.transactions = [income, ...group, ...(variant === 'ambiguous' ? [] : [other])];
  const { data, error } = H.dataOf(w);
  assert.ifError(error);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const advice = page.context().recommendation;
  const savings = advice.payPeriodViews.find(row => row.timelineRole === 'current').stackSummary.savings;
  const tagged = savings.details.find(row => row.key === 'commitment:trip').commitmentCost.taggedSpend;
  const sheet = walk(page.sandbox.StackSheet.html(page.context(), 'savings:commitment:trip')).text;
  return { tagged, sheet, savings };
}

async function proveRefundOwnPurchase() {
  // 100 less 120 is unresolved even though the unrelated 50 kept the
  // pooled sum positive. The dated stock remains independently known.
  for (const [parts, variant] of [[[120]], [[80, 40]], [[120], 'untagged']]) {
    const { tagged, sheet, savings } = await read(parts, variant);
    assert.deepEqual([tagged.status, tagged.amount], ['withheld', null]);
    assert.match(sheet, /Spent \| —/);
    assert.equal(savings.totals.balance, 1000);
    assert.equal(savings.items.find(row => row.id === 'commitment:trip').saved, null);
  }
  // A proved 70 leaves 30 on its original plus 50 separate. A full
  // reversal leaves exactly the separate 50. No link gives no relief.
  for (const [parts, variant, expected] of [[[10, 60], null, 80], [[10, 90], null, 50],
    [[120], 'ambiguous', 150], [[120], 'missing-parent', 150], [[120], 'pending', 150]]) {
    const { tagged } = await read(parts, variant);
    assert.deepEqual([tagged.status, tagged.amount], ['known', expected]);
  }
}

module.exports = { proveRefundOwnPurchase };
