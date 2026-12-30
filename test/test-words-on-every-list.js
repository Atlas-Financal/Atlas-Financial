'use strict';
/* The lists of the Budget page say what a line was, in the household's own words (2026-12-29).
 *
 * The real refresh and the real page, in an invented household (test/lib/refresh-household).
 *   1. Bills account: the item of the note, as in Budget, also for a purchase that pays a bill; an asterisk behind Amazon and PayPal without
 *      an item; a transfer says "To Weekly" or "From Savings" when the bank's text names the other account, else "Transfer";
 *   2. a card's list: the item of the note, also for a purchase that pays a bill;
 *   3. money back in a category says who sent it, by its note or else by the payee;
 *   4. a transfer between own accounts and a paid bill are no payments to a card: they are neither in the heading's paid side, which is
 *      the sum of what stands below it, nor under "Unknown card", where an e-transfer is called so and only a debit that nothing
 *      names otherwise is a "Card payment". What Surplus reads of them stays.
 * `node test/test-words-on-every-list.js` */
const assert = require('node:assert/strict');
const path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
const { loadStackPage } = require('./lib/budget-page-harness');
const rules = structuredClone(identity);
rules.rules.push({ eventId: 'club', payeePattern: 'Invented Film Co', lunchMoneyItemNames: ['Invented Film Club'], atlasAccountId: 'travelvisa', direction: 'debit' });
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity: rules });
driver.setMap(H.accountMap);
const text = html => html.replace(/<span aria-hidden="true">\u00a0\*<\/span>/g, ' *').replace(/<[^>]*>/g, '').trim();

function added() {
  const from = date => at(date, 9), row = (acct, date, cents, payee, notes, more) => ({ acct, date, cents, payee, notes, from: from(date), ...more });
  const move = (date, ref, cents, a, aNo, b, bNo) => [
    row(a, date, cents, `${ref} TFR-TO ${bNo}`, null, { cat: 'Transfer' }), row(b, date, -cents, `${ref} TFR-FR ${aNo}`, null, { cat: 'Transfer' })];
  // The first transfer between two accounts shows whose numbers the bank prints, the second one is named by them.
  return [
    row('chequing-a', '2026-10-03', 1500, 'SEND E-TFR ***Ab1', 'item: Garden Hose; sorting fix 2031-03-05'),
    row('chequing-a', '2026-10-03', 1600, 'PAYPAL MSP', 'owner decision 2031-03-05\nitem: Corner Books (receipt 2031-03-05)'),
    row('chequing-a', '2026-10-03', 1700, 'PAYPAL MSP', 'nothing known'),
    row('chequing-a', '2026-10-04', 1800, 'Invented Grocer', null),
    row('chequing-a', '2026-10-15', 8500, 'Invented Internet Co', 'bill paid: Invented Internet Co\nitem: Fibre for the cabin', { cat: 'Internet' }),
    ...move('2026-10-03', 'AB101', 5000, 'chequing-a', '6350001', 'chequing-b', '6350002'), ...move('2026-10-04', 'AB102', 5100, 'chequing-a', '6350001', 'chequing-b', '6350002'),
    ...move('2026-10-03', 'AB103', 5200, 'savings', '6350003', 'chequing-a', '6350001'), ...move('2026-10-04', 'AB104', 5300, 'savings', '6350003', 'chequing-a', '6350001'),
    row('chequing-a', '2026-10-04', 5400, 'AB105 TFR-TO 6359999', null, { cat: 'Transfer' }),
    row('travelvisa', '2026-10-04', 1230, 'Invented Film Co', 'bill paid: Invented Film Club\nitem: Invented Film Club', { cat: 'Misc' }),
    row('travelvisa', '2026-10-04', 1900, 'Amazon', null),
    row('chequing-a', '2026-10-04', 6100, 'SEND E-TFR ***Zz1', null, { cat: 'Credit Card Payment' }),
    row('chequing-a', '2026-10-04', 6200, 'QW101 TFR-TO 6359999', null, { cat: 'Credit Card Payment' }),
    row('chequing-a', '2026-10-04', 6300, 'QW102 TFR-TO C/C', null, { cat: 'Transfer' }),
    row('chequing-a', '2026-10-15', 7000, 'Invented Phone Co', 'bill paid: Invented Phone Co', { cat: 'Credit Card Payment' }),
    row('chequing-b', '2026-10-04', -300, 'CORNER MARKET', null), row('chequing-b', '2026-10-04', -400, 'CORNER MARKET 2', 'item: Broken lamp'),
  ];
}

