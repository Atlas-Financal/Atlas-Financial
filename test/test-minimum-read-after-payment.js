'use strict';
/* A card minimum the issuer read after a payment is owing whole beside that payment.
 * A statement with paymentsReflectedThrough was read when every payment up to that day had already been counted, so none of them settles
 * any of it (Amendment 3.8: the minimum the provider sets). What Bills sent before the reading left Bills all the same and comes off once,
 * in the period it left (Amendment 3.11). A payment after the reading counts as always, and without the field nothing changes.
 *
 * Invented worlds (test/fixtures/card-coverage-aggregate-world.js): pay 1,000, Budget 150. MBNA is a pay-down card, Travel Visa an everyday
 * card. By hand, for the minimum's own period: E is what Bills sent before the reading, A after it, M the minimum, P the card's purchases inside
 * the Budget; Surplus = 1000 - 150 - (the larger of P, E + M and E + A, less P). A payment of an earlier period came off there: only M is left.
 *
 * `node test/test-minimum-read-after-payment.js`
 */
const assert = require('node:assert/strict');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const { withInventedCards } = require('./lib/invented-card-evidence');
const F = require('../public/forecast'), Live = require('../scripts/live-plan');
const History = require('../scripts/private-period-history'), Pg = require('../scripts/private-period-history-postgres');

const TEXT = 'AB123 TFR-TO C/C', NOTE = { mbna: 'card payment: MBNA', travelvisa: 'card payment: Travel Visa' }, LABEL = { mbna: 'Amazon Mastercard', travelvisa: 'TD Travel Visa' };
// The household writes both lines: the card, and the statement the payment is meant for. A guess carries the first one only.
const line = (card, date) => 'minimum: ' + LABEL[card] + ', ' + (date < '2026-10-01' ? '2026-09-17' : '2026-11-09') + ' statement';
const sent = (card, amount, date, from = 'bills', guess = '\n' + line(card, date)) => [from, amount, date, 'cash',
  { payee: TEXT, original_name: TEXT, category_name: 'Transfer', notes: NOTE[card] + guess }];
const bought = (amount, date) => ['card', amount, date, 'purchase'];
function input(card, rows, { day, start, due, minimum, read, closeDay }) {
  const x = world(rows.filter(row => row[2] <= day), { card, asOf: day, minimumDate: due, windowStart: start,
    policy: { rule: 'aggregate-per-card-per-pay-period', payDownOnly: card === 'mbna' ? ['mbna', 'triangle'] : ['triangle'],
      opening: { asOf: start, confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } } });
  const { plan, debts } = x.data, [row] = plan.obligations;
  x.data.meta.asOf = plan.opening.asOf = plan.income[0].anchor = start;
  debts[0].statementCloseDay = closeDay;
  row.amount = minimum;
  row.statementOccurrences = [{ scheduledDate: due, dueDate: due, minimum, currency: 'cad', confidence: 'confirmed',
    ...(read ? { paymentsReflectedThrough: read } : {}) }];
  x.payload.accounts[2].balance += 1000;
  for (const account of x.payload.accounts) account.last_fetch = account.plaid_last_successful_update = account.updated_at;
  return x;
}
function page(x, saved) {
  const { data } = Live.fromObservation(x);
  data.debts = withInventedCards(x.asOf, data.debts);
  if (saved) data.periodHistory = [Pg.project(saved)];
  const view = F.recommend(data.plan, x.asOf, F.budgetRecommendInputs(data)).payPeriodViews.find(period => period.role === 'active');
  const bill = view.bills.find(row => /minimum|travel/.test(row.id));
  return { surplus: view.stackSummary.surplus.amount, left: bill ? bill.remaining : null };
}
let checks = 0;
const same = (got, want, label) => { assert.deepEqual(got, want, label); checks++; console.log('  PASS  ' + label + ': ' + JSON.stringify(want)); };

