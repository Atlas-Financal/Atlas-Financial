'use strict';
/* A card minimum paid with both ledger lines ("card payment: <card>" and "minimum: <card>, <date> statement") closes its pay period
 * complete, as it does with the card line alone.
 * Invented world: pay 1,000 every second Friday, Budget 150, a minimum of 60 due Nov 30 (statement Nov 9). The period runs from
 * Nov 20 to Dec 3 and is saved on Dec 4. By hand, 1,000 - 150 = 850, less what left Bills for the card, at least the 60:
 *   60: 790.   100, or 60 and 40: 750.   40 and 20: 790.   40 before the payday and 60 after it: 790.
 *   60 in the period and 40 on Dec 4: 790; the 40 belongs to the next period.
 * An everyday card on which 80 was bought in the period: the payment is for the purchase and the minimum at once.
 *   60 paid: 850 - 60 - the 20 still to pay back = 770.   140 paid: 850 - 140 = 710.
 * The bill itself counts 60 every time. What is not proved to have left in this period stays unknown and saves no complete close.
 * `node test/test-statement-line-close.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
if (!require('node:fs').existsSync(require('node:path').join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const History = require('../scripts/private-period-history');
const { world } = require('./fixtures/card-coverage-aggregate-world');

const PAYDAYS = ['2026-11-06', '2026-11-20', '2026-12-04'], DUE = '2026-11-30', EMPLOYER = 'Invented employer';
const CARD = { mbna: ['MBNA', 'Amazon Mastercard'], travelvisa: ['Travel Visa', 'TD Travel Visa'] };
const NOV = day => '2026-11-' + day;
const bank = (account, amount, date, kind, extra) => ({ account, amount, date, kind, extra });
const pay = (amount, date, extra) => ({ amount, date, extra });
function close(card, rows, { payDown = true, lines = 'both' } = {}) {
  const [cardLine, name] = CARD[card];
  const notes = 'card payment: ' + cardLine + (lines === 'both' ? '\nminimum: ' + name + ', 2026-11-09 statement' : '');
  const transactions = PAYDAYS.flatMap(date => [['bills', -1000, date, 'cash', { payee: EMPLOYER, original_name: EMPLOYER, category_name: 'Payroll', is_income: true }],
    ['bills', 150, date, 'purchase']]).concat(rows.map(row => row.account ? [row.account, row.amount, row.date, row.kind, row.extra]
    : ['bills', row.amount, row.date, 'cash', { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer', notes, ...row.extra }]))
    .map(([account, amount, date, kind, extra], i) => [account, amount, date, kind, { id: 60000 + i, ...extra }]);
  const x = world(transactions, { asOf: PAYDAYS[2], minimumDate: DUE, card, savingsOpening: 1000, windowStart: PAYDAYS[0],
    identity: { rules: [{ eventId: 'payroll', payeePattern: EMPLOYER, atlasAccountId: 'chequing-a', direction: 'credit' }], billPaymentPayees: [] },
    policy: { rule: 'aggregate-per-card-per-pay-period', payDownOnly: payDown ? ['mbna', 'triangle', 'travelvisa'] : [],
      opening: { asOf: PAYDAYS[0], confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } } });
  const { plan, debts, meta } = x.data;
  meta.asOf = plan.opening.asOf = PAYDAYS[0];
  Object.assign(plan.income[0], { anchor: PAYDAYS[0], payeePattern: EMPLOYER });
  debts[0].statementCloseDay = 9;
  Object.assign(plan.obligations[0], { amount: 60, statementOccurrences: [{ scheduledDate: DUE, dueDate: DUE, minimum: 60, currency: 'cad', confidence: 'confirmed' }] });
  plan.startingCash.breakdown[0].value = 2000;
  x.payload.accounts[0].balance += 1500;
  for (const account of x.payload.accounts) account.last_fetch = account.plaid_last_successful_update = account.updated_at;
  if (card === 'mbna') { // no feed: its balance was typed once
    const typed = x.payload.accounts[3];
    delete typed.last_fetch; delete typed.plaid_last_successful_update;
    Object.assign(typed, { balance: 400, updated_at: PAYDAYS[0] + 'T17:00:00Z', balance_last_update: PAYDAYS[0] + 'T17:00:00Z' });
  }
  x.payload.categories = [{ id: 108, name: 'Payroll', is_income: true }];
  x.accountMap.scope = 'acceptance';
  const { sourceCompleteness, publication } = History.captureClosing({ data: x.data, payload: x.payload, accountMap: x.accountMap, identity: x.identity, periods: [] },
    { now: () => new Date(x.payload.fetchedAt) }).content;
  const { actual } = publication.budgetProgress.bills;
  return { saved: [sourceCompleteness.status, publication.closeStackSurplus?.amount ?? null, actual.amount], reasons: sourceCompleteness.reasons,
    left: (actual.evidence || []).flatMap(row => row.cashSentDates || []) };
}
const KINDS = [['a pay-down card without a feed', 'mbna', {}], ['an everyday card', 'travelvisa', { payDown: false }]];
const complete = (label, rows, surplus, left) => { for (const [kind, card, options] of KINDS) test(`${kind}: ${label}`, () => {
  const both = close(card, rows, options);
  assert.deepEqual([both.saved, both.left], [['complete', surplus, 60], left]);
  assert.deepEqual(close(card, rows, { ...options, lines: 'card' }).saved, both.saved, 'as with the card line alone');
}); };
complete('the whole minimum', [pay(60, NOV(23))], 790, [NOV(23)]);
complete('more than the minimum', [pay(100, NOV(23))], 750, [NOV(23)]);
complete('two payments, the first is enough', [pay(60, NOV(23)), pay(40, NOV(30))], 750, [NOV(23)]);
complete('two payments that make the minimum together', [pay(40, NOV(23)), pay(20, NOV(30))], 790, [NOV(23), NOV(30)]);
complete('one before the payday, the whole minimum after it', [pay(40, NOV(16)), pay(60, NOV(24))], 790, [NOV(24)]);
complete('the whole minimum on the last day, more on the day after', [pay(60, '2026-12-03'), pay(40, '2026-12-04')], 790, ['2026-12-03']);

const seen = (amount, date) => bank('card', -amount, date, 'credit');
for (const [paid, surplus] of [[60, 770], [140, 710]]) test(`an everyday card with a purchase of 80: ${paid} paid`, () =>
  assert.deepEqual(close('travelvisa', [bank('card', 80, NOV(22), 'purchase'), pay(paid, NOV(23)), seen(paid, NOV(24))], { payDown: false }).saved, ['complete', surplus, 60]));

for (const [label, rows] of [
  ['a part of the minimum', [pay(40, NOV(23))]],
  ['two parts that fall short of it', [pay(40, NOV(23)), pay(10, NOV(30))]],
  ['the rest after the period', [pay(40, NOV(23)), pay(20, '2026-12-04')]],
  ['all of it after the period', [pay(60, '2026-12-04')]],
  ['all of it before the payday', [pay(60, NOV(16))]],
  ['a payment still pending', [pay(60, NOV(23), { is_pending: true, status: 'pending' })]],
  ['a payment the card sent back', [pay(60, NOV(23)), seen(60, NOV(24)),
    bank('card', 60, NOV(26), 'purchase', { payee: 'PAYMENT REVERSED', original_name: 'PAYMENT REVERSED', category_name: 'Transfer' })]],
]) test('no complete close: ' + label, () => {
  const { saved, reasons } = close('travelvisa', rows);
  assert.deepEqual([saved, reasons], [['incomplete', null, null], ['publication:bills-actual-unavailable']]);
});
