'use strict';

// #1916: the card may recognize a named reserve-funded payment, but that
// payment cannot settle a minimum assigned to the separate Bills account.
// Invented provider observations exercise the Stack and assistant together.
const assert = require('node:assert/strict');
const { world, date } = require('./household');
const { observation } = require('./replay');
const { loadStackPage } = require('../lib/budget-page-harness');
const { buildPacket } = require('../../scripts/assistant-packet');

async function read({ payer, note = true, receipt = false, pending = false, more = [] }) {
  const day = 3;
  const rows = [{ id: 779001, key: payer, cents: 2000, payee: 'ZZ123 TFR-TO C/C',
    ...(note ? { notes: 'card payment: Travel Visa' } : {}), pending }];
  if (receipt) rows.push({ id: 779002, key: 'card', cents: -2000, payee: 'PAYMENT - THANK YOU' });
  rows.push(...more);
  const event = { start: day, rows: rows.map(row => ({ ...row, when: day, sync: day, label: 'Payment, Transfer' })),
    entries: rows.filter(row => !row.pending).map(({ id, key, cents }) => ({ id, key, cents, day })) };
  const input = world(73, day, [event]);
  input.data.plan.obligations.find(row => row.id === 'sim-card-minimum').amount = 20;
  const { data, qualified } = await observation(73, day, [event], undefined, input);
  assert.ok(qualified, 'the invented observation qualifies');
  const periods = { monthly: [] };
  const page = await loadStackPage({ data, periods });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
  const bill = view.bills.find(row => row.id === 'sim-card-minimum');
  const card = view.stackSummary.credit.lines.find(row => row.id === 'travelvisa');
  const packet = buildPacket({ data, periods, questionsMarkdown: '', env: {}, now: date(day) + 'T19:00:00Z' });
  const packetBill = packet.forecast.currentPeriodAction.bills.find(row => row.id === 'sim-card-minimum');
  return { billRemaining: bill.remaining, packetRemaining: packetBill.remaining,
    cardPaid: card.paidBack.amount, cardCovered: card.minimumCovered.value };
}

async function proveReserveCardBillsHold() {
  for (const receipt of [false, true]) {
    assert.deepEqual(await read({ payer: 'reserve', receipt }),
      { billRemaining: 20, packetRemaining: 20, cardPaid: 20, cardCovered: true },
      'a named reserve-funded payment counts on Credit without releasing the Bills hold');
    assert.deepEqual(await read({ payer: 'bills', receipt }),
      { billRemaining: 0, packetRemaining: 0, cardPaid: 20, cardCovered: true },
      'the same named payment from Bills clears its assigned hold');
  }
  for (const config of [{ payer: 'reserve', note: false }, { payer: 'reserve', pending: true }]) {
    const got = await read(config);
    assert.equal(got.billRemaining, 20, 'unassigned or pending reserve evidence leaves the hold');
    assert.equal(got.packetRemaining, 20, 'the assistant agrees with the page');
  }
}

module.exports = { proveReserveCardBillsHold, read };