(async () => {
  await driver.ready;
  const canonical = H.canonical();
  canonical.plan.bills.push({ id: 'club', label: 'Invented Film Club', amount: 12.3, day: 4, payee: 'Invented Film Co', frequency: 'monthly', confidence: 'confirmed', payingAccount: 'travelvisa' });
  const session = driver.session(), rows = rowsFor({ rows: added, drop: e => e.kind === 'bill' && ['internet', 'phone'].includes(e.econ.id) });
  let data;
  for (const day of ['2026-10-02', '2026-10-15']) ({ data } = await session.refresh(canonical, H.iso(at(day, 12)), H.snapshot(rows, at(day, 12) - 600000), 'ok', false));
  const page = await loadStackPage({ data, periods: [] }), ctx = page.context();

  const bills = new Map([...page.blockHtml('cards').matchAll(/<li class="sc-row sc-acct[^>]*>.*?<b class="sc-n">(.*?)<\/b>.*?<span class="sc-a[^>]*>([^<]*)</g)].map(m => [m[2], text(m[1])]));
  assert.deepEqual(['$15', '$16', '$17', '$18', '$85', '$51', '+$53', '$54', '$1,300'].map(amount => bills.get(amount)),
    ['Garden Hose', 'Corner Books', 'PayPal *', 'Invented Grocer', 'Fibre for the cabin', 'To Weekly', 'From Savings', 'Transfer *', 'Invented mortgage']);
  console.log('PASS 1. the Bills account');

  const lines = sheet => new Map([...page.sandbox.StackSheet.html(ctx, sheet).matchAll(/stack-sheet-txl">(.*?)<\/span><span class="stack-sheet-txa[^>]*>([^<]*)</g)].map(m => [m[2], text(m[1])]));
  const card = lines('card:travelvisa');
  assert.equal(ctx.recommendation.payPeriodViews.find(v => v.role === 'active').bills.filter(b => ['club', 'internet'].includes(b.id)).map(b => b.status).join(), 'PAID,PAID', 'both purchases pay their bill');
  assert.deepEqual([card.get('$12.30'), card.get('$19')], ['Invented Film Club', 'Amazon *']);
  console.log('PASS 2. a card');

  const groceries = lines('budget:groceries');
  assert.deepEqual([groceries.get('\u2212$3'), groceries.get('\u2212$4')], ['CORNER MARKET', 'Broken lamp']);
  console.log('PASS 3. money back');

  const unassigned = page.blockHtml('credit').split('data-stack-unconfirmed-payments')[1].match(/<p>.*?<\/p>/g).map(line => line.replace(/<[^>]*>/g, ''));
  assert.deepEqual(unassigned.sort(), ['Oct 4 \u00b7 Card payment\u00a0* $63', 'Oct 4 \u00b7 E-transfer $61']);
  const credit = ctx.recommendation.payPeriodViews.find(v => v.role === 'active').stackSummary.credit, cents = v => Math.round(v * 100);
  const rowsPaid = credit.lines.reduce((sum, line) => sum + cents(line.creditRow.paid), 0);
  assert.equal(cents(credit.totals.rowTotals.paid), rowsPaid + 12400, 'the heading: the rows, and the two that may be for a card');
  assert.equal(credit.unassignedConfirmed.amount, 124);
  assert.deepEqual([credit.unconfirmedPayments.length, credit.postedSent.unassigned], [4, 256], 'the rows Surplus reads are all there');
  console.log('PASS 4. unassigned payments');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => driver.close());
