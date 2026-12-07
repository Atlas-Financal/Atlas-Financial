'use strict';

const assert = require('node:assert/strict');
const { account, date, world } = require('./household');
const { observation } = require('./replay');
const { loadStackPage } = require('../lib/budget-page-harness');
const { buildPacket } = require('../../scripts/assistant-packet');

async function read({ receipt, destination = 'second', payer = 'posted' } = {}) {
  const seed = 73, day = 5;
  const rows = [];
  if (payer !== 'absent') rows.push({ id: 771201, key: 'bills', cents: 6200, label: 'Payment, Transfer',
    payee: 'ZZ123 TFR-TO C/C', notes: 'card payment: Travel Visa', pending: payer === 'pending' });
  if (receipt) rows.push({ id: 771202, key: destination, cents: -receipt, label: 'Credit Card Payment', payee: 'PAYMENT - THANK YOU' });
  const event = { start: day, rows: rows.map(row => ({ ...row, when: day, sync: day })),
    entries: rows.filter(row => !row.pending).map(({ id, key, cents }) => ({ id, key, cents, day })) };
  const input = world(seed, day, [event]);
  input.data.plan.obligations.find(row => row.id === 'sim-card-minimum').amount = 20;
  const { data, qualified } = await observation(seed, day, [event], undefined, input);
  assert.ok(qualified);
  const periods = { monthly: [] };
  const page = await loadStackPage({ data, periods });
  assert.equal(page.status(), 'rendered');
  const ctx = page.context(), view = ctx.recommendation.payPeriodViews.find(v => v.role === 'active');
  const bill = view.bills.find(b => b.id === 'sim-card-minimum');
  const line = id => view.stackSummary.credit.lines.find(c => c.id === id);
  const sheet = page.sandbox.StackSheet.html(ctx, 'bill:' + bill.id + '@' + bill.date);
  assert.equal(sheet.includes('stack-sheet-plain stack-n'), bill.remaining > 0, 'the Bills sheet lists the due date only while unpaid');
  const packet = buildPacket({ data, periods, questionsMarkdown: '', env: {}, now: date(day) + 'T19:00:00Z' });
  const close = packet.forecast.payPeriodTotals.periods?.find(p => p.role === 'current')?.billsEndingBalance;
  if (close?.status === 'ok') {
    const t = close.terms;
    const rebuilt = Math.round((t.observedCash + t.futureIncome - t.remainingBills
      - t.householdRemaining - t.otherOutflows - t.additionalCardCash) * 100);
    assert.equal(rebuilt, Math.round(close.amount * 100), 'assistant Bills closing balance rebuilds from its published terms to the cent');
  }
  const toConfirm = Array.from(ctx.recommendation.cardPurchaseCoverage?.toConfirm || [],
    ({ basis, onCard, fromAccount, amount }) => ({ basis, onCard, ...(fromAccount ? { fromAccount } : {}), amount }));
  return { remaining: bill.remaining, paid: line(account.card).paidBack.amount, covered: line(account.card).minimumCovered.value,
    otherPaid: line(account.second).paidBack.amount, pageClose: view.billsAccountPeriodBalance.amount,
    packetClose: close?.amount ?? null, packetStatus: close?.status ?? null, packetTrust: close?.trust ?? null,
    estimateBasis: close?.cardCoverageEstimate?.basis, toConfirm };
}

async function proveNotedPaymentOtherReceipt() {
  const note = await read();
  assert.deepEqual([note.remaining, note.paid, note.covered, note.otherPaid], [0, 62, true, 0]);
  assert.ok(Number.isFinite(note.pageClose));
  assert.equal(note.packetClose, note.pageClose);
  assert.equal(note.packetStatus, 'ok');
  assert.equal(note.packetTrust, 'estimated');
  assert.deepEqual(note.toConfirm, []);
  assert.deepEqual(await read({ destination: 'card', receipt: 6200 }), note, 'a real pair counts once');
  for (const receipt of [6200, 6300]) {
    const other = await read({ receipt });
    assert.deepEqual(other, {
      ...note,
      estimateBasis: 'card-payment-source-unconfirmed',
      toConfirm: [{ basis: 'card-payment-source-unconfirmed', onCard: 'Invented second', amount: receipt / 100 }],
    }, 'page and assistant agree on the Bills closing balance and the unrelated receipt stays flagged on its own card only');
    assert.equal(other.packetClose, other.pageClose, 'page and assistant Bills closing balances are equal');
    assert.equal(other.packetClose, note.pageClose, 'changing only the unrelated card receipt does not move the agreed Bills closing balance');
  }
  const pending = await read({ payer: 'pending', receipt: 6200 });
  assert.deepEqual([pending.remaining, pending.paid, pending.covered, pending.otherPaid, pending.pageClose, pending.packetClose],
    [20, 62, false, 0, null, null], 'Credit includes the in-flight debit while Bills awaits posting, and the minimum stays not yet paid');
  const receiptOnly = await read({ payer: 'absent', receipt: 6200 });
  assert.ok(Number.isFinite(receiptOnly.pageClose));
  assert.deepEqual([receiptOnly.remaining, receiptOnly.paid, receiptOnly.otherPaid, receiptOnly.packetClose,
    receiptOnly.packetStatus, receiptOnly.packetTrust, receiptOnly.estimateBasis],
  [20, 0, 0, receiptOnly.pageClose, 'ok', 'estimated', 'card-payment-source-unconfirmed'],
  'a receipt alone establishes no payer while page and assistant still agree on the Bills closing balance');
  assert.deepEqual(receiptOnly.toConfirm,
    [{ basis: 'card-payment-source-unconfirmed', onCard: 'Invented second', amount: 62 }],
    'a receipt alone stays flagged on its own card only');
}

module.exports = { proveNotedPaymentOtherReceipt };

if (require.main === module) {
  proveNotedPaymentOtherReceipt().then(() => console.log('PASS simulator noted-payment-other-receipt'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
