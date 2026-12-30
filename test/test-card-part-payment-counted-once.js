'use strict';
/* A part payment of a card's minimum, sent from Bills without a note, comes off Surplus once.
 * The bank's text or the exact minimum category names the one card it went to, so it is that card's payment and stands inside the minimum
 * Credit holds for it: 60 paid of 160 leaves 100 to pay, 160 in all (Amendments 3.3 item 2 and 3.8). A payment nothing names stays
 * unassigned and comes off beside the minimum, as before; amount and date alone name nothing. Surplus is always a number (3.3 item 1).
 *
 * Invented world (test/fixtures/card-coverage-aggregate-world.js, as of 2026-09-20): pay 1,000, Budget 150, one card with 160 due.
 * MBNA is a pay-down card, Travel Visa an everyday card. By hand: Surplus = 1000 - 150 - the larger of 160 and what the card was paid.
 * Money from Savings takes nothing off. Named, it pays its part of the 160, and Bills holds only the rest (Amendment 3.11).
 *
 * `node test/test-card-part-payment-counted-once.js`
 */
const assert = require('node:assert/strict');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const { withInventedCards } = require('./lib/invented-card-evidence');
const F = require('../public/forecast'), Live = require('../scripts/live-plan');

const PLAIN = 'AB123 TFR-TO C/C', rule = 'aggregate-per-card-per-pay-period';
const opening = { asOf: '2026-09-18', confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] };
const CARD = { mbna: { id: 171, category: 'Minimum payment - Amazon Mastercard', bank: 'MBNA M/C', note: 'MBNA', mark: 'Amazon Mastercard' },
  travelvisa: { id: 173, category: 'Minimum payment - TD Travel Visa', note: 'Travel Visa', mark: 'TD Travel Visa' } };
const paid = (card, amount, how, extra = {}, account = 'bills', date = null) => {
  const text = how === 'bank' ? CARD[card].bank : PLAIN;
  return [account, amount, date, 'cash', { payee: text, original_name: text, category_name: 'Credit Card Payment',
    ...(how === 'category' ? { category_id: CARD[card].id, category_name: CARD[card].category } : {}),
    ...(how === 'note' ? { notes: 'card payment: ' + CARD[card].note } : {}), ...extra }];
};
function read(card, rows, { minimum = 160, asOf, due, edit, identity } = {}) {
  const w = world(rows, { card, asOf, minimumDate: due, identity, policy: { rule, opening, ...(card === 'mbna' ? { payDownOnly: ['mbna', 'triangle'] } : {}) }, edit: x => {
    x.data.plan.obligations[0].amount = minimum;
    x.payload.transactionWindow.startDate = '2026-09-18';
    x.payload.accounts[2].balance += 1000;
    for (const account of x.payload.accounts) account.last_fetch = account.plaid_last_successful_update = account.updated_at;
    x.payload.categories = [...(x.payload.categories || []), ...Object.values(CARD).map(({ id, category }) => ({ id, name: category,
      archived: false, is_income: false, is_group: false, exclude_from_totals: true, exclude_from_budget: true }))];
    edit?.(x, x.data.plan.obligations[0]);
  } });
  const { data } = Live.fromObservation(w);
  data.debts = withInventedCards(w.asOf, data.debts);
  const advice = F.recommend(data.plan, w.asOf, F.budgetRecommendInputs(data));
  const { surplus, credit } = advice.payPeriodViews.find(period => period.role === 'active').stackSummary;
  const row = credit.lines.find(line => line.id === card).creditRow;
  return { surplus: surplus.amount, row: [row.paid, row.total], unassigned: credit.unconfirmedPayments.map(payment => payment.amount) };
}
let checks = 0;
const same = (got, want, label) => { assert.deepEqual(got, want, label); checks++; console.log('  PASS  ' + label + ': ' + JSON.stringify(want)); };
const once = (surplus, sent, minimum = 160) => ({ surplus, row: [sent, minimum], unassigned: [] });
const beside = (surplus, unassigned) => ({ surplus, unassigned });
const left = got => ({ surplus: got.surplus, unassigned: got.unassigned });
const late = { asOf: '2026-10-06', due: '2026-10-05' };
const bought = ['card', 120, null, 'purchase'];

