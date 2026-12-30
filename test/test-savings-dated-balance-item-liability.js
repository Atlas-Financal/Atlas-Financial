'use strict';
// Savings audit (lead dispatch): a dated Savings balance plus a linked item
// payment from Savings on or after that date. The item's U already counts the
// payment; the dated balance B does not yet show it. Blueprint #787
// 6620986508 §2: F = B - E, so that payment is E (a liability), deducted once.
// Card variant: an item card charge paid by a Savings->card payment on or
// after the balance date is the same money leaving Savings.
//
// Every account, amount, date and identity is invented. Expected values are
// hand-written literals from F = B - E and need-date allocation; nothing here
// computes an expected value with the code under test. The path is
// production's: an invented raw Lunch Money payload through
// scripts/live-plan.js fromObservation, then Forecast.recommend and
// Forecast.savingsFundingPublication as plan.js calls them, and the rendered
// Budget page for the two headline cases.
const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const F = require('../public/forecast');
const { refundWorld, nativeRefundGroup } = require('./ledger-simulator/savings-refund-posting');

const TRIP_LINK = { categoryId: 106, goalRef: { kind: 'commitment', id: 'trip' }, occurrenceDate: '2026-11-20',
  effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' };

// A 600 trip (Nov 20, linked to the Trip category) and a 600 gift (Dec 10).
function world(savings, balanceDate, purchases, { card = false, aggregate = true } = {}) {
  const w = H.baseWorld();
  const sav = w.accounts.find(a => a.id === 'savings');
  sav.value = savings;
  if (balanceDate) sav.balanceDate = balanceDate;
  w.commitments = [
    { id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 600, confidence: 'confirmed', sinkingFund: true },
    { id: 'gift', label: 'Invented gift', date: '2026-12-10', amount: 600, confidence: 'confirmed', sinkingFund: true },
  ];
  w.savingsPool = {};
  const { categoryId, ...tagLink } = TRIP_LINK;
  w.tags = [{ id: 7711, name: 'Invented trip tag' }];
  w.links = [TRIP_LINK, { ...tagLink, tagId: 7711 }];
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    ...purchases.map(p => H.lm({ category: 'Trip', payee: 'Invented airline', ...p,
      ...(p.category == null || p.category === 'Trip' ? { tagIds: [7711] } : {}) }))];
  if (purchases.length === 2 && purchases[0].amount > 0 && purchases[1].amount < 0) {
    w.transactions.push(nativeRefundGroup(w.transactions.slice(1)));
  }
  if (card) {
    w.accounts.push({ id: 'travelvisa', providerId: 9004, role: 'revolving-credit', collection: 'debts', label: 'Invented card', value: 0 });
    w.debts = [{ id: 'travelvisa', label: 'Invented card', structure: 'Revolving', secured: false, balance: 0,
      pending: 0, rate: 0, limit: 2000, statementCloseDay: 17 }];
    if (aggregate) w.planPatch = plan => { plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period',
      opening: { asOf: '2026-10-09', confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } }; };
  }
  return w;
}
const cardCharge = (amount, date = '2026-10-11') => ({ date, amount, account: 'travelvisa', providerAccountId: 9004 });
const savingsCardPayment = (amount, date) => [
  { date, amount, account: 'savings', payee: 'Invented card payment', category: 'Transfer', raw: { category_name: 'Credit Card Payment' } },
  { date, amount: -amount, account: 'travelvisa', providerAccountId: 9004, payee: 'PAYMENT - THANK YOU', category: 'Transfer',
    raw: { category_name: 'Credit Card Payment' } }];

function engine(w) {
  const { data, error } = H.dataOf(w);
  assert.equal(error, null, 'the invented observation is served');
  const o = data.liveOverlay;
  const opts = { debts: data.debts, currentPeriodActuals: o.currentPeriodActuals, operatingPlan: o.operatingPlan,
    observedCash: o.observedCash };
  const advice = F.recommend(data.plan, w.asOf, opts);
  const pub = F.savingsFundingPublication(advice.savingsFunding, { asOf: w.asOf, advice });
  const row = id => pub.rows.find(r => r.key === 'commitment:' + id);
  const trip = row('trip'), gift = row('gift');
  return { trip: [trip?.saved, trip?.needed], gift: [gift?.saved, gift?.stillToFund],
    stock: advice.savingsFunding.stock?.reportedStock?.amount ?? null,
    allocation: advice.savingsFunding.goalAllocation?.status };
}
const expect = (why, w, { trip, gift, stock }) => {
  const r = engine(w);
  assert.equal(r.allocation, 'ready', why + ': positive control, the goal allocation is published');
  assert.deepEqual(r.trip, trip, why + ': trip [saved, needed]');
  assert.deepEqual(r.gift, gift, why + ': gift [saved, still to fund]');
  if (stock !== undefined) assert.equal(r.stock, stock, why + ': the reported Savings balance stays visible unchanged');
};

