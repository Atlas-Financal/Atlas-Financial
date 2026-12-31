'use strict';
/* A finished pay period never calls a bill or a card minimum PAID for a part of it.
 *   A card minimum of 160: what its posted payments covered is paid, the rest is still owed.
 *   A bill paid in pieces: the close records what was paid by the period's last day. A piece that posts after the payday changes
 *   nothing in the record. The bill counts once, at its whole cost, so the Surplus is the same with and without the later piece.
 *   The record agrees with itself: bills paid + bills left = all bills.
 * Invented worlds. By hand, for the phone bill (pay 1,000 every second Friday, Groceries 200, phone 88 due Dec 3):
 *   50 on Dec 2 and 38 on Dec 4: 50 paid, 38 left.   1,000 - 88 - 200 = 712
 *   45 on Dec 2 and 38 on Dec 4, a cheaper month: 45 paid, 38 left.   1,000 - 83 - 200 = 717
 *   50 on Dec 2 and 38 on Dec 3, both in the period: 88 paid.   712
 *   88 at once on Dec 4, or 50 on Dec 4 and 38 on Dec 5: paid whole after the payday, as before.   712
 *   A piece that is still pending counts the same as a posted one, once.
 * `node test/test-finished-period-part-payment.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
if (!require('node:fs').existsSync(require('node:path').join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const H = require('./acceptance/harness');
const History = require('../scripts/private-period-history'), Pg = require('../scripts/private-period-history-postgres');
const { world, run } = require('./fixtures/card-coverage-aggregate-world');

// ---------------------------------------------------------------- a card minimum of 160, due Sep 28; the period ended Oct 1
let ref = 100;
const NAMES = ['Minimum payment - TD Travel Visa', 'Minimum payment - Amazon Mastercard'];
function pay(card, amount, date) {
  const text = card === 'mbna' ? 'MBNA M/C' : `AB${ref++} TFR-TO C/C`;
  const debit = ['bills', amount, date, 'cash', { payee: text, original_name: text, notes: card === 'mbna' ? 'card payment: MBNA' : 'card payment: Travel Visa' }];
  return card === 'mbna' ? [debit] : [debit, ['card', -amount, date, 'credit']];
}
function minimumRow(card, payments) {
  const { advice } = run(world(payments.flatMap(([amount, date]) => pay(card, amount, date)), { card, ...(card === 'mbna' ? { payDownOnly: ['mbna', 'triangle'] } : {}),
    asOf: '2026-10-05', minimumDate: '2026-09-28', savingsOpening: 1000, edit(w) {
      w.payload.categories = NAMES.map((name, i) => ({ id: 9001 + i, name, is_income: false, is_group: false, exclude_from_totals: true, exclude_from_budget: true }))
        .concat([['Groceries', 9010], ['Credit Card Payment', 9011]].map(([name, id]) => ({ id, name, is_income: false, is_group: false })));
      w.payload.accounts[0].balance += 1500; w.data.plan.startingCash.breakdown[0].value = 2000;
      Object.assign(w.data.plan.obligations[0], { amount: 160, statementOccurrences: [{ scheduledDate: '2026-09-28', dueDate: '2026-09-28', minimum: 160, currency: 'cad', confidence: 'confirmed' }] });
    } }));
  const { status, actual, remaining } = advice.payPeriodViews.find(row => row.start === '2026-09-18').bills.find(row => row.kind === 'obligation');
  return [status === 'PAID', actual, remaining];
}
for (const card of ['travelvisa', 'mbna']) for (const [name, payments, hand] of [
  ['60 of it', [[60, '2026-09-26']], [false, 60, 100]],
  ['all but one cent', [[159.99, '2026-09-26']], [false, 159.99, .01]],
  ['20 and 40', [[20, '2026-09-26'], [40, '2026-09-28']], [false, 60, 100]],
  ['60, and the other 100 after the payday', [[60, '2026-09-26'], [100, '2026-10-03']], [false, 60, 100]],
  ['60 and 100', [[60, '2026-09-26'], [100, '2026-09-27']], [true, 160, 0]],
  ['all of it', [[160, '2026-09-26']], [true, 160, 0]],
  ['nothing', [], [false, null, 160]],
]) test(`a finished period, a minimum of 160 on ${card}, paid: ${name}`, () => assert.deepEqual(minimumRow(card, payments), hand));

// ---------------------------------------------------------------- a bill in pieces: what the close records
const paid = (amount, date, pending = false) => ({ account: 'chequing-a', amount, date, category: 'Utilities', payee: 'Invented phone co', ...(pending ? { pending } : {}) });
const PAST = ['05', '06', '07', '08', '09', '10'].flatMap(month => [paid(50, `2026-${month}-03`), paid(38, `2026-${month}-04`)]);
const PAYDAYS = ['2026-10-09', '2026-10-23', '2026-11-06', '2026-11-20', '2026-12-04'];
function close(rows, day, more = []) {
  const w = H.baseWorld(day), at = day + 'T17:01:00Z';
  w.budget = w.budget.slice(0, 1); w.budget[0].plannedPayday = 200;
  w.income[0].amount = 1000;
  w.bills = [{ id: 'phone', label: 'Invented phone', amount: 88, frequency: 'monthly', day: 3, confidence: 'confirmed', payee: 'Invented phone co',
    rule: { postingDateRule: 'covers-early-or-due-on-or-before-posting', settlesWhen: 'two-leg-sum', sameAccountSplitLegs: true, singleLegSettles: true } }];
  w.obligations = [...(w.obligations || []), ...more];
  w.transactions = PAYDAYS.flatMap(date => [{ account: 'chequing-a', amount: -1000, date, category: 'Payroll', payee: 'Invented employer' },
    { account: 'chequing-b', amount: 200, date, category: 'Groceries', payee: 'Invented grocer' }]).concat(rows).map((row, i) => H.lm({ id: 600000 + i, ...row }));
  w.amountHistory = { transactions: PAST.map((row, i) => H.lm({ id: 700000 + i, ...row })) };
  w.debts = ['travelvisa', 'cashback', 'tdcc', 'triangle', 'mbna'].map(id => ({ id, label: 'Invented card ' + id, structure: 'Revolving',
    secured: false, balance: 0, pending: 0, rate: 0.2, limit: 1000, evidenceDate: day }));
  w.accounts.push(...w.debts.map((card, i) => ({ id: card.id, providerId: 9101 + i, role: 'revolving-credit', collection: 'debts', label: card.label,
    value: 0, held: true, raw: { credit_limit: 1000 } })));
  w.planPatch = plan => {
    plan.opening.priorAsOf = '2026-12-04';
    plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', ...require('./fixtures/card-coverage-opening')('2026-10-09') };
  };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = at;
  for (const account of payload.plaid_accounts) Object.assign(account, { status: 'active', balance_last_update: at, last_fetch: at, plaid_last_successful_update: at });
  const input = { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
  // The row as the archive keeps it.
  const { sourceCompleteness, publication } = Pg.project(History.captureClosing(input, { now: () => new Date(at) })).content;
  // With a piece of the period still pending it waits for the bank (#2781), and holds the same figures.
  if (!more.length) assert.equal(sourceCompleteness.status, rows.some(row => row.pending && row.date < '2026-12-04') ? 'incomplete' : 'complete');
  const { status, actual, remaining } = publication.bills.find(row => row.id === 'phone');
  return [status === 'PAID', actual, remaining, publication.paidBills, publication.remainingBills, publication.totalBillsThisPeriod, publication.closeStackSurplus?.amount];
}
for (const [name, rows, hand, day = '2026-12-04'] of [
  ['the second piece after the payday', [paid(50, '2026-12-02'), paid(38, '2026-12-04')], [false, 50, 38, 50, 38, 88, 712]],
  ['the same in a cheaper month', [paid(45, '2026-12-02'), paid(38, '2026-12-04')], [false, 45, 38, 45, 38, 83, 717]],
  ['both pieces in the period', [paid(50, '2026-12-02'), paid(38, '2026-12-03')], [true, 88, 0, 88, 0, 88, 712]],
  ['paid whole after the payday', [paid(88, '2026-12-04')], [true, 88, 0, 88, 0, 88, 712]],
  ['a second piece pending in the period', [paid(50, '2026-12-02'), paid(38, '2026-12-03', true)], [true, 88, 0, 88, 0, 88, 712]],
  ['a second piece pending after the payday', [paid(50, '2026-12-02'), paid(38, '2026-12-04', true)], [false, 50, 38, 50, 38, 88, 712]],
  ['a first piece still pending', [paid(50, '2026-12-02', true), paid(38, '2026-12-04')], [false, 50, 38, 50, 38, 88, 712]],
  ['both pieces after the payday', [paid(50, '2026-12-04'), paid(38, '2026-12-05')], [true, 88, 0, 88, 0, 88, 712], '2026-12-05'],
]) test('the close of a bill in pieces: ' + name, () => assert.deepEqual(close(rows, day), hand));
test('the close of a bill in pieces: only the first piece seen by the payday, the ordinary save', () =>
  assert.deepEqual(close([paid(50, '2026-12-02')], '2026-12-04').slice(0, 6), [false, 50, 38, 50, 38, 88]));
test('the close of a bill in pieces: while another bill has no known amount, the bills left stay as published', () => {
  const unknown = { id: 'invented-unknown', label: 'Invented obligation', frequency: 'monthly', day: 1, amount: null, confidence: 'estimated', payingAccount: 'chequing-a' };
  assert.deepEqual(close([paid(50, '2026-12-02')], '2026-12-04', [unknown]).slice(0, 6), [false, 50, 38, 50, 0, null]);
});
