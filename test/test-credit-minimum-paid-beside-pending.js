'use strict';
/* Issue 2496: once a card's minimum is paid, the Credit row and the Surplus say the same about that payment. The row prints the money sent to
 * the card (OD-043), the part that went to the minimum too, also while a pending credit on the card waits to be identified. Through the real
 * refresh, everything invented. By hand, the period of Oct 2 to 15, read on Oct 14:
 *   pay 2,400 - bills 70 + 85 = 155 - mortgage 1,300 - Budget 450 + 120 + 90 + 80 + 50 = 790 - two other minimums 20 + 15 = 35, so 120.
 *   The card's own minimum of 25 comes off only where it is more than what was bought on it (3.8), and money beyond purchases and minimum
 *   comes off once (3.11). So the card takes 0 with 100 or 25 bought, 25 - 20 = 5 with 20 bought (115), 125 - 100 = 25 with 125 sent (95).
 *   Still to pay back is the larger of purchases and minimum, less the money sent. The heading's paid side is this card's and the other 35.
 * Purchases of the period before that are still unpaid are owed as well. Where the row now prints more money sent, the opened card's Still owing
 * is never less than what was bought in both periods less that money: 200 + 100 - 100 = 200, 60 + 100 - 100 = 60, 60 + 100 - 60 = 100. While a credit
 * waits, Forecast still knows what was bought and sent in both periods (issue 2596): exactly those figures, not 100 less the money now on the row.
 * With the 60 also paid in the period before, 60 - 60 + 100 - 25 = 75 is owed, and the sheet says so in every one.
 * Two cards with a minimum of 35 and 146.30 bought on each: 2,400 - 155 - 1,300 - 790 - 15 = 140; heading 35 + 35 + 15 = 85.
 * The two finished cases need committed source: a period is only ever saved by a committed version.
 * `node test/test-credit-minimum-paid-beside-pending.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');
const Cards = require('../public/forecast-card-period');
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
const NOTE = 'card payment: Travel Visa', CATEGORY = 'Minimum payment - TD Travel Visa', CATEGORY2 = 'Minimum payment - TD Cash Back Visa';
for (const [i, name] of [CATEGORY, CATEGORY2].entries()) {
  H.CATS[name] = 590 + i;
  H.snapshot([], 0).categories.push({ id: 590 + i, name, is_income: false, is_group: false, exclude_from_totals: true, exclude_from_budget: true });
}

const row = (acct, day, cents, more) => ({ acct, date: '2026-10-' + day, cents, cat: 'Transfer', payee: 'PAYMENT - THANK YOU', from: at('2026-10-' + day, 8), ...more });
const bought = (day, amount, card = 'travelvisa') => row(card, day, Math.round(amount * 100), { cat: 'Groceries', payee: 'Invented Grocer' });
const sent = (day, amount, notes = null, cat = 'Transfer', card = 'travelvisa') => [
  row('chequing-a', day, amount * 100, { cat, notes, payee: (card === 'cashback' ? 'CB' : 'TV') + '123 TFR-TO C/C' }), row(card, day, -amount * 100)];
const returned = (day, amount) => [row('chequing-a', day, -amount * 100, { notes: NOTE, payee: 'Returned transfer to card' }), row('travelvisa', day, amount * 100, { payee: 'PAYMENT REVERSED' })];
const waitingOn = card => row(card, '07', -3000, { cat: null, payee: 'Invented Grocer', pending: true });
const waiting = waitingOn('travelvisa'), receipt = row('travelvisa', '09', -3000, { pending: true });
const noCard = row('chequing-a', '08', 1000, { payee: 'TV999 TFR-TO C/C' });
const B = bought('05', 100);
// [name, rows, sent to the card, spent on it, still to pay back, Surplus, what this card takes off it]; null: not looked at here.
const CASES = [
  // The issue's own cases.
  ['nothing sent', [B], 0, 100, 100, 120, 0],
  ['the minimum sent, by note', [B, ...sent('07', 25, NOTE)], 25, 100, 75, 120, 0],
  ['the minimum sent, no note', [B, ...sent('07', 25)], 25, 100, 75, 120, 0],
  ['the minimum sent, by its category', [B, ...sent('07', 25, null, CATEGORY)], 25, 100, 75, 120, 0],
  ['as much bought as the minimum, and sent', [bought('05', 25), ...sent('07', 25, NOTE)], 25, 25, 0, 120, 0],
  ['all of it sent', [B, ...sent('07', 100, NOTE)], 100, 100, 0, 120, 0],
  ['25 more sent than was bought', [B, ...sent('07', 125, NOTE)], 125, 100, 0, 95, 25],
  // The same payments while a pending credit waits on the card.
  ['a credit waiting, nothing sent', [B, waiting], 0, 100, 100, 120, 0],
  ['a credit waiting, by note', [B, waiting, ...sent('07', 25, NOTE)], 25, 100, 75, 120, 0],
  ['a credit waiting, no note', [B, waiting, ...sent('07', 25)], 25, 100, 75, 120, 0],
  ['a credit waiting, by its category', [B, waiting, ...sent('07', 25, null, CATEGORY)], 25, 100, 75, 120, 0],
  ['a credit waiting, category and note', [B, waiting, ...sent('07', 25, null, CATEGORY), ...sent('09', 40, NOTE)], 65, 100, 35, 120, 0],
  ['a credit waiting, 40 sent', [B, waiting, ...sent('07', 40)], 40, 100, 60, 120, 0],
  ['a credit waiting, all of it sent', [B, waiting, ...sent('07', 100)], 100, 100, 0, 120, 0],
  ['a credit waiting, 25 and 75 sent', [B, waiting, ...sent('06', 25), ...sent('07', 75)], 100, 100, 0, 120, 0],
  ['a credit waiting, 125 sent', [B, waiting, ...sent('07', 125)], 125, 100, 0, 95, 25],
  ['a credit waiting, as much bought as the minimum', [bought('05', 25), waiting, ...sent('07', 25)], 25, 25, 0, 120, 0],
  ['a credit waiting, less bought than the minimum', [bought('05', 20), waiting, ...sent('07', 25)], 25, null, 0, 115, 5],
  ['another receipt waiting', [B, receipt, ...sent('07', 25)], 25, 100, 75, 120, 0],
  // 60 bought in the period before: that came off then, and the 100 sent is still money sent to this card.
  ['a credit waiting, 60 bought before', [bought('01', 60), B, waiting, ...sent('07', 100, NOTE)], 100, 100, null, 120, 0],
  // A debit that names no card leaves a doubt on every row, so the row is not looked at. Its 10 comes off the Surplus.
  ['a credit waiting, beside a payment with no card', [B, waiting, noCard, ...sent('07', 25)], null, null, 75, 110, 0],
  // Sent and returned is nothing sent.
  ['a credit waiting, the payment returned', [B, waiting, ...sent('06', 25, NOTE), ...returned('08', 25)], 0, 100, null, 120, 0],
];
const round = value => Math.round(value * 100) / 100;
const printed = value => '$' + (Number.isInteger(value) ? value : value.toFixed(2));
const pairIn = (html, id) => {
  const item = html.split('<li ').find(part => part.includes('data-debt-id="' + id + '"'));
  return item ? stripMarkup('<li ' + item.split('</li>')[0]).replace(/\s+/g, ' ').match(/\$\S+ \/ \$\S+/)?.[0] : null;
};
// The household's own payments to `cards` are left out; `days` are the readings, the last one is returned.
async function read(rows, { days = ['14'], cards = ['travelvisa'], minimum } = {}) {
  const household = rowsFor({ drop: e => e.kind === 'cardpay' && cards.includes(e.econ.card), rows: () => rows });
  const session = driver.session();
  let data;
  for (const day of days) {
    const canonical = H.canonical(), t = at('2026-10-' + day, 12);
    if (minimum) for (const due of canonical.plan.obligations) if (cards.includes(due.debtId)) due.amount = minimum;
    ({ data } = await session.refresh(canonical, H.iso(t), H.snapshot(household, t - 600000)));
  }
  return data;
}
const termsLeave = (terms, unnamed) => round(terms.income - terms.bills - terms.household - terms.mortgage - terms.credit - unnamed);

async function main() {
  await driver.ready;
  // The first reading of a process loads modules on the way and is dropped for it.
  await read([]);
  let failed = 0;
  const wanted = name => !process.argv[2] || name.includes(process.argv[2]);
  const check = (name, got, want) => {
    const right = JSON.stringify(got) === JSON.stringify(want);
    if (!right) failed++;
    console.log(`  ${right ? 'PASS' : 'FAIL'}  ${name}${right ? '' : '\n        got  ' + JSON.stringify(got) + '\n        want ' + JSON.stringify(want)}`);
  };
  for (const [name, rows, paid, spent, still, surplus, takes] of CASES) {
    if (!wanted(name)) continue;
    const data = await read(rows), s = driver.advise(data).payPeriodViews.find(v => v.role === 'active').stackSummary;
    const line = s.credit.lines.find(l => l.id === 'travelvisa'), unnamed = rows.includes(noCard) ? 10 : 0;
    const got = { live: data.liveOverlay?.applied, surplus: s.surplus.amount, terms: termsLeave(s.surplus.terms, unnamed), credit: s.surplus.terms.credit, takes: line.deduction.amount };
    const want = { live: true, surplus, terms: surplus, credit: 35 + takes, takes };
    if (still !== null) { got.still = line.stillToPayBack.amount; want.still = still; }
    if (paid !== null) { Object.assign(got, { paid: line.creditRow.paid, heading: s.credit.totals.rowTotals.paid }); Object.assign(want, { paid, heading: paid + 35 }); }
    if (spent !== null) {
      const page = await loadStackPage({ data });
      Object.assign(got, { spent: line.creditRow.total, page: page.status(), print: pairIn(page.blockHtml('waterfall'), 'travelvisa') });
      Object.assign(want, { spent, page: 'rendered', print: printed(paid) + ' / ' + printed(spent) });
      // The opened card sheet says the same: 25 paid back, 100 - 25 = 75 still owing.
      if (name === 'a credit waiting, no note') {
        got.sheet = stripMarkup(page.sandbox.StackSheet.html(page.context(), 'card:travelvisa')).replace(/\s+/g, ' ').match(/Spent \S+ Paid back \S+ Still owing \S+/)?.[0];
        want.sheet = 'Spent $100 Paid back $25 Still owing $75';
      }
    }
    check(name, got, want);
  }
  // [bought before, sent, owed at the least]. The 100 of this period and the 120 of Surplus stay as they are in every one.
  for (const [before, paid, least] of [[200, 100, 200 + 100 - 100], [60, 100, 60 + 100 - 100], [60, 60, 60 + 100 - 60]]) for (const waits of [false, true]) {
    const name = `${before} bought before and unpaid, ${paid} sent${waits ? ', a credit waiting' : ''}`;
    if (!wanted(name)) continue;
    const data = await read([bought('01', before), B, ...sent('07', paid, NOTE), ...(waits ? [waiting] : [])]);
    const s = driver.advise(data).payPeriodViews.find(v => v.role === 'active').stackSummary, line = s.credit.lines.find(l => l.id === 'travelvisa');
    const page = await loadStackPage({ data }), text = stripMarkup(page.sandbox.StackSheet.html(page.context(), 'card:travelvisa')).replace(/\s+/g, ' ');
    const [, spent, back, owing] = text.match(/Spent (\S+) Paid back (\S+) .*?Still owing (\S+)/) || [];
    check(name, { row: [line.creditRow.paid, line.creditRow.total], print: pairIn(page.blockHtml('waterfall'), 'travelvisa'), sheet: [spent, back],
      owing: waits ? owing : Number(owing?.replace(/[$,]/g, '')) >= least, surplus: s.surplus.amount, terms: termsLeave(s.surplus.terms, 0), takes: line.deduction.amount },
    { row: [paid, 100], print: printed(paid) + ' / $100', sheet: ['$100', printed(paid)], owing: waits ? printed(least) : true, surplus: 120, terms: 120, takes: 0 });
  }
  // The same with the 60 paid off before this period. In the last one that payment left the bank and the card never showed it.
  const paidOff = [bought('01', 60), ...sent('01', 60, NOTE), B, ...sent('07', 25, NOTE)];
  for (const [name, rows] of [['60 bought and paid before', paidOff], ['60 bought and paid before, a credit waiting', [...paidOff, waiting]],
    ['60 bought and paid before, no receipt on the card', paidOff.filter((_, i) => i !== 2)]]) {
    if (!wanted(name)) continue;
    const data = await read(rows), s = driver.advise(data).payPeriodViews.find(v => v.role === 'active').stackSummary;
    const page = await loadStackPage({ data }), line = s.credit.lines.find(l => l.id === 'travelvisa');
    const sheet = stripMarkup(page.sandbox.StackSheet.html(page.context(), 'card:travelvisa')).replace(/\s+/g, ' ').match(/Spent \S+ Paid back \S+ .*?Still owing \S+/)?.[0];
    check(name, { row: [line.creditRow.paid, line.creditRow.total], sheet, surplus: s.surplus.amount, takes: line.deduction.amount },
      { row: [25, 100], sheet: 'Spent $100 Paid back $25 Still owing $75', surplus: 120, takes: 0 });
  }
  // The issue's second household: a minimum of 35 and 146.30 bought on each of two cards, both minimums paid.
  const PAIR = ['travelvisa', 'cashback'], eachWaits = PAIR.map(waitingOn);
  const twoCards = async (rows, minimum) => {
    const s = driver.advise(await read(rows, { cards: PAIR, minimum })).payPeriodViews.find(v => v.role === 'active').stackSummary;
    return { s, lines: PAIR.map(id => s.credit.lines.find(l => l.id === id)) };
  };
  const two = [bought('05', 146.30), ...sent('07', 35, null, CATEGORY), bought('05', 146.30, 'cashback'), ...sent('08', 35, null, CATEGORY2, 'cashback')];
  for (const [name, more] of [['two cards', []], ['two cards, a credit waiting on each', eachWaits]]) {
    if (!wanted(name)) continue;
    const { s, lines } = await twoCards([...two, ...more], 35);
    check(name, { rows: lines.map(l => [l.creditRow.paid, l.creditRow.total]), still: lines.map(l => l.stillToPayBack.amount), takes: lines.map(l => l.deduction.amount),
      heading: s.credit.totals.rowTotals.paid, credit: s.surplus.terms.credit, terms: termsLeave(s.surplus.terms, 0), surplus: s.surplus.amount },
    { rows: [[35, 146.3], [35, 146.3]], still: [111.3, 111.3], takes: [0, 0], heading: 85, credit: 15, terms: 140, surplus: 140 });
  }
  // One payment of 40 without a name, and the same 40 received on both cards: it could be either's, so neither row takes it. It comes off the
  // Surplus once: 120 - 40 = 80, the minimums being 20 + 15 beside the 100 bought. The heading has it once: 15 + 40 = 55.
  const either = [B, ...sent('07', 40), row('cashback', '07', -4000)];
  for (const [name, more] of [['either of two cards', []], ['either of two cards, a credit waiting on each', eachWaits]]) {
    if (!wanted(name)) continue;
    const { s, lines } = await twoCards([...either, ...more]);
    check(name, { paid: lines.map(l => l.creditRow.paid), heading: s.credit.totals.rowTotals.paid, credit: s.surplus.terms.credit, terms: termsLeave(s.surplus.terms, 40), surplus: s.surplus.amount },
      { paid: [0, 0], heading: 55, credit: 35, terms: 80, surplus: 80 });
  }
  // The same period once it has ended, read again on Oct 19: the same row and the same Surplus. A finished period holds what was spent, so
  // 690 more is spent at the shops: 690 + 100 = 790, the whole Budget, and 120 either way. The waiting credit is gone by Oct 15.
  const shops = row('chequing-b', '06', 69000, { cat: 'Groceries', payee: 'Invented Market' });
  for (const [name, more] of [['finished period', []], ['finished period, a credit had waited', [{ ...waiting, until: at('2026-10-15', 6) }]]]) {
    if (!wanted(name)) continue;
    const data = await read([B, shops, ...sent('07', 25), ...more], { days: ['14', '16', '19'] });
    const ended = Cards.creditDisplayView(driver.advise(data).payPeriodViews.find(v => v.start === '2026-10-02')).stackSummary;
    const line = ended.credit.lines.find(l => l.id === 'travelvisa');
    check(name, { row: [line.creditRow?.paid, line.creditRow?.total], surplus: ended.surplus.amount }, { row: [25, 100], surplus: 120 });
  }
  assert.equal(failed, 0, failed + ' cases failed');
  console.log('ok: the Credit row shows the money sent, and the Surplus is the same to the cent');
}
main().then(() => { driver.close(); process.exit(0); }, error => { console.error(error.message); process.exit(1); });
