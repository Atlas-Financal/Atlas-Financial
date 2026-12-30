'use strict';
/* The card reconciliation sorts a purchase into its goal once, however many pay periods and cards ask for it (#2735, found by the second tester of
 * #2787): asked anew for every purchase in every period, the page of a household with a long history opened about twice as slowly as before.
 * Counted, not timed. The same invented household, 24 card purchases in each period, over 6 and over 12 pay periods: twice the purchases and twice the
 * periods. Read once each, the sorting doubles; read for every period it grows fourfold. And the figures are the hand figures, whatever was counted:
 *   a running period: 2,000 pay - 1,200 Budget with the 24 x 40 = 960 inside it = 800.
 * `node test/test-card-goal-tags-read-once.js` */
const assert = require('node:assert/strict'), Module = require('node:module'), path = require('node:path');
const { sourceText } = require('./test-source-text');
// Every sorting the card reconciliation asks for, by a counter put into the source as it is loaded.
const MATCHING = path.join(__dirname, '..', 'public', 'forecast-card-purchase-matching.js'), load = Module._extensions['.js'];
let asked = 0;
global.countCardSorting = sort => (...args) => { asked++; return sort(...args); };
Module._extensions['.js'] = function (module, file) {
  if (file !== MATCHING) return load(module, file);
  const source = sourceText(require('node:fs').readFileSync(file, 'utf8')), counted = source.replaceAll('classifyCurrentPeriodTransaction(', 'countCardSorting(classifyCurrentPeriodTransaction)(');
  assert.notEqual(counted, source, 'the counter is in');
  return module._compile(counted, file);
};
const H = require('./acceptance/harness'), Live = require('../scripts/live-plan'), Forecast = require('../public/forecast'), opening = require('./fixtures/card-coverage-opening');

const CARDS = ['travelvisa', 'cashback', 'tdcc'], AS_OF = '2026-12-16', add = (day, n) => Forecast.addDays(day, n);
function household(periods) {
  const start = add('2026-12-04', -14 * (periods - 1)), w = H.baseWorld(AS_OF);
  w.windowStart = add(start, -14);
  Object.assign(w.income[0], { anchor: start, amount: 2000 });
  w.budget[0].plannedPayday = 1200;
  w.budget[1].plannedPayday = 0;
  w.savingsPool = true;
  w.commitments = [{ id: 'gift', label: 'Invented gift goal', date: '2027-01-15', amount: 500, confidence: 'confirmed', sinkingFund: true }];
  w.tags = [{ id: 72001, name: 'Invented gift goal' }];
  w.links = [{ tagId: 72001, goalRef: { kind: 'commitment', id: 'gift' }, occurrenceDate: '2027-01-15', effectiveFrom: w.windowStart, effectiveThrough: '2027-01-31' }];
  w.debts = CARDS.map((id, i) => {
    w.accounts.push({ id, label: 'Invented ' + id, providerId: 9101 + i, role: 'revolving-credit', collection: 'debts', value: 0, held: true, balanceDate: AS_OF, raw: { credit_limit: 50000 } });
    return { id, label: 'Invented ' + id, structure: 'Revolving', secured: false, balance: 0, pending: 0, limit: 50000, rate: 0, evidenceDate: AS_OF, statementCloseDay: 9 };
  });
  w.obligations = [];
  const rows = [];
  for (let p = -1; p < periods; p++) {
    const payday = add(start, 14 * p);
    rows.push({ date: payday, account: 'chequing-a', amount: -2000, payee: 'Invented employer', category: 'Payroll' });
    for (let i = 0; p >= 0 && i < 24; i++) rows.push({ date: add(payday, i % 12), account: CARDS[i % 3], amount: 40, payee: 'Invented grocer', category: 'Groceries' });
  }
  for (const tx of rows) {
    const account = w.accounts.find(a => a.id === tx.account);
    w.transactions.push(H.lm({ ...tx, providerAccountId: account.providerId }));
    account.value += account.held ? tx.amount : -tx.amount;
  }
  w.planPatch = plan => { plan.opening = { asOf: start, representedEvents: [] }; plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', payDownOnly: [], ...opening(w.windowStart) }; };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  for (const account of payload.plaid_accounts) Object.assign(account, { status: 'active', balance_last_update: payload.fetchedAt, last_fetch: payload.fetchedAt, plaid_last_successful_update: payload.fetchedAt });
  const { data } = Live.fromObservation({ payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] });
  assert.equal(data.liveOverlay.applied, true);
  asked = 0;
  const from = Date.now(), advice = Forecast.recommend(data.plan, AS_OF, Forecast.budgetRecommendInputs(data));
  return { asked, ms: Date.now() - from, purchases: 24 * periods, surplus: advice.payPeriodViews.find(view => view.role === 'active').stackSummary.surplus.amount };
}
const short = household(6), long = household(12);
if (process.env.SHOW) console.log(short, long);
assert.deepEqual([short.surplus, long.surplus], [800, 800]);
console.log('PASS the figure is the one by hand');
assert.ok(long.asked < 2.5 * short.asked, `${short.purchases} purchases: ${short.asked} sorted; ${long.purchases}: ${long.asked}, more than in proportion`);
console.log('PASS twice the history, twice the sorting');
