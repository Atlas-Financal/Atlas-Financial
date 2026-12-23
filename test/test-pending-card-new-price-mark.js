'use strict';
/* KNOWN RED (D759), fix before January 15, 2027. Not run by the required check.
 *
 * Seven checks, moved unchanged from test/test-pending-card-bill-exact-amount.js. World: income 1,400, Budget 400, a 9.99 card-paid bill due
 * October 13, and a pending charge from the same payee on that card and day. No earlier payment, link or note.
 *   - Six at 4.99, below the bill's price: the charge should carry the mark "possibly this bill at a new price". It carries none. No figure
 *     is wrong: 990.01, and 985.02 with the Budget used up, are held in that file.
 *   - One at exactly 9.99. THE CHECK EXPECTS THE OLDER READING, that the charge holds the bill's place. By the lead ruling D147 an exact amount
 *     alone proves nothing: once this is fixed the bill is due, the charge is spending, and this check would still be red. Replace it then with
 *     the bill due and Surplus 1,400 - 9.99 - 400 = 990.01 while the Budget has room, 1,400 - 9.99 - 409.99 = 980.02 once it is used up.
 *     Today the bill reads paid and Surplus 990.01 in both: 9.99 TOO HIGH with the Budget used up.
 *
 * When the six are green and the seventh is replaced, put them back in that file and delete this one.
 *
 * `node test/test-pending-card-new-price-mark.js` */
const H = require('./acceptance/harness.js');

const SUBSCRIPTIONS = 112, BILLS = 114;
function world(pendingAmount, v = {}) {
  const w = H.baseWorld();
  w.categories.push({ id: SUBSCRIPTIONS, name: 'Subscriptions' }, { id: BILLS, name: 'Bills' });
  w.accounts.push({ id: 'card-a', providerId: 9004, role: 'revolving-credit', collection: 'debts', label: 'Invented card', value: 0 });
  w.debts = [{ id: 'card-a', label: 'Invented card', structure: 'Revolving', secured: false, balance: 0,
    pending: 0, rate: 0, limit: 2000, statementCloseDay: 17 }];
  w.planPatch = plan => { plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period',
    opening: { asOf: '2026-10-09', confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } }; };
  w.bills = [{ id: 'stream', label: 'Invented streaming', amount: 9.99, frequency: 'monthly', day: 13,
    confidence: 'confirmed', payee: 'Invented streamer', account: 'card-a', payingAccount: 'card-a', jointCash: false,
    ...(v.settlesWhen ? { rule: { settlesWhen: v.settlesWhen } } : {}) }];
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })];
  if (v.incomplete) w.transactions.push(H.lm({ id: 700901, date: '2026-10-11', amount: 'unavailable',
    category: 'Uncategorised', account: 'chequing-b', payee: 'Invented unreadable row' }));
  if (v.usedUp) w.transactions.push(H.lm({ date: '2026-10-10', amount: 400, category: 'Groceries', account: 'chequing-b', payee: 'Invented market' }));
  w.transactions.push(H.lm({ date: '2026-10-13', amount: pendingAmount, account: 'card-a', providerAccountId: 9004,
    payee: 'Invented streamer', pending: true, ...(v.category ? { category: v.category } : {}) }));
  return w;
}
function chargeOf(w) {
  H.resetCaptures();
  const { packet, error } = H.dataOf(w);
  H.expect(error == null, 'the observation is applied');
  return packet.transactions.find(t => t && t.pending === true);
}

let checks = 0, failures = 0;
const check = (cond, msg) => { checks++; if (!cond) failures++; console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${msg}`); };
const EXACT = { settlesWhen: 'exact-scheduled-amount' };
for (const [name, variant] of [
  ['a pending charge at a lower price', {}],
  ['a pending charge at a lower price, Budget used up', { usedUp: true }],
  ['exact-amount rule: a lower-price pending charge', EXACT],
  ['exact-amount rule: a lower-price pending charge, Budget used up', { ...EXACT, usedUp: true }],
  ['incomplete evidence: a 4.99 pending charge labelled Subscriptions', { ...EXACT, category: SUBSCRIPTIONS, incomplete: true }],
  ['incomplete evidence: a 4.99 pending charge labelled Bills', { ...EXACT, category: BILLS, incomplete: true }],
]) {
  const mark = chargeOf(world(4.99, variant)).pendingPossibleCardPaidBill;
  check(!!(mark && mark.id === 'stream'), `${name}: the near-miss marker is present`);
}
const flag = chargeOf(world(9.99)).pendingMatchingCardPaidBill;
check(flag === true, `a pending charge at exactly the bill amount: the charge occupies the bill (flag ${flag})`);

console.log(`\n${failures ? 'FAIL' : 'PASS'} pending card charge beside a card-paid bill (${checks - failures}/${checks})`);
if (failures) process.exit(1);
