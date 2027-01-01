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

async function read(rows, minimum = 20, card = 'travelvisa') {
  const { plan, debts, overlay, packet } = fixture(), asOf = '2026-08-22';
  const due = plan.obligations.find(o => o.debtId === card);
  if (due) due.amount = minimum;
  else plan.obligations.push({ ...plan.obligations[0], id: card + '-minimum', debtId: card, amount: minimum });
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
  const credit = view.stackSummary.credit, line = credit.lines.find(l => l.id === card);
  const text = html => String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const row = page.blockHtml('credit');
  const cardRow = row.split('<li>').find(s => s.includes(`data-stack-sheet="card:${card}"`)).split('</li>')[0];
  const item = page.sandbox.StackWaterfall.html(page.context(), { creditOpen: true }).split('<li').find(s => s.includes(`data-debt-id="${card}"`));
  return { line, credit, row: text(cardRow), dropdown: text('<li' + item.split('</li>')[0]),
    head: text((/data-stack-credit-total[^>]*>([\s\S]*?)<\/span><\/span>/.exec(row) || [])[1]),
    sheet: text(page.sandbox.StackSheet.html(page.context(), 'card:' + card)) };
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
// The deduction is all that left Bills or Weekly for the card, and what is still to send of the minimum (3.11); Savings costs neither.
const KEPT = [
  ['43 on a minimum of 20', [sent(43)], [receipt(43)], 43, [true, 0, 43], '$43'],
  ['the receipt one day later', [sent(43)], [receipt(43, '2026-08-19')], 43, [true, 0, 43], '$43'],
  ['the receipt three days later', [sent(43)], [receipt(43, '2026-08-21')], 43, [true, 0, 43], '$43'],
  ['exactly 20', [sent(20)], [receipt(20)], 20, [true, 0, 20], '$20'],
  ['12 on 20 shows 12', [sent(12)], [receipt(12)], 12, [false, 8, 20], '$12'],
  ['from Savings', [sent(43, { atlasAccountId: 'savings', accountRole: 'household-reserve' })], [receipt(43)], 43, [true, 0, 0], '$43'],
  // Q1: Weekly older-debt excess does not leave the Credit deduction; all 43 was still paid.
  ['from Weekly', [sent(43, { atlasAccountId: 'chequing-b' })], [receipt(43)], 43, [true, 0, 20], '$43'],
  ['two payments, two receipts: once each', [sent(43), sent(25)], [receipt(43), receipt(25)], 68, [true, 0, 68], '$68'],
  ['two payments, one receipt', [sent(43), sent(25)], [receipt(43)], 68, [true, 0, 68], '$68'],
  ['the receipt still pending', [sent(43)], [receipt(43, '2026-08-20', { pending: true })], 43, [true, 0, 43], '$43'],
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

// The receipts below come through the observer, as the bank's rows do: no payment hint, only the words and the ledger's payment
// category. A card with no purchase shows what left the paying account, whatever the receipt says and whether or not it has posted.
const { world } = require('./fixtures/card-coverage-aggregate-world');
const Live = require('../scripts/live-plan');
const fromBills = (amount, date = '2026-09-18') => ['bills', amount, date, 'cash', { payee: TEXT, original_name: TEXT, notes: NOTE }];
const onFeed = (amount, payee, category, extra = {}) => ['card', amount, '2026-09-19', amount > 0 ? 'purchase' : 'credit',
  { payee, original_name: payee, category_name: category, ...extra }];
const words = (payee, amount, extra) => onFeed(-amount, payee, 'Payment, Transfer', extra);
const charge = onFeed(12, 'PURCHASE INTEREST', 'Interest charge'), fee = onFeed(9, 'ANNUAL FEE', 'Bank Fees');
const WORDINGS = ['PAYMENT', 'TD BANKLINE/TELELIGNE T.D.', 'PAYMENT - THANK YOU'];

async function observed(rows, opts = {}) {
  const input = world(rows, { identity: { rules: [], billPaymentPayees: [] }, minimumDate: '2026-09-20',
    edit(w) { for (const account of w.payload.accounts) account.last_fetch = w.asOf + 'T17:00:00Z'; }, ...opts });
  const page = await loadStackPage({ data: Live.fromObservation({ ...input, periods: [] }).data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(v => v.role === 'active');
  const card = opts.card || 'travelvisa';
  const line = view.stackSummary.credit.lines.find(l => l.id === card);
  const text = html => String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const html = page.blockHtml('credit');
  return { row: text(html.split('<li>').find(s => s.includes(`data-stack-sheet="card:${card}"`)).split('</li>')[0]),
    head: text((/data-stack-credit-total[^>]*>([\s\S]*?)<\/span><\/span>/.exec(html) || [])[1]),
    sheet: text(page.sandbox.StackSheet.html(page.context(), 'card:' + card)),
    held: [line.minimumCovered.value, line.deduction.amount, view.stackSummary.surplus.amount] };
}

// row, heading and sheet all read `paid`, on a minimum of 25.
async function shows(rows, paid, opts) {
  const page = await observed(rows, opts);
  assert.ok(page.row.endsWith(`$${paid} / $25`), page.row);
  assert.equal(page.head, `$${paid} / $25`);
  assert.match(page.sheet, new RegExp(`Paid back \\$${paid}(\\.00)? `), page.sheet);
  return page;
}

for (const [kind, opts] of [['everyday card', {}], ['pay-down card', { payDownOnly: ['travelvisa'] }]]) {
  for (const payee of WORDINGS) {
    test(`${kind}, receipt "${payee}": 25 and 43 stay the paid figure, with and without interest`, async () => {
      for (const [paid, extra] of [[25, []], [43, []], [43, [charge]]]) {
        const before = await shows([fromBills(paid), ...extra], paid, opts);
        for (const pending of [false, true]) {
          const after = await shows([fromBills(paid), words(payee, paid, { is_pending: pending }), ...extra], paid, opts);
          assert.deepEqual(after.held, before.held, 'the receipt moves no held figure');
        }
      }
    });
  }
}

test('a fee beside any receipt, and two payments', async () => {
  for (const payee of WORDINGS) {
    for (const pending of [false, true]) {
      await shows([fromBills(43), words(payee, 43, { is_pending: pending }), fee], 43);
      await shows([fromBills(43), fromBills(25, '2026-09-19'), words(payee, 43, { is_pending: pending }), words(payee, 25, { is_pending: pending })], 68);
    }
  }
});

test('a refund or an unsorted credit is never read as a receipt', async () => {
  const receipt = words('PAYMENT', 43);
  // Paid back is the 43 that left Bills for this card (OD-043). A credit on the card adds nothing to it and never stands in for it.
  for (const credits of [
    [onFeed(-30, 'Invented grocer', 'Groceries')],
    [receipt, onFeed(-30, 'Invented grocer', 'Groceries')],
    [onFeed(-43, 'MISC CREDIT', 'Uncategorized')],
    [onFeed(-43, 'PAYMENT', null)],
  ]) {
    await shows([fromBills(43), ...credits], 43);
    const alone = await observed(credits);
    assert.ok(alone.row.endsWith('$0 / $25'), alone.row);
  }
  await shows([receipt], 0);
});

test('a card with a purchase and one of these receipts reads the money sent: 43, also above the 30 bought', async () => {
  const page = await observed([fromBills(43), words('PAYMENT', 43), onFeed(30, 'Invented grocer', 'Groceries')]);
  assert.ok(page.row.endsWith('$43 / $30'), page.row);
});

test('a card without a feed: its sheet reads the paid figure its row reads', async () => {
  for (const [card, name] of [['mbna', 'MBNA'], ['triangle', 'Triangle Mastercard']]) {
    for (const [paid, owing] of [[43, 0], [12, 8]]) {
      const page = await read([sent(paid, { notes: 'card payment: ' + name })], 20, card);
      assert.ok(page.row.endsWith(`$${paid} / $20`), page.row);
      assert.ok(page.sheet.includes(`Minimum $20 Paid back $${paid} Still owing $${owing} `), page.sheet);
    }
  }
});

// The money came back and nobody can say to which card: the sheet says neither what was paid nor what is owing.
test('a returned payment that names no card: a dash on the sheet, whatever receipt stands beside it', async () => {
  const back = fromBills(-43, '2026-09-20');
  back[4].notes = null;
  for (const receipts of [[], [words('PAYMENT', 43)], [words('PAYMENT - THANK YOU', 43)]]) {
    const page = await observed([fromBills(43), ...receipts, back]);
    assert.match(page.sheet, /Paid back — Still owing — /, page.sheet);
  }
  const noFeed = await read([sent(43, { notes: 'card payment: MBNA' }), sent(-43, { id: 'back', date: '2026-08-20', notes: undefined })], 20, 'mbna');
  assert.match(noFeed.sheet, /Paid back — Still owing — /, noFeed.sheet);
});

// A fee is no purchase and no payment. On a card that only takes payments it raises that card's "To confirm"; the row still reads
// the money that left the paying account (OD-043), and the sheet reads the same.
test('a card without a feed, a fee beside the receipt: the sheet reads the paid figure its row reads', async () => {
  const opts = { card: 'mbna', payDownOnly: ['mbna'] };
  const paid = fromBills(43);
  paid[4] = { ...paid[4], notes: 'card payment: MBNA' };
  const pendingFee = onFeed(9, 'ANNUAL FEE', 'Bank Fees', { is_pending: true });
  const buy = onFeed(30, 'Invented grocer', 'Groceries');
  for (const payee of WORDINGS) {
    for (const pending of [false, true]) {
      const back = words(payee, 43, { is_pending: pending });
      for (const [extra, total] of [[[fee], 25], [[pendingFee], 25], [[fee, charge], 25], [[fee, buy], 39]]) {
        const page = await observed([paid, back, ...extra], opts);
        assert.ok(page.row.endsWith(`$43 / $${total}`), page.row);
        assert.match(page.sheet, /Paid back \$43(\.00)? /, page.sheet);
      }
    }
  }
});
