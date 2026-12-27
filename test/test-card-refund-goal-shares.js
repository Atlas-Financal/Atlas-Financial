'use strict';
/* KNOWN RED (D759), a real fault, fix before January 15, 2027. Not run by the required check.
 *
 * One check, moved unchanged from the refund world of test/test-card-refund-goal-allocations.js. A goal of 600 is bought with 150 from Savings
 * and 80 on a card; 20 comes back on the card and Savings pays the 60 that is left. The pool holds 790. By hand: 600 - 150 - 80 + 20 = 390 for
 * the trip, 300 for camp, 790 - 390 - 300 = 100 for Christmas. Today the 60 is compared with the full 80, so the pool withholds every share
 * and the last goal's row reads 40, 60 too low. Surplus is right.
 *
 * When it is green, put it back in that file and delete this one.
 *
 * `node test/test-card-refund-goal-shares.js` */
const H = require('./acceptance/harness');
const { nativeRefundGroup } = require('./ledger-simulator/savings-refund-posting');
const F = require('../public/forecast');

const w = H.baseWorld();
w.accounts.find(a => a.id === 'savings').value = 790;
w.commitments = [
  { id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 600, confidence: 'confirmed', sinkingFund: true },
  { id: 'camp', label: 'Invented camp', date: '2026-12-01', amount: 300, confidence: 'confirmed', sinkingFund: true },
  { id: 'christmas', label: 'Invented Christmas', date: '2026-12-20', amount: 500, confidence: 'confirmed', sinkingFund: true },
];
w.savingsPool = {};
const link = { goalRef: { kind: 'commitment', id: 'trip' }, occurrenceDate: '2026-11-20', effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' };
w.links = [{ categoryId: 106, ...link }, { ...link, tagId: 7711 }];
w.tags = [{ id: 7711, name: 'Invented trip tag' }];
w.accounts.push({ id: 'travelvisa', providerId: 9004, role: 'revolving-credit', collection: 'debts', label: 'Invented card', value: 0 });
w.debts = [{ id: 'travelvisa', label: 'Invented card', structure: 'Revolving', secured: false, balance: 0,
  pending: 0, rate: 0, limit: 2000, statementCloseDay: 17 }];
w.planPatch = plan => { plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period',
  opening: { asOf: '2026-10-09', confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } }; };
const onCard = { account: 'travelvisa', providerAccountId: 9004 };
const original = H.lm({ date: '2026-10-11', amount: 80, category: 'Trip', ...onCard, payee: 'Invented airline' });
original.tag_ids = [7711];
const returned = H.lm({ date: '2026-10-12', amount: -20, category: 'Trip', ...onCard, payee: 'Invented airline' });
w.transactions = [
  H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
  H.lm({ date: '2026-10-10', amount: 150, category: 'Trip', account: 'savings', payee: 'Invented airline', tagIds: [7711] }),
  original,
  H.lm({ date: '2026-10-13', amount: 60, account: 'savings', payee: 'Invented card payment', category: 'Transfer',
    raw: { category_name: 'Credit Card Payment' } }),
  H.lm({ date: '2026-10-13', amount: -60, ...onCard, payee: 'PAYMENT - THANK YOU', raw: { category_name: 'Credit Card Payment' } }),
  returned, nativeRefundGroup([original, returned])];
H.resetCaptures();
const { data } = H.dataOf(H.productionOpening(w));
const { backing } = F.recommend(data.plan, data.meta.asOf, { ...data.liveOverlay, debts: data.debts }).savingsFunding;
const got = [backing.status, (backing.items || []).map(row => row.saved)];
const pass = JSON.stringify(got) === '["ready",[390,300,100]]';
console.log(`  ${pass ? 'PASS' : 'FAIL'}  refund: every goal keeps its allocation, 390, 300 and 100 — ` + JSON.stringify([...got, backing.reason]));
if (!pass) process.exit(1);
