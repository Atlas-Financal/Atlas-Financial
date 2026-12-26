'use strict';
/* Issue 2596: while a credit on a card waits to be identified, the opened card sheet's Still owing counts what is still unpaid from the period
 * before. By hand, always: bought before and not paid then + bought now - sent now. A waiting credit is neither a payment nor a refund, so it
 * takes nothing off, posted or pending. What the card received from an unknown sender comes off what was bought before. Money that left the bank counts as sent (OD-043), before and now, with or without a receipt on the card.
 * A payment that names no card may or may not be this card's: with something unpaid from before nobody knows what is left, a dash.
 * Through the real refresh, everything invented. The Surplus of this household is 120, less 10 for a payment that names no card and 40 for one to another card,
 * and 120 - 25 = 95 with nothing bought now, where the card's own minimum of 25 comes off (3.8). The row, the sheet's Spent and its Paid back say what they said before.
 * `node test/test-card-sheet-unpaid-before-beside-credit.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
const NOTE = 'card payment: Travel Visa';
const row = (acct, day, amount, more) => ({ acct, date: '2026-10-' + day, cents: amount * 100, cat: 'Transfer', payee: 'PAYMENT - THANK YOU', from: at('2026-10-' + day, 8), ...more });
const bought = (day, amount) => row('travelvisa', day, amount, { cat: 'Groceries', payee: 'Invented Grocer' });
const left = (day, amount, more) => row('chequing-a', day, amount, { notes: NOTE, payee: 'TV123 TFR-TO C/C', ...more });
const received = (day, amount, more) => row('travelvisa', day, -amount, more);
const sent = (day, amount) => [left(day, amount), received(day, amount)];
const noNote = (day, amount) => [left(day, amount, { notes: null }), received(day, amount)];
const waiting = row('travelvisa', '07', -30, { cat: null, payee: 'Invented Grocer', pending: true });
const unknown = amount => left('01', amount, { notes: null, payee: 'BILL PMT VISA ONLINE' });
const noCard = row('chequing-a', '08', 10, { payee: 'TV999 TFR-TO C/C' });
const E = bought('01', 60), B = bought('05', 100), S = sent('07', 25);
// Bought and paid two periods ago, or given back by the shop then: nothing is unpaid from before.
const on = (date, r) => ({ ...r, date, from: at(date, 8) });
const PAID = sent('01', 60).map(r => on('2026-09-10', r)), PAID17 = sent('01', 60).map(r => on('2026-09-17', r));
const REFUND = on('2026-09-10', row('travelvisa', '01', -60, { cat: 'Groceries', payee: 'Invented Grocer' }));
const posted30 = { ...waiting, pending: false }, coming = { ...bought('09', 40), pending: true };
// [name, rows, the row's pair, the sheet's Paid back, Still owing, Surplus, the card's own balance, the day of that balance]
const CASES = [
  ['200 before, 25 sent', [bought('01', 200), B, ...S, waiting], [25, 100], 25, 200 + 100 - 25],
  ['60 before, 25 sent', [E, B, ...S, waiting], [25, 100], 25, 60 + 100 - 25],
  ['60 before, 10 of it paid then, 40 on its way', [E, ...sent('01', 10), B, left('09', 40, { pending: true }), waiting], [40, 100], 40, 60 - 10 + 100 - 40],
  ['60 before, 10 of it paid then without a receipt', [E, left('01', 10), B, left('09', 40, { pending: true }), waiting], [40, 100], 40, 60 - 10 + 100 - 40],
  ['60 before, 25 sent and 40 on its way', [E, B, ...S, left('09', 40, { pending: true }), waiting], [65, 100], 65, 60 + 100 - 25 - 40],
  ['60 before, 100 on its way', [E, B, left('09', 100, { pending: true }), waiting], [100, 100], 100, 60 + 100 - 100],
  ['60 before, 100 sent without a receipt', [E, B, left('07', 100), waiting], [100, 100], 100, 60 + 100 - 100],
  ['60 before, 100 sent and its receipt pending', [E, B, left('07', 100), received('08', 100, { pending: true })], [100, 100], 100, 60 + 100 - 100],
  ['60 before, 100 sent and its receipt pending, a credit waiting', [E, B, left('07', 100), received('08', 100, { pending: true }), waiting], [100, 100], 100, 60 + 100 - 100],
  ['60 before, a posted credit nobody has named and none pending', [E, B, ...S, row('travelvisa', '08', -10, { cat: 'Groceries', payee: 'Invented Grocer' })], [25, 100], 25, 60 + 100 - 25],
  ['60 before, a posted credit nobody has named', [E, B, ...S, row('travelvisa', '08', -10, { cat: 'Groceries', payee: 'Invented Grocer' }), waiting], [25, 100], 25, 60 + 100 - 25],
  // The card received a payment and no account of the household explains it: Paid back says nothing of it (OD-043), but the card owes that much
  // less, whoever sent it. It comes off what was bought before, never below zero; what is over says nothing of what was bought now.
  ['60 before, 40 received from nobody known', [E, B, ...S, received('08', 40), waiting], [25, 100], 25, 60 - 40 + 100 - 25],
  ['60 before, 60 sent then under a name nobody knows, received now', [E, unknown(60), B, ...S, received('03', 60), waiting], [25, 100], 25, 60 - 60 + 100 - 25],
  ['60 before, 40 sent then under a name nobody knows, received now', [E, unknown(40), B, ...S, received('03', 40), waiting], [25, 100], 25, 60 - 40 + 100 - 25],
  ['60 before, 100 sent then under a name nobody knows, received now', [E, unknown(100), B, ...S, received('03', 100), waiting], [25, 100], 25, 0 + 100 - 25],
  ['60 before, two receipts from nobody known', [E, B, ...S, received('03', 20), received('08', 30), waiting], [25, 100], 25, 60 - 20 - 30 + 100 - 25],
  // A pending receipt is not on the card yet. A credit nobody has named may be a refund: no payment.
  ['60 before, 40 from nobody known still pending', [E, B, ...S, received('08', 40, { pending: true }), waiting], [25, 100], 25, 60 + 100 - 25],
  ['60 before, 40 from nobody known beside a credit nobody has named', [E, B, ...S, received('08', 40), row('travelvisa', '09', -10, { cat: 'Groceries', payee: 'Invented Grocer' }), waiting],
    [25, 100], 25, 60 - 40 + 100 - 25],
  // The receipt of money already counted as sent, more than three days late: once.
  ['200 before, 60 sent then and received ten days later', [bought('01', 200), on('2026-09-28', left('01', 60)), B, ...S, received('08', 60), waiting], [25, 100], 25, 200 - 60 + 100 - 25],
  ['60 before, 25 sent now and received a week later', [E, B, left('05', 25), received('12', 25), waiting], [25, 100], 25, 60 + 100 - 25],
  // The same with a payment still pending at the bank, for the amount the card received, a little more, or less. One pending to another card is not it.
  ['200 before, 40 sent and pending, received a week later', [bought('01', 200), B, left('05', 40, { pending: true }), received('12', 40), waiting], [40, 100], 40, 200 + 100 - 40],
  ['200 before, 40 pending and 39 received', [bought('01', 200), B, left('08', 40, { pending: true }), received('08', 39), waiting], [40, 100], 40, 200 + 100 - 40],
  ['200 before, 40 pending, 60 received', [bought('01', 200), B, left('05', 40, { pending: true }), received('12', 60), waiting], [40, 100], 40, 200 - (60 - 40) + 100 - 40],
  ['200 before, 30 from nobody known, 40 pending to another card', [bought('01', 200), B, ...S, left('05', 40, { pending: true, notes: 'card payment: TD Cash Back Visa' }), received('08', 30), waiting], [25, 100], 25, 200 - 30 + 100 - 25, 120 - 40],
  // The card owed only 20 when the period began, 50 with the waiting credit put back: 60 cannot have been unpaid, and the sheet says what it said.
  ['60 before, 40 received from nobody known, a card that owed 20', [E, B, ...S, received('08', 40), waiting], [25, 100], 25, 100 - 25, 120, 20 + 100 - 25 - 40],
  // Here the row prints all of the money sent while the current-purchase repayment is smaller (issue 2496): the same sum.
  ['200 before, 100 sent', [bought('01', 200), B, ...sent('07', 100), waiting], [100, 100], 100, 200 + 100 - 100],
  ['60 before, 100 sent', [E, B, ...sent('07', 100), waiting], [100, 100], 100, 60 + 100 - 100],
  ['60 before, 60 sent', [E, B, ...sent('07', 60), waiting], [60, 100], 60, 60 + 100 - 60],
  ['200 before, 300 sent', [bought('01', 200), B, ...sent('07', 300), waiting], [300, 100], 300, 200 + 100 - 300],
  ['60 paid before, 40 sent without a note', [E, ...sent('01', 60), B, ...noNote('07', 40), waiting], [40, 100], 40, 60 - 60 + 100 - 40],
  // Then 60 arrived on the card and nobody knows who sent it: whether anything is unpaid from before is not known, so a dash.
  ['60 before and 60 received then from nobody known, 40 sent without a note', [E, received('01', 60), B, ...noNote('07', 40), waiting], [40, 100], 40, null],
  ['history already received', [...PAID, E, B, ...S, received('08', 60), waiting], [25, 100], 25, 60 - 60 + 100 - 25],
  ['history one old debit, two receipts now', [on('2026-09-10', left('01', 60)), E, B, ...S, received('08', 60), received('12', 60), waiting], [25, 100], 25, 60 - 60 + 100 - 25],
  ['history two old debits, one received then, one now', [...PAID, on('2026-09-14', left('01', 60)), E, B, ...S, received('08', 60), waiting], [25, 100], 25, 60 + 100 - 25],
  ['guard older sent alone', [on('2026-09-10', left('01', 60)), E, B, ...S, received('08', 60), waiting], [25, 100], 25, 60 + 100 - 25],
  ['guard minimum remainder', [E, ...sent('07', 50), waiting], [0, 0], 0, 60 - 50, 95],
  ['60 before, nothing bought now', [E, ...S, waiting], [0, 0], 0, 60 - 25, 95],
  ['200 before, nothing bought now', [bought('01', 200), ...S, waiting], [0, 0], 0, 200 - 25, 95],
  ['60 before, beside a payment with no card', [E, B, ...S, noCard, waiting], [25, 100], 25, null, 110],
  // The 60 was paid in its own period: nothing of it is owed now, and the sheet says what it said.
  ['60 paid before', [E, ...sent('01', 60), B, ...S, waiting], [25, 100], 25, 60 - 60 + 100 - 25],
  ['60 paid before without a receipt', [E, left('01', 60), B, ...S, waiting], [25, 100], 25, 60 - 60 + 100 - 25],
  ['60 paid before without a receipt, no credit waiting', [E, left('01', 60), B, ...S], [25, 100], 25, 60 - 60 + 100 - 25],
  ['60 paid before, beside a payment with no card', [E, ...sent('01', 60), B, ...S, noCard, waiting], [25, 100], 25, 60 - 60 + 100 - 25, 110],
  ['nothing before', [B, ...S, waiting], [25, 100], 25, 100 - 25],
  // The card itself owes 20, so the 60 - 25 = 35 still unpaid from before cannot be right: the sheet says what it said.
  ['60 before, a card that owes only 20', [E, B, ...S, waiting], [25, 100], 25, 100 - 25, 120, 20],
  // The balance holds what is posted. What the card owed when the period began is the balance less what was posted since: 75 - 100 + 25 = 0,
  // so the 60 is not unpaid, and 135 - 100 + 25 = 60, so it is.
  ['60 paid two periods ago', [...PAID, E, B, ...S, waiting], [25, 100], 25, 60 - 60 + 100 - 25, 120, 75],
  ['60 paid the day before it was bought, a period earlier', [...PAID17, on('2026-09-18', E), B, ...S, waiting], [25, 100], 25, 60 - 60 + 100 - 25, 120, 75],
  ['60 given back by the shop two periods ago', [REFUND, E, B, ...S, waiting], [25, 100], 25, 60 - 60 + 100 - 25, 120, 75],
  ['60 before, the card owes just that', [E, B, ...S, waiting], [25, 100], 25, 60 + 100 - 25, 120, 60 + 100 - 25],
  // A purchase still pending is not in the balance.
  ['60 before, 40 bought and pending', [E, B, coming, ...S, waiting], [25, 140], 25, 60 + 140 - 25, 120, 60 + 100 - 25],
  ['60 paid two periods ago, 40 bought and pending', [...PAID, E, B, coming, ...S, waiting], [25, 140], 25, 140 - 25, 120, 100 - 25],
  // Sent and not received: the balance still holds the 25, or the bank has taken it off already.
  ['60 before, 25 sent and not received', [E, B, left('07', 25), waiting], [25, 100], 25, 60 + 100 - 25, 120, 60 + 100],
  ['60 before, 25 sent and not received, off the balance already', [E, B, left('07', 25), waiting], [25, 100], 25, 60 + 100 - 25, 120, 60 + 100 - 25],
  ['60 paid two periods ago, 25 sent and not received', [...PAID, E, B, left('07', 25), waiting], [25, 100], 25, 100 - 25, 120, 100],
  ['60 paid two periods ago, 25 sent and not received, off the balance already', [...PAID, E, B, left('07', 25), waiting], [25, 100], 25, 100 - 25, 120, 100 - 25],
  // The credit of 30 off the balance already, pending and posted.
  ['60 before, the pending credit off the balance already', [E, B, ...S, waiting], [25, 100], 25, 60 + 100 - 25, 120, 60 + 100 - 25 - 30],
  ['60 paid two periods ago, the pending credit off the balance already', [...PAID, E, B, ...S, waiting], [25, 100], 25, 100 - 25, 120, 100 - 25 - 30],
  ['60 before, the credit posted', [E, B, ...S, posted30], [25, 100], 25, 60 + 100 - 25, 120, 60 + 100 - 25 - 30],
  ['60 paid two periods ago, the credit posted', [...PAID, E, B, ...S, posted30], [25, 100], 25, 100 - 25, 120, 100 - 25 - 30],
  ['60 before, the credit posted, 25 sent and not received, both off the balance already', [E, B, left('07', 25), posted30], [25, 100], 25, 60 + 100 - 25, 120, 60 + 100 - 25 - 30],
  // A balance of an earlier day: nobody knows which purchases it holds, so it says nothing against the 60.
  ['60 before, a balance of Oct 4 without the purchases', [E, B, ...S, waiting], [25, 100], 25, 60 + 100 - 25, 120, 1, '2026-10-04'],
  ['60 before, a balance of Oct 10', [E, B, ...S, waiting], [25, 100], 25, 60 + 100 - 25, 120, 60 + 100 - 25, '2026-10-10'],
  // Nothing sent now. A pending credit can still turn out to be a payment on its way, so the sheet prints no Paid back and no Still owing.
  ['60 before, nothing sent and the credit pending', [E, B, waiting], [0, 100], null, null, 120, 60 + 100],
  ['60 before, nothing sent and the credit posted', [E, B, posted30], [0, 100], 0, 60 + 100, 120, 60 + 100 - 30],
  ['60 paid two periods ago, nothing sent and the credit posted', [...PAID, E, B, posted30], [0, 100], 0, 100, 120, 100 - 30],
];
const money = value => (value === null ? '\u2014' : '$' + value);
async function read(rows, balance, day) {
  const t = at('2026-10-14', 12), household = rowsFor({ drop: e => e.kind === 'cardpay' && e.econ.card === 'travelvisa', rows: () => rows });
  const snapshot = H.snapshot(household, t - 600000);
  const card = snapshot.accounts.find(account => account.name === 'Invented travelvisa');
  if (balance) card.balance = balance.toFixed(2);
  if (day) card.last_fetch = card.plaid_last_successful_update = card.balance_last_update = H.iso(at(day, 12));
  return (await driver.session().refresh(H.canonical(), H.iso(t), snapshot)).data;
}
async function main() {
  await driver.ready;
  // The first reading of a process loads modules on the way and is dropped for it.
  await read([]);
  let failed = 0;
  for (const [name, rows, pair, back, owing, surplus = 120, balance, day] of CASES) {
    if (process.argv[2] && !name.includes(process.argv[2])) continue;
    const data = await read(rows, balance, day), s = driver.advise(data).payPeriodViews.find(v => v.role === 'active').stackSummary;
    const page = await loadStackPage({ data }), line = s.credit.lines.find(l => l.id === 'travelvisa');
    if (name === 'guard minimum remainder') {
      // This household has no qualified split during a hold. Supply the review's known minimum to the actual sheet.
      const figure = amount => ({ amount, trust: 'calculated', reasons: [] });
      const shown = { ...line, cardActivityHold: false, state: 'active', spent: figure(0), minimum: figure(25), minimumRemainder: figure(25), minimumPaid: figure(0), transactions: [] };
      const html = page.sandbox.StackCredit.sheetHtml(shown, { esc: String, date: String, txMoney: String, head: () => '' });
      assert.match(stripMarkup(html).replace(/\s+/g, ' '), /Minimum \$25 .*Still owing \$25/);
    }
    const text = stripMarkup(page.sandbox.StackSheet.html(page.context(), 'card:travelvisa')).replace(/\s+/g, ' ');
    const got = { row: [line.creditRow.paid, line.creditRow.total], sheet: text.match(/Spent \S+ Paid back \S+ .*?Still owing \S+/)?.[0], surplus: s.surplus.amount };
    const want = { row: pair, sheet: `Spent ${money(pair[1])} Paid back ${money(back)} Still owing ${money(owing)}`, surplus };
    const right = JSON.stringify(got) === JSON.stringify(want);
    if (!right) failed++;
    console.log(`  ${right ? 'PASS' : 'FAIL'}  ${name}${right ? '' : '\n        got  ' + JSON.stringify(got) + '\n        want ' + JSON.stringify(want)}`);
  }
  assert.equal(failed, 0, failed + ' cases failed');
  console.log('ok: Still owing counts what is unpaid from before while a credit waits');
}
main().then(() => { driver.close(); process.exit(0); }, error => { console.error(error.message); process.exit(1); });
