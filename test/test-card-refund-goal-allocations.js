'use strict';
// Root-cause pin for acceptance 2.14 (#962 D2). Invented numbers only; every
// expected figure is hand-worked, not read back from Forecast.
// A refund on a card row that the link publication attributes to a Savings
// item is classed 'savings-item' (direction 'refund'), not 'refund'. The aggregate
// card ledger used to treat such a credit as an unknown-purpose card credit,
// leave the item's card charge "unconfirmed", and so withhold every goal's
// Saved share. 150 from Savings + 80 on the card - 20 refunded; Savings pays
// the net card balance 60. The 790 pool backs Camp 300 and Christmas 100.
const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const { nativeRefundGroup } = require('./ledger-simulator/savings-refund-posting');
const F = require('../public/forecast');

function build(refund, tagged = refund) {
  const w = H.baseWorld();
  const pool = refund ? 790 : 770, payment = refund ? 60 : 80;
  w.accounts.find(a => a.id === 'savings').value = pool;
  w.commitments = [
    { id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 600, confidence: 'confirmed', sinkingFund: true },
    { id: 'camp', label: 'Invented camp', date: '2026-12-01', amount: 300, confidence: 'confirmed', sinkingFund: true },
    { id: 'christmas', label: 'Invented Christmas', date: '2026-12-20', amount: 500, confidence: 'confirmed', sinkingFund: true },
  ];
  w.savingsPool = {};
  w.links = [{ categoryId: 106, goalRef: { kind: 'commitment', id: 'trip' }, occurrenceDate: '2026-11-20',
    effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' }];
  w.accounts.push({ id: 'travelvisa', providerId: 9004, role: 'revolving-credit', collection: 'debts', label: 'Invented card', value: 0 });
  w.debts = [{ id: 'travelvisa', label: 'Invented card', structure: 'Revolving', secured: false, balance: 0,
    pending: 0, rate: 0, limit: 2000, statementCloseDay: 17 }];
  w.planPatch = plan => { plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period',
    opening: { asOf: '2026-10-09', confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } }; };
  w.transactions = [
    H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    H.lm({ date: '2026-10-10', amount: 150, category: 'Trip', account: 'savings', payee: 'Invented airline' }),
    H.lm({ date: '2026-10-11', amount: 80, category: 'Trip', account: 'travelvisa', providerAccountId: 9004, payee: 'Invented airline' }),
    H.lm({ date: '2026-10-13', amount: payment, account: 'savings', payee: 'Invented card payment', category: 'Transfer',
      raw: { category_name: 'Credit Card Payment' } }),
    H.lm({ date: '2026-10-13', amount: -payment, account: 'travelvisa', providerAccountId: 9004, payee: 'PAYMENT - THANK YOU',
      raw: { category_name: 'Credit Card Payment' } })];
  if (tagged) {
    const { categoryId, ...tagLink } = w.links[0];
    w.tags = [{ id: 7711, name: 'Invented trip tag' }];
    w.links.push({ ...tagLink, tagId: 7711 });
    w.transactions[2].tag_ids = [7711];
  }
  if (refund) {
    const original = w.transactions[2];
    const returned = H.lm({ date: '2026-10-12', amount: -20, category: 'Trip',
      account: 'travelvisa', providerAccountId: 9004, payee: 'Invented airline' });
    w.transactions.push(returned, nativeRefundGroup([original, returned]));
  }
  H.resetCaptures();
  const { data } = H.dataOf(H.productionOpening(w));
  const advice = F.recommend(data.plan, data.meta.asOf, { ...data.liveOverlay, debts: data.debts });
  return advice;
}

// Every world runs before the file fails, so one red world never hides another.
const failures = [];
const world = (name, prove) => {
  try { prove(); console.log('  PASS  ' + name); }
  catch (error) { failures.push(name); console.error('  FAIL  ' + name + '\n' + error.message); }
};
function prove(advice, name, saved) {
  const codes = (advice.cardPurchaseCoverage.issues || []).map(i => i.code);
  assert(!codes.includes('coverage-payment-or-credit-purpose-unconfirmed'),
    name + ': a linked item refund is not an unknown-purpose card credit: ' + codes);
  const items = advice.savingsFunding.backing.items;
  assert.equal(advice.savingsFunding.backing.status, 'ready', advice.savingsFunding.backing.reason);
  assert.deepEqual(items.map(r => r.saved), saved, 'every goal keeps its allocation (' + name + ')');
}

// OD-062: one Lunch Money tag per savings item says which purchases are the item's. The 80 on the card carries it, as it does in the
// refund world. By hand: 600 - 150 - 80 = 370 for the trip, 300 for camp, and 770 - 370 - 300 = 100 for Christmas.
world('control, the card purchase carries the goal tag', () => {
  const advice = build(false, true);
  prove(advice, 'tagged control', [370, 300, 100]);
  assert.equal(advice.cardPurchaseCoverage.reservedCash, 0, 'Savings paid the 80, so nothing is still held for it');
  const shown = advice.payPeriodViews.find(row => row.role === 'active').stackSummary.savings.items;
  assert.deepEqual(shown.map(row => [row.saved, row.trust]), [[370, 'calculated'], [300, 'calculated'], [100, 'calculated']],
    'the Savings rows show the same shares, calculated');
});
// Tech lead ruling, 2026-12-22: without the goal's own tag (OD-062) nothing proves that Savings paid for this purchase, so the 80 stays held
// for the card and the pool withholds its shares, with the reason. It reads low, never high. The Savings rows still show 370, 300 and 100.
world('control, tied to the goal by category only', () => {
  const advice = build(false), backing = advice.savingsFunding.backing;
  const codes = (advice.cardPurchaseCoverage.issues || []).map(i => i.code);
  assert(!codes.includes('coverage-payment-or-credit-purpose-unconfirmed'), 'no unknown-purpose card credit: ' + codes);
  assert.equal(advice.cardPurchaseCoverage.reservedCash, 80, 'the 80 purchase stays held for the card');
  assert.equal(backing.status, 'unavailable', 'the pool does not publish its shares');
  assert.match(backing.reason || '', /unpaid card charge attributed to a Savings item/, 'and says why');
  assert.deepEqual((backing.items || []).map(r => r.saved ?? null).filter(saved => saved !== null), [], 'no share is published beside the reason');
  const shown = advice.payPeriodViews.find(row => row.role === 'active').stackSummary.savings.items;
  assert.deepEqual(shown.map(row => row.saved), [370, 300, 100], 'the Savings rows keep their shares');
});
// By hand: 600 - 150 - 80 + 20 = 390, 300, and 790 - 390 - 300 = 100. Savings paid the 60 that was left on the card.
// RED, a known fault to be cured after the switch (tech lead, 2026-12-22): the 60 is compared with the full 80, not with what the refund left.
world('refund', () => prove(build(true), 'refund', [390, 300, 100]));

assert.deepEqual(failures, [], 'these worlds are wrong: ' + failures.join('; '));
console.log('card refund goal allocations: ok');