for (const [card, how] of [['mbna', 'bank'], ['mbna', 'category'], ['travelvisa', 'category']]) {
  const name = card + ' named by ' + how + ', ', pay = (amount, ...rest) => paid(card, amount, how, ...rest), noted = (amount, date) => paid(card, amount, 'note', {}, 'bills', date);
  // Inside the minimum: 1000 - 150 - 160.
  same(read(card, [pay(60)]), once(690, 60), name + '60 of 160');
  same(read(card, [pay(159.99)]), once(690, 159.99), name + '159.99 of 160');
  same(read(card, [pay(60), pay(100)]), once(690, 160), name + '60, then the other 100');
  same(read(card, [noted(100), pay(60)]), once(690, 160), name + '100 with a note and 60 without');
  same(read(card, [bought, pay(40)], { minimum: 120 }), once(850, 40, 120), name + '40 of 120 bought inside the Budget');
  // The pay is late: 0 - 150 - 160. The figure stands; and once the minimum was met before payday, the 60 is money beyond it: 0 - 150 - 60.
  same(read(card, [pay(60, {}, 'bills', '2026-10-06')], late), once(-310, 60), name + '60, the pay is late');
  assert.equal(read(card, [noted(160, '2026-10-01'), pay(60, {}, 'bills', '2026-10-06')], late).surplus, -210, name + 'met before payday'); checks++;
  // Beside a payment from Savings: 1000 - 150 - 160 while no card is known for it. Named, it leaves Bills 100, and 60 of that is paid.
  const saved = (amount, by, date) => paid(card, amount, by, {}, 'savings', date);
  same(left(read(card, [saved(60, 'none'), pay(60)])), beside(690, [60]), name + '60, and 60 from Savings without a name');
  same(read(card, [saved(60, 'note'), pay(60)]), once(750, 120), name + '60, and 60 from Savings with a note');
  same(read(card, [saved(60, 'category'), pay(100)]), once(750, 160), name + '100, and 60 from Savings by category');
  same(read(card, [saved(160, 'note'), pay(60)]).surplus, 790, name + '60, and Savings paid the whole 160');
  same(read(card, [saved(60, 'note', '2026-10-06'), pay(60, {}, 'bills', '2026-10-06')], late), once(-250, 120), name + '60, and 60 from Savings with a note, the pay is late');
  if (how === 'bank') same(read(card, [saved(60, 'none', '2026-10-06'), pay(60, {}, 'bills', '2026-10-06')], late).surplus, -310, name + '60, and 60 from Savings without a name, the pay is late');
  // Not the card's part payment of one known minimum: off beside the minimum, as before.
  same(left(read(card, [pay(60, {}, 'weekly')])), beside(630, [60]), name + '60 from Weekly');
  same(left(read(card, [pay(60, { notes: 'card payment: TD Cash Back Visa' })])), beside(630, [60]), name + '60, the note names another card');
  same(left(read(card, [pay(60, { notes: 'card payment: some card' })])), beside(630, [60]), name + '60, the note names a card nobody knows');
  same(left(read(card, [pay(60, { notes: 'minimum: ' + CARD[card].mark + ', 2026-10-17 statement' })])), beside(630, [60]), name + '60, marked for the next statement');
  same(left(read(card, [pay(60)], { edit: (x, row) => x.data.plan.obligations.push({ ...row, id: 'second', amount: 40 }) })), beside(how === 'bank' ? 650 : 590, [60]), name + 'two known minimums'); // the bank names the card: 60 of the 200
  same(left(read(card, [pay(60)], { edit: (x, row) => { row.sentPayments = [{ scheduledDate: row.date, amount: 160, currency: 'cad', intent: 'minimum', confirmed: true, pending: false, postedOn: '2026-09-19', source: 'Invented' }]; } })),
    beside(630, [60]), name + 'the 160 is recorded as sent');
  same(left(read(card, [pay(60, {}, 'bills', '2026-09-19')], { minimum: 100, due: '2026-09-28', edit: (x, row) => {
    row.statementOccurrences = [{ scheduledDate: row.date, dueDate: row.date, minimum: 100, currency: 'cad', confidence: 'confirmed', paymentsReflectedThrough: '2026-09-19' }]; } })),
    beside(690, [60]), name + 'the issuer read 100 still owing after the 60');
  // The same payment on the same day without that reading: the 100 is the statement's own, and the 60 counts toward it. 1000 - 150 - 100.
  same(read(card, [pay(60, {}, 'bills', '2026-09-19')], { minimum: 100, due: '2026-09-28' }), once(750, 60, 100), name + '100 is the statement\'s own minimum, 60 of it paid');
  same(left(read(card, [pay(60, {}, 'bills', '2026-09-18')], { due: '2026-09-28', edit: x => { x.data.debts[0].statementCloseDay = 19; } })), beside(630, [60]), name + '60 the day before the statement');
}
same(left(read('mbna', [paid('mbna', 60, 'category')], { edit: (x, row) => { row.confidence = 'estimated'; } })), beside(630, [60]), 'mbna, a planned minimum');
// The card's own ledger counts what the bank's text names, so more than the minimum is right too: 1000 - 150 - 170; and 40 of 120 bought with 25 due.
same(read('mbna', [paid('mbna', 170, 'bank')]), once(680, 170), 'mbna named by bank, 170 for 160');
same(read('mbna', [paid('mbna', 60, 'bank'), paid('mbna', 110, 'bank')]), once(680, 170), 'mbna named by bank, 60 and 110');
same(read('mbna', [bought, paid('mbna', 40, 'bank')], { minimum: 25 }), once(850, 40, 120), 'mbna named by bank, 40 with 25 due and 120 bought');
// By category only, what does not fit inside the minimum is never placed: never above 1000 - 150 - 170.
assert.ok(read('mbna', [paid('mbna', 60, 'category'), paid('mbna', 110, 'category')]).surplus <= 680, 'mbna named by category, 60 and 110'); checks++;
for (const card of ['mbna', 'travelvisa']) {
  same(left(read(card, [paid(card, 60, 'none')])), beside(630, [60]), card + ', nothing names it');
  same(left(read(card, [paid(card, 60, 'none'), paid(card, 100, 'none')])), beside(530, [60, 100]), card + ', nothing names the two');
}
const other = { payee: 'CAN TIRE MC', original_name: 'CAN TIRE MC' }, both = { payee: 'MBNA CAN TIRE MC', original_name: 'MBNA CAN TIRE MC' };
same(left(read('mbna', [paid('mbna', 60, 'category', other)])), beside(630, [60]), 'the bank text names another card than the category');
same(left(read('mbna', [paid('mbna', 60, 'none', both)])), beside(630, [60]), 'the bank text names two cards');
// The pay is late: money that came back unnamed leaves the figure standing; one identity twice cannot be read, so no figure, as before.
const now = (amount, how, extra) => paid('mbna', amount, how, extra, 'bills', '2026-10-06');
same(read('mbna', [now(60, 'category'), now(-30, 'none')], late).surplus, -310, 'the pay is late, 60 named and 30 came back unnamed');
same(read('mbna', [now(60, 'bank', { id: 777 }), now(60, 'bank', { id: 777 })], late).surplus, null, 'the pay is late, one identity twice');
// Late, and the ledger's own rule took the whole payment for the minimum: 160 of 160 is covered by what Credit holds; of 170 the 10 beyond
// it comes off once: 0 - 150 - 170.
const travel = { ...late, identity: { rules: [{ eventId: 'travelvisa-minimum', payeePattern: PLAIN, atlasAccountId: 'chequing-a', direction: 'debit' }], billPaymentPayees: [] } };
same(read('travelvisa', [paid('travelvisa', 160, 'category', {}, 'bills', '2026-10-06')], travel).surplus, -310, 'the pay is late, the whole minimum paid');
same(read('travelvisa', [paid('travelvisa', 170, 'category', {}, 'bills', '2026-10-06')], travel).surplus, -320, 'the pay is late, 170 paid and 160 held');
// Savings paid a part, and Bills the whole minimum by the exact category: all of the 160 left Bills and comes off, whatever Savings paid beside it.
const savings = (amount, how = 'note', date = null) => paid('travelvisa', amount, how, {}, 'savings', date), whole = paid('travelvisa', 160, 'category');
for (const [rows, surplus, label] of [[[savings(60), whole], 690, '60'], [[savings(60, 'category'), whole], 690, '60 by category'], [[savings(100), whole], 690, '100'], [[savings(160), whole], 690, '160'],
  [[whole, savings(60)], 690, '60 after it'], [[savings(60), savings(100), whole], 690, '60 and 100'], [[savings(60), paid('travelvisa', 160, 'note')], 690, '60, Bills by note'],
  [[savings(60)], 750, '60, nothing from Bills'], [[savings(160)], 850, '160, nothing from Bills'], [[savings(60), savings(40)], 790, '60 and 40, nothing from Bills'],
  [[savings(100), paid('travelvisa', 100, 'note')], 750, '100, then 100 from Bills by note'], [[savings(100), paid('travelvisa', 160, 'category', { notes: 'card payment: Travel Visa' })], 690, '100, then 160 from Bills by note and category'],
  [[savings(100), paid('travelvisa', 160, 'category', { notes: 'card payment: Travel Visa\nminimum: TD Travel Visa, 2026-09-03 statement' })], 690, '100, then 160 from Bills by both lines and category'],
  [[savings(100, 'note', '2026-09-18'), whole, ['card', -160, null, 'credit']], 690, '100 on Sep 18, then 160 by category that the card shows too'],
  [[savings(100, 'note', '2026-09-18'), whole, ['card', -100, '2026-09-18', 'credit'], ['card', -160, null, 'credit']], 690, '100 on Sep 18, then 160 by category, the card shows both']]) same(read('travelvisa', rows, { identity: travel.identity }).surplus, surplus, 'travelvisa, from Savings ' + label);
