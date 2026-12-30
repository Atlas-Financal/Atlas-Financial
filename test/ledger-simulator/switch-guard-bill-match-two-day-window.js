'use strict';
const { assert, serve, world, bill, debit, text, waterfallRows, money } = require('./switch-guard-lib');
const { printed } = require('../lib/whole-dollars');

// The owner's rule 3. Two calendar days either side of the 14th, inclusive.
// The published Surplus of the period on screen, to the cent; the page prints it in whole dollars (Dale, 2026-12-29).
function surplusOf(page) {
  const { amount } = page.context().recommendation.payPeriodViews.find(view => view.start === page.selectedKey()).stackSummary.surplus;
  assert.equal(waterfallRows(page).surplus, printed(amount, true), 'the page prints ' + amount);
  return amount;
}

async function proveBillMatchTwoDayWindow() {
  // Keep the posted cents even though the card displays whole dollars.
  // OD-050: one good piece of evidence pays the bill in full at the posted amount, so 39.75 on a 40 bill is paid at 39.75
  // (the card prints $40), with nothing in Other spending and Surplus 1,400 - 400 - 39.75 = 960.25.
  for (const [amount, paid, spent, surplus] of [[40, 40, 0, 960], [39.75, 40, 0, 960.25], [45, 45, 0, 955]]) {
    const power = bill('power', 40, 14, { rule: { lunchMoneyItemNames: ['Invented power'] } });
    const w = world({ asOf: '2026-10-17', bills: [power], txs: [debit('power', amount, '2026-10-14')] });
    w.amountHistory = { transactions: ['08', '09'].map(m => debit('power', 40, '2026-' + m + '-14')) };
    const { page } = await serve(w);
    const card = text(page.blockHtml('cards'));
    const figures = [money(card.match(/Bills (\S+) \/ /)?.[1]), money(card.match(/Budget spent \/ budget (\S+)/)?.[1]),
      money(card.match(/Other spending (\S+)/)?.[1]), surplusOf(page)];
    assert.deepEqual(figures, [paid, spent, spent, surplus], 'posted payment and spending for ' + amount);
    assert.ok(card.includes(paid ? 'Invented power Paid Oct 14 $' + paid + ' \u2713' : 'Invented power Due Oct 14 $40'));
    const view = page.context().recommendation.payPeriodViews.find(v => v.role === 'active');
    const row = view.bills.find(b => b.id === 'power' && b.date === '2026-10-14');
    assert.deepEqual([row.stackBillAmount, view.stackSummary.bills.paid], [amount, amount], 'counted at the posted cents: ' + amount);
  }
  // Round 6: a posted debit one cent short is within rounding. It is the payment, not spending.
  {
    const power = bill('power', 40, 14, { rule: { lunchMoneyItemNames: ['Invented power'] } });
    const w = world({ asOf: '2026-10-17', bills: [power], txs: [debit('power', 39.99, '2026-10-14')] });
    w.amountHistory = { transactions: ['08', '09'].map(m => debit('power', 40, '2026-' + m + '-14')) };
    const { page } = await serve(w);
    const card = text(page.blockHtml('cards'));
    const figures = [money(card.match(/Budget spent \/ budget (\S+)/)?.[1]),
      money(card.match(/Other spending (\S+)/)?.[1]), money(waterfallRows(page).surplus)];
    assert.deepEqual(figures, [0, 0, 960], 'posted spending and surplus for 39.99');
  }
  for (const [day, paid, stranger] of [[11, false], [12, true], [16, true], [17, false], [14, false, true], [12, false, true]]) {
    const power = bill('power', 40, 14, { rule: { lunchMoneyItemNames: ['Invented power'] } });
    const w = world({ asOf: '2026-10-17', bills: [power],
      txs: [debit('power', 40, '2026-10-' + day, stranger ? { payee: 'Invented stranger' } : {})] });
    w.amountHistory = { transactions: ['08', '09'].map(m => debit('power', 40, '2026-' + m + '-14')) };
    const { page } = await serve(w);
    const card = text(page.blockHtml('cards')).split('Budget spent')[0];
    assert.ok(card.includes(paid ? 'Invented power Paid Oct ' + day + ' $40 \u2713' : 'Invented power Due Oct 14 $40'),
      'merchant evidence on Oct ' + day);
  }
  // A recurring link supplies subscription identity independently of the merchant.
  for (const [day, paid] of [[11, false], [12, true], [16, true], [17, false]]) {
    const music = bill('power', 40, 14, { payingAccount: 'chequing-a', label: 'Invented music',
      rule: { settlesWhen: 'schedule-trust-on-due', lunchMoneyRecurringIds: [771] } });
    const tx = debit('power', 40, '2026-10-' + day, { payee: 'Invented streaming', raw: { recurring_id: 771 } });
    const { page } = await serve(world({ asOf: '2026-10-17', bills: [music], txs: [tx] }));
    assert.ok(text(page.blockHtml('cards')).includes(paid
      ? 'Invented music Paid Oct ' + day + ' $40 \u2713' : 'Invented music Due Oct 14 $40'), 'subscription on Oct ' + day);
  }
  // An established posted payment above plan counts at its actual amount, once.
  for (const optIn of [false, true]) {
    const power = bill('power', 40, 14, { rule: { lunchMoneyItemNames: ['Invented power'] } });
    if (optIn) power.rule.amountToleranceDollars = 2;
    const w = world({ asOf: '2026-10-17', bills: [power], txs: [debit('power', 42, '2026-10-14')] });
    w.amountHistory = { transactions: ['08', '09'].map(m => debit('power', 40, '2026-' + m + '-14')) };
    const { page } = await serve(w);
    const card = text(page.blockHtml('cards'));
    assert.ok(card.includes('Invented power Paid Oct 14 $42 \u2713'), 'posted excess paid in full');
    assert.ok(card.includes('Budget spent / budget $0 /'), 'posted bill stays out of Budget');
    const rows = waterfallRows(page);
    assert.deepEqual([money(rows.bills), money(rows.surplus)], [42, 958], 'posted excess deducted once');
  }
  // A shortfall allowance cannot widen the upper limit for merchant evidence.
  {
    const power = bill('power', 40, 14, { rule: { lunchMoneyItemNames: ['Invented power'], amountToleranceDollars: 2 } });
    const w = world({ asOf: '2026-10-17', bills: [power], txs: [debit('power', 62, '2026-10-14')] });
    w.amountHistory = { transactions: ['08', '09'].map(m => debit('power', 40, '2026-' + m + '-14')) };
    const { page } = await serve(w);
    const card = text(page.blockHtml('cards'));
    assert.ok(card.includes('Invented power Due Oct 14 $40'), 'excess beyond cap stays due');
    assert.ok(card.includes('Other spending $62 '), 'unmatched posting remains spending');
    assert.equal(money(waterfallRows(page).surplus), 960, 'only the planned bill is held beside Budget');
  }
  // D84-3: the $2 allowance allocates the pending $38 to the bill reserve. A payment needs ledger evidence to tick.
  // Income $1,400 less Budget $400 (3.7) and the $40 bill leaves Surplus $960 in all three worlds.
  for (const [amount, optIn, spent, pendingActual] of [[38, false, 38, null], [38, true, 0, 38], [37, true, 37, null]]) {
    const power = bill('power', 40, 14);
    if (optIn) power.rule.amountToleranceDollars = 2;
    const { page, packet } = await serve(world({ bills: [power], txs: [debit('power', amount, '2026-10-14', { pending: true })] }));
    const card = text(page.blockHtml('cards'));
    const bills = card.split('Budget spent')[0];
    assert.ok(bills.includes('Invented power Due Oct 14 $40'), 'short charge ' + amount + ', opt-in=' + optIn + ' stays due');
    assert.doesNotMatch(bills, /\bPaid\b|\u2713/, 'zero Paid marks on the Bills card');
    assert.ok(bills.includes('Bills $0 / $40'), 'zero paid, $40 planned');
    assert.ok(card.includes('Budget spent / budget $' + spent + ' /'), 'pending Budget allocation');
    assert.ok(card.includes('Other spending $' + spent + ' '), 'pending Other spending allocation');
    const rows = waterfallRows(page);
    assert.deepEqual([money(rows.bills), money(rows.surplus)], [40, 960], 'one $40 bill reserve and $960 Surplus');
    const receipts = packet.representedActuals.filter(row => row.id === power.id);
    assert.deepEqual(receipts.map(row => [row.date, row.actual, row.pending, row.paidTie === true]),
      pendingActual === null ? [] : [['2026-10-14', pendingActual, true, false]], 'only an in-allowance pending allocation, zero paid receipts');
  }
  // An explicit small tolerance cannot turn an implausible amount into payment.
  for (const [amount, optIn, pending, day] of [[70, true, false, 14]]) {
    const power = bill('power', 40, 14);
    if (optIn) power.rule.amountToleranceDollars = 2;
    const w = world({ asOf: '2026-10-17', bills: [power, bill('net', 40, 14)],
      txs: [debit('power', amount, '2026-10-' + day, { pending })] });
    w.amountHistory = { transactions: ['08', '09'].map(m => debit('power', 40, '2026-' + m + '-14')) };
    const { page } = await serve(w);
    const card = text(page.blockHtml('cards'));
    assert.ok(card.includes('Invented power Due Oct 14 $40'), 'unsupported amount remains due');
    if (!optIn) assert.ok(card.includes('Other spending $' + amount + ' '), 'unmatched debit stays in spending');
  }
  // OD-089: a pending 48 two days early is within 1.5 times the 40 bill, so it pays it as the same posted 48 does.
  // Surplus 1,400 - 400 - 48 - 40 = 912.
  for (const pending of [false, true]) {
    const power = bill('power', 40, 14);
    const w = world({ asOf: '2026-10-17', bills: [power, bill('net', 40, 14)], txs: [debit('power', 48, '2026-10-12', { pending })] });
    w.amountHistory = { transactions: ['08', '09'].map(m => debit('power', 40, '2026-' + m + '-14')) };
    const { page } = await serve(w);
    const card = text(page.blockHtml('cards')), rows = waterfallRows(page);
    assert.ok(card.includes('Bills $48 / $88'), '48 paid of 88 owed, pending=' + pending);
    assert.ok(card.includes('Other spending $0 '), 'the bill payment is not spending, pending=' + pending);
    assert.deepEqual([money(rows.bills), money(rows.surplus)], [88, 912], 'paid 48 plus the 40 still due, pending=' + pending);
  }
  // The history ties a posted 38 on a 40 bill (within 10 percent of the plan): paid at 38, with the other 40 bill still due.
  {
    const power = bill('power', 40, 14);
    const w = world({ asOf: '2026-10-17', bills: [power, bill('net', 40, 14)], txs: [debit('power', 38, '2026-10-14')] });
    w.amountHistory = { transactions: ['08', '09'].map(m => debit('power', 40, '2026-' + m + '-14')) };
    const { page } = await serve(w);
    const card = text(page.blockHtml('cards'));
    assert.ok(card.includes('Bills $38 / $78'), '38 paid of 78 owed');
    assert.ok(card.includes('Invented power Paid Oct 14 $38 \u2713'), 'paid at the posted amount');
    assert.ok(card.includes('Other spending $0 '), 'the bill payment is not spending');
  }
}
module.exports = { proveBillMatchTwoDayWindow };