for (const card of ['mbna', 'travelvisa']) {
  // The payment lies in the period before. Paydays Nov 6, Nov 20 and Dec 4; 60 due Nov 30; the statement closed Nov 9.
  const wages = ['2026-11-06', '2026-11-20', '2026-12-04'].flatMap((date, i) => [['bills', -1000, date, 'cash',
    { id: 40000 + i, payee: 'Invented employer', original_name: 'Invented employer', category_name: 'Payroll', is_income: true }], ['bills', 150, date, 'purchase', { id: 50000 + i }]]);
  const november = (rows, day, read) => {
    const x = input(card, [...wages, ...rows], { day, start: '2026-11-06', due: '2026-11-30', minimum: 60, read: read && read <= day ? read : null, closeDay: 9 });
    x.identity = { rules: [{ eventId: 'payroll', payeePattern: 'Invented employer', atlasAccountId: 'chequing-a', direction: 'credit' }], billPaymentPayees: [] };
    x.data.plan.income[0].payeePattern = 'Invented employer';
    x.data.plan.startingCash.breakdown[0].value = 2000; x.payload.accounts[0].balance += 1500;
    x.payload.categories = [{ id: 108, name: 'Payroll', is_income: true }];
    x.accountMap.scope = 'acceptance'; x.periods = [];
    return x;
  };
  const close = (rows, day, read) => { const x = november(rows, day, read);
    return History.captureClosing({ data: x.data, payload: x.payload, accountMap: x.accountMap, identity: x.identity, periods: [] }, { now: () => new Date(x.payload.fetchedAt) }); };
  const closed = saved => saved.content.publication.closeStackSurplus.amount, later = sent(card, 60, '2026-11-30');
  for (const [label, rows, read, before, middle] of [
    ['100 on Nov 16, read Nov 23', [sent(card, 100, '2026-11-16')], '2026-11-23', 750, 790],
    ['40 on Nov 16, read Nov 23', [sent(card, 40, '2026-11-16')], '2026-11-23', 810, 790],
    ['100 on Nov 16, read that day', [sent(card, 100, '2026-11-16')], '2026-11-16', 750, 790],
    ['100 on Nov 16, read the day before', [sent(card, 100, '2026-11-16')], '2026-11-15', 750, 850],
    ['40 on Nov 16, read the day before', [sent(card, 40, '2026-11-16')], '2026-11-15', 810, 830],
    ['100 on Nov 16, no reading', [sent(card, 100, '2026-11-16')], null, 750, 850],
    ['100 from Savings on Nov 16, read Nov 23', [sent(card, 100, '2026-11-16', 'savings')], '2026-11-23', 850, 790],
    ['100 on Nov 23, read that day', [sent(card, 100, '2026-11-23')], '2026-11-23', 850, 690],
    ['120 bought and 100 sent by Nov 23, read that day', [bought(120, '2026-11-21'), sent(card, 100, '2026-11-23')], '2026-11-23', 850, 690]]) {
    const name = card + ', ' + label, saved = close(rows, '2026-11-20', read), after = middle > 790 ? 790 : middle;
    same(page(november(rows, '2026-11-18', read)).surplus, before, name + ', the period before');
    same(closed(saved), before, name + ', its close');
    // What was paid before the reading leaves the whole 60 due on the Bills row too.
    const now = page(november(rows, '2026-11-24', read), saved);
    same(middle > 790 ? now.surplus : now, middle > 790 ? middle : { surplus: middle, left: 60 }, name + ', on Nov 24');
    same(page(november([...rows, later], '2026-12-01', read), saved), { surplus: after, left: 0 }, name + ', after 60 more');
    // The close of the minimum's own period can't be saved yet when a payment names the statement (its Bills row has no actual): the card line alone.
    const first = [...rows, later].map(([from, amount, date, kind, extra]) => [from, amount, date, kind, extra?.notes ? { ...extra, notes: extra.notes.split('\n')[0] } : extra]);
    if (!label.startsWith('120')) same(closed(close(first, '2026-12-04', read)), after, name + ', the close');
  }
  // Two early payments, one on each side of the reading: only the later one settles the 60, whole, and 30 more on Nov 24 comes off once.
  const savings = sent(card, 100, '2026-11-12', 'savings'), bills = sent(card, 60, '2026-11-16'), again = sent(card, 30, '2026-11-24');
  for (const [label, rows, read, before, middle] of [['100 from Savings, read Nov 13, 60', [savings, bills], '2026-11-13', 790, 850], ['read Nov 11, 100 from Savings, 60', [savings, bills], '2026-11-11', 790, 850],
    ['40, read Nov 13, 60', [sent(card, 40, '2026-11-12'), bills], '2026-11-13', 750, 850], ['40, read Nov 13, 30', [sent(card, 40, '2026-11-12'), sent(card, 30, '2026-11-16')], '2026-11-13', 780, 820]]) {
    const saved = close(rows, '2026-11-20', read), name = card + ', ' + label + ' by Nov 16';
    same(closed(saved), before, name + ', the close');
    same(page(november(rows, '2026-11-24', read), saved).surplus, middle, name + ', on Nov 24');
    same(page(november([...rows, again], '2026-11-24', read), saved).surplus, 820, name + ', and 30 more');
  }
  // Everything in the minimum's own period: 60 on Sep 19, then 100 read as still owing. Due Sep 28, as of Sep 21.
  const september = (rows, read) => page(input(card, rows, { day: '2026-09-21', start: '2026-09-18', due: '2026-09-28', minimum: 100, read, closeDay: 17 }));
  const early = sent(card, 60, '2026-09-19'), more = amount => sent(card, amount, '2026-09-21');
  for (const [label, rows, reflected, counted, left, open] of [
    ['60', [early], 690, 750, 100, 40],
    ['60, and 40 after', [early, more(40)], 690, 750, 60, 0],
    ['60, and 100 after', [early, more(100)], 690, 690, 0, 0],
    ['60, and 130 after', [early, more(130)], 660, 660, 0, 0],
    ['40 bought, 60', [bought(40, '2026-09-18'), early], 730, 790, 100, 40],
    ['120 bought, 60', [bought(120, '2026-09-18'), early], 810, 850, 100, 40],
    ['60 from Savings', [sent(card, 60, '2026-09-19', 'savings')], 750, 810, 100, 40],
    ['60 from Savings and 60 from Bills', [sent(card, 60, '2026-09-19', 'savings'), early], 690, 790, 100, 0]]) {
    for (const [read, surplus, owing, when] of [['2026-09-20', reflected, left, 'read the day after'], ['2026-09-19', reflected, left, 'read that day'],
      ['2026-09-18', counted, open, 'read the day before'], [null, counted, open, 'no reading']]) same(september(rows, read), { surplus, left: owing }, card + ', ' + label + ', ' + when);
  }
  // Two payments before the reading: the 100 stands beside them once.
  same(september([sent(card, 30, '2026-09-18'), sent(card, 30, '2026-09-19')], '2026-09-20').surplus, 690, card + ', 30 and 30, read the day after');
  // With the first line alone the figures are the same. With the second one alone the payment stays unnamed: never above them.
  const plain = (amount, date) => sent(card, amount, date, 'bills', ''), alone = (amount, date) => { const row = sent(card, amount, date); row[4].notes = line(card, date); return row; };
  for (const [read, want] of [['2026-09-20', 690], ['2026-09-18', 750]]) for (const [label, rows] of [['60', form => [form(60, '2026-09-19')]], ['60, and 40 after', form => [form(60, '2026-09-19'), form(40, '2026-09-21')]]]) {
    same(september(rows(plain), read).surplus, want, card + ', ' + label + ', the card line alone, read ' + read);
    assert.ok(september(rows(alone), read).surplus <= want, card + ', ' + label + ', the minimum line alone, read ' + read); checks++;
  }
  // The ledger only guesses the card by its amount: the cash left Bills all the same.
  const guess = sent(card, 60, '2026-09-19', 'bills', ' (by amount)');
  for (const [read, surplus] of [['2026-09-20', 690], ['2026-09-19', 690], ['2026-09-18', 750], [null, 750]]) same(september([guess], read).surplus, surplus, card + ', 60 by amount, read ' + (read || 'never'));
  same(september([bought(40, '2026-09-18'), guess], '2026-09-20').surplus, 730, card + ', 40 bought, 60 by amount, read the day after');
  same(september([bought(40, '2026-09-18'), guess], '2026-09-18').surplus, 790, card + ', 40 bought, 60 by amount, read the day before');
  same(september([sent(card, 130, '2026-09-19', 'bills', ' (by amount)')], '2026-09-18').surplus, 720, card + ', 130 by amount, read the day before');
  // Savings pays 60 of the 100 after the reading, Bills had paid 60 before it: never above 1000 - 150 - 60 - 40.
  assert.ok(september([early, sent(card, 60, '2026-09-21', 'savings')], '2026-09-20').surplus <= 750, card + ', Savings after the reading'); checks++;
}
console.log(checks + ' checks');