// The 160 of the period before, paid by category then, says nothing about the next 160, of which Savings paid 60: 0 - 150 - 100.
same(read('travelvisa', [paid('travelvisa', 160, 'category', {}, 'bills', '2026-09-20'), paid('travelvisa', 60, 'note', {}, 'savings', '2026-10-06')], { asOf: '2026-10-06', due: '2026-09-20',
  identity: travel.identity, edit: (x, row) => x.data.plan.obligations.push({ ...row, id: 'next', date: '2026-10-05' }) }).surplus, -250, 'travelvisa, the minimum before by category, from Savings 60 of the next');
// Two payments that both carry the card and the same statement: the minimum is met once, the rest is extra once.
for (const card of ['mbna', 'travelvisa']) for (const day of ['2026-09-03', '2026-09-17']) for (const [first, second, surplus] of [[100, 60, 690], [60, 60, 690], [160, 60, 630], [100, 100, 650]]) {
  const stated = amount => paid(card, amount, 'none', { notes: 'card payment: ' + CARD[card].note + '\nminimum: ' + CARD[card].mark + ', ' + day + ' statement' });
  same(read(card, [stated(first), stated(second)]).surplus, surplus, card + ', ' + first + ' and ' + second + ' for the statement of ' + day);
}
console.log(checks + ' checks');
