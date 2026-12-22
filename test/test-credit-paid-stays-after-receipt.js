'use strict';
/* A card with no purchase this period keeps the same paid figure before and after it posts its receipt (OD-043: money leaving the
 * paying account is what counts; a card receipt is not the paid signal). Display only: minimum cover, still to pay and the card's
 * deduction are the same in both. Invented data only.
 *
 * `node test/test-credit-paid-stays-after-receipt.js`
 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const Forecast = require('../public/forecast');
const { fixture } = require('./fixtures/card-posted-period-movement-data');
const { loadStackPage } = require('./lib/budget-page-harness');

const TEXT = 'AB123 TFR-TO C/C', NOTE = 'card payment: Travel Visa';
const sent = (amount, extra = {}) => ({ id: 'out-' + amount, date: '2026-08-18', atlasAccountId: 'chequing-a', accountRole: 'household-cash',
  categoryLabel: 'Credit Card Payment', kindHint: 'payment', amount, currency: 'cad', pending: false, notes: NOTE,
  displayedPayee: TEXT, original_name: TEXT, ...extra });
const receipt = (amount, date = '2026-08-20', extra = {}) => ({ id: 'in-' + amount, date, atlasAccountId: 'travelvisa',
  accountRole: 'revolving-credit', displayedPayee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', kindHint: 'payment',
  amount: -amount, currency: 'cad', pending: false, ...extra });
const onCard = (id, amount, payee, kindHint) => ({ id, date: '2026-08-19', atlasAccountId: 'travelvisa', accountRole: 'revolving-credit',
  categoryLabel: 'Groceries', displayedPayee: payee, original_name: payee, kindHint, amount, currency: 'cad', pending: false });
const interest = onCard('int', 5.10, 'PURCHASE INTEREST', 'interest');
const purchase = onCard('buy', 30, 'Invented grocer');

async function read(rows, minimum = 20) {
  const { plan, debts, overlay, packet } = fixture(), asOf = '2026-08-22';
  plan.obligations.find(o => o.debtId === 'travelvisa').amount = minimum;
  plan.cardPurchaseCoverage.opening.asOf = '2026-08-13';
  packet.syncEvidence.push({ id: 'chequing-a', role: 'household-cash', syncEvidence: 'proven', fields: { last_fetch: true } });
  Object.assign(packet, { observationAsOf: asOf, coverageThrough: asOf });
  packet.transactionWindow.endDate = asOf;
  packet.transactions = rows.map(raw => {
    const { notes, original_name, ...row } = raw;
    return { ...row, ...Forecast.classifyCurrentPeriodTransaction.derivedFlags(raw, plan),
      coverageRef: 'invented-' + row.id, savingsPostingEvidence: row.pending ? 'pending' : 'posted' };
  });
  overlay.overlays = overlay.overlays.map(item => ({ ...item, evidenceDate: asOf }));
  const page = await loadStackPage({ data: { meta: { asOf }, accounts: [], revolvingExtra: [], plan, debts,
    liveOverlay: { ...overlay, operatingPlan: 'live', currentPeriodActuals: packet } } });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(v => v.start === page.selectedKey());
  const credit = view.stackSummary.credit, line = credit.lines.find(l => l.id === 'travelvisa');
  const text = html => String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const row = page.blockHtml('credit');
  const cardRow = row.split('<li>').find(s => s.includes('data-stack-sheet="card:travelvisa"')).split('</li>')[0];
  const item = page.sandbox.StackWaterfall.html(page.context(), { creditOpen: true }).split('<li').find(s => s.includes('data-debt-id="travelvisa"'));
  return { line, credit, row: text(cardRow), dropdown: text('<li' + item.split('</li>')[0]),
    head: text((/data-stack-credit-total[^>]*>([\s\S]*?)<\/span><\/span>/.exec(row) || [])[1]),
    sheet: text(page.sandbox.StackSheet.html(page.context(), 'card:travelvisa')) };
}

const money = line => [line.minimumCovered.value, line.stillToPayBack.amount, line.deduction.amount];

// paid and total as the row and the dropdown print them. The heading is this card's, plus a payment with no card (Amendment 3.1-3).
async function pair(rows, paid, total, minimum, unnamed = 0) {
  const page = await read(rows, minimum);
  assert.deepEqual([page.line.creditRow.paid, page.line.creditRow.total], [paid, total]);
  assert.equal(page.credit.totals.rowTotals.paid, paid + unnamed, 'the heading is the rows and the unnamed payments once');
  assert.equal(page.head, `$${paid + unnamed} / $${total}`);
  assert.ok(page.row.endsWith(`$${paid} / $${total}`), page.row);
  assert.ok(page.dropdown.endsWith(`$${paid} / $${total}`), page.dropdown);
  return page;
}

// name, payments, receipts and other card rows, paid, total, [covered, still to pay, deduction], sheet Paid back
const KEPT = [
  ['43 on a minimum of 20', [sent(43)], [receipt(43)], 43, [true, 0, 20], '$43'],
  ['the receipt one day later', [sent(43)], [receipt(43, '2026-08-19')], 43, [true, 0, 20], '$43'],
  ['the receipt three days later', [sent(43)], [receipt(43, '2026-08-21')], 43, [true, 0, 20], '$43'],
  ['exactly 20', [sent(20)], [receipt(20)], 20, [true, 0, 20], '$20'],
  ['12 on 20 shows 12', [sent(12)], [receipt(12)], 12, [false, 8, 20], '$12'],
  ['from Savings', [sent(43, { atlasAccountId: 'savings', accountRole: 'household-reserve' })], [receipt(43)], 43, [true, 0, 20], '$43'],
  ['from Weekly', [sent(43, { atlasAccountId: 'chequing-b' })], [receipt(43)], 43, [true, 0, 20], '$43'],
  ['two payments, two receipts: once each', [sent(43), sent(25)], [receipt(43), receipt(25)], 68, [true, 0, 20], '$68'],
  ['two payments, one receipt', [sent(43), sent(25)], [receipt(43)], 68, [true, 0, 20], '$68'],
  ['the receipt still pending', [sent(43)], [receipt(43, '2026-08-20', { pending: true })], 43, [true, 0, 20], '$43'],
];
for (const [name, payments, cardRows, paid, figures, onSheet] of KEPT) {
  test(`no purchases, ${name}: the same paid figure before and after the card's receipt`, async () => {
    for (const rows of [payments, payments.concat(cardRows)]) {
      const page = await pair(rows, paid, 20);
      assert.deepEqual(money(page.line), figures);
      assert.ok(page.sheet.includes(`Paid back ${onSheet} `), page.sheet);
    }
  });
}

test('an interest charge in the period: 43 stays 43, the interest is not paid twice or capped to', async () => {
  for (const rows of [[sent(43), interest], [sent(43), receipt(43), interest]]) {
    const page = await pair(rows, 43, 20);
    assert.equal(page.line.spent.amount, 5.10);
  }
});

test('nothing due: 0 / 0 with no payment, and a payment keeps its figure after the receipt', async () => {
  await pair([], 0, 0, 0);
  await pair([sent(43)], 43, 0, 0);
  await pair([sent(43), receipt(43)], 43, 0, 0);
});

test('no payment stays $0 / $20, with and without interest', async () => {
  await pair([], 0, 20);
  await pair([interest], 0, 20);
});

test('a returned payment is back to unpaid', async () => {
  const back = sent(-43, { id: 'back', date: '2026-08-20' });
  for (const rows of [[sent(43), back], [sent(43), receipt(43, '2026-08-19'), back]]) {
    const page = await pair(rows, 0, 20);
    assert.equal(page.line.minimumCovered.value, 'unknown');
  }
});

test('a payment with no card named adds nothing and is no confirmed total', async () => {
  const page = await pair([sent(43, { notes: undefined })], 0, 20, undefined, 43);
  assert.equal(page.line.confirmedPaymentTotal, undefined);
  const paired = await read([sent(43, { notes: undefined }), receipt(43)]);
  assert.equal(paired.line.confirmedPaymentTotal, undefined, 'a destination inferred from amount and date is not a confirmed total');
});

test('a card with a purchase reads as before', async () => {
  await pair([sent(43), purchase], 43, 30);
  await pair([sent(43), receipt(43), purchase], 30, 30);
  await pair([sent(43), receipt(43, '2026-08-20', { pending: true }), purchase], 30, 30);
});

test('the card\'s receipts neither add to nor take from what left the paying account', async () => {
  await pair([sent(43), receipt(30)], 43, 20);
  await pair([sent(43), receipt(43, '2026-08-22')], 43, 20);
  await pair([sent(43), receipt(43), receipt(43, '2026-08-21', { id: 'in-again' })], 43, 20);
  await pair([receipt(43)], 0, 20);
});

const permutations = list => (list.length < 2 ? [list]
  : list.flatMap((item, i) => permutations(list.slice(0, i).concat(list.slice(i + 1))).map(rest => [item, ...rest])));
const debit = day => sent(43, { id: 'out-' + day, date: '2026-08-' + day });
const credit = (day, id = day) => receipt(43, '2026-08-' + day, { id: 'in-' + id });

test('two equal payments, receipts two and three days later: 86 in every order of the rows', async () => {
  for (const debits of permutations([debit(18), debit(19)])) {
    for (const credits of permutations([credit(20), credit(22)])) await pair(debits.concat(credits), 86, 20);
    await pair(debits.concat(credit(22)), 86, 20);
  }
});

test('three equal payments: 129 in every order of the payments, with the receipts either way round', async () => {
  const credits = [credit(20), credit(22, 'x'), credit(22, 'y')];
  for (const debits of permutations([debit(18), debit(19), debit(20)])) {
    await pair(debits.concat(credits), 129, 20);
    await pair(credits.slice().reverse().concat(debits), 129, 20);
  }
});