// --------------------------------------------- direct Savings purchase (E)
// B 1,000 dated Oct 10; a linked 500 trip purchase from Savings on Oct 12.
// U trip = 100. F = 1,000 - 500 = 500 -> trip 100, gift 400, gap 200.
expect('dated balance, later linked purchase', world(1000, '2026-10-10', [{ date: '2026-10-12', amount: 500, account: 'savings' }]),
  { trip: [100, 100], gift: [400, 200], stock: 1000 });
// Same-day inclusion cannot be shown: treated as not yet included.
expect('balance dated the purchase day', world(1000, '2026-10-12', [{ date: '2026-10-12', amount: 500, account: 'savings' }]),
  { trip: [100, 100], gift: [400, 200], stock: 1000 });
// Controls: a balance that already shows the purchase is not reduced again.
expect('current balance already net of the purchase', world(500, null, [{ date: '2026-10-12', amount: 500, account: 'savings' }]),
  { trip: [100, 100], gift: [400, 200], stock: 500 });
expect('balance dated after the purchase', world(500, '2026-10-13', [{ date: '2026-10-12', amount: 500, account: 'savings' }]),
  { trip: [100, 100], gift: [400, 200], stock: 500 });
expect('dated balance, no purchase', world(1000, '2026-10-10', []), { trip: [600, 600], gift: [400, 200], stock: 1000 });
// Overspend: 700 left Savings; U trip = 0; F = 300 -> gift 300, gap 300.
expect('dated balance, later 700 purchase', world(1000, '2026-10-10', [{ date: '2026-10-12', amount: 700, account: 'savings' }]),
  { trip: [0, 0], gift: [300, 300], stock: 1000 });
// A later linked refund offsets the later charge: net 0 left Savings, U = 600.
expect('later charge fully refunded later', world(1000, '2026-10-10', [{ date: '2026-10-12', amount: 500, account: 'savings' },
  { date: '2026-10-13', amount: -500, account: 'savings' }]), { trip: [600, 600], gift: [400, 200], stock: 1000 });
// The linked purchase has no savings target. Only a settled refund can free
// its money for the separate gift, without changing the dated stock.
for (const [state, saved, gap] of [['absent', 500, 100], ['pending', 500, 100],
  ['unknown', 500, 100], ['posted', 600, 0]]) {
  const { allocation, gift, stock } = engine(refundWorld(state));
  assert.equal(allocation, 'ready', state + ' refund');
  assert.deepEqual(gift, [saved, gap], state + ' refund: gift [saved, still to fund]');
  assert.equal(stock, 1000, state + ' refund: dated stock');
}
// An unlinked Savings debit is not an item payment, but the money is spent: it
// cannot fund a goal any more (owner decision OD-105, 2026-12-09, replaces "as
// reported" here). 1,000 dated Oct 10 - 500 spent Oct 12 = 500 left; the trip
// (600, due first) takes all 500, the gift gets 0 and still needs 600.
{
  const w = world(1000, '2026-10-10', [{ date: '2026-10-12', amount: 500, account: 'savings', category: 'Groceries' }]);
  const r = engine(w);
  assert.deepEqual([r.trip, r.gift], [[500, 600], [0, 600]], 'unlinked later Savings debit: the spent 500 funds no goal');
  assert.equal(r.stock, 1000, 'unlinked later Savings debit: the reported balance stays visible');
}

// --------------------------------------- card charge paid from Savings (E)
expect('card charge, Savings payment after the balance date',
  world(1000, '2026-10-10', [cardCharge(500), ...savingsCardPayment(500, '2026-10-12')], { card: true }),
  { trip: [100, 100], gift: [400, 200], stock: 1000 });
expect('card charge, Savings payment on the balance date',
  world(1000, '2026-10-12', [cardCharge(500), ...savingsCardPayment(500, '2026-10-12')], { card: true }),
  { trip: [100, 100], gift: [400, 200], stock: 1000 });
expect('card charge, Savings payment before the balance date',
  world(500, '2026-10-13', [cardCharge(500), ...savingsCardPayment(500, '2026-10-12')], { card: true }),
  { trip: [100, 100], gift: [400, 200], stock: 500 });
// RE-POINT (OD-062 "minus tagged refunds", #2511): the 500 back in Savings carries the trip's own tag, so the trip has spent nothing and
// needs its 600 again; 1,000 - 500 + 500 pays for it and leaves 400 for the gift. It read 100, as if the 500 had not come back.
expect('card charge paid from Savings, then refunded into Savings',
  world(1000, '2026-10-10', [cardCharge(500), ...savingsCardPayment(500, '2026-10-12'),
    { date: '2026-10-13', amount: -500, account: 'savings' }], { card: true }),
  { trip: [600, 600], gift: [400, 200], stock: 1000 });
// Without the aggregate card ledger nothing attributes the payment: the
// allocation is withheld, never published as a full gift.
{
  const r = engine(world(1000, '2026-10-10', [cardCharge(500), ...savingsCardPayment(500, '2026-10-12')], { card: true, aggregate: false }));
  assert.equal(r.allocation, 'unavailable', 'unattributed card payment: allocation withheld');
  assert.notEqual(r.gift[0], 600, 'unattributed card payment: the gift is never shown fully saved');
}

console.log('savings dated balance item liability: engine checks passed');
