'use strict';

// Manual p.17: any household cash or reserve account is a valid payer, so a named reserve-funded payment settles the card's
// minimum, and the assistant keeps the row in its list with 0 remaining (TL ruling, 2026-12-22; this replaces #1916's hold).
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
  // A payment to no known card leaves the whole reading unavailable: the assistant withholds its list (null), never a paid row.
  const listed = packet.forecast.currentPeriodAction.bills?.filter(row => row.id === 'sim-card-minimum') ?? null;
  if (listed) assert.equal(listed.length, 1, 'the assistant lists the card minimum exactly once, paid or not');
  if (listed) assert.equal(listed[0].planned, 20, 'with the minimum it was due');
  return { billRemaining: bill.remaining, packetRemaining: listed ? listed[0].remaining : null,
    cardPaid: card.paidBack.amount, cardCovered: card.minimumCovered.value };
}

async function proveReserveCardBillsHold() {
  for (const receipt of [false, true]) {
    assert.deepEqual(await read({ payer: 'reserve', receipt }),
      { billRemaining: 0, packetRemaining: 0, cardPaid: 20, cardCovered: true },
      'a named reserve-funded payment settles the minimum, and the assistant still lists it');
    assert.deepEqual(await read({ payer: 'bills', receipt }),
      { billRemaining: 0, packetRemaining: 0, cardPaid: 20, cardCovered: true },
      'the same named payment from Bills clears its assigned hold');
  }
  for (const [config, packetRemaining] of [[{ payer: 'reserve', note: false }, null], [{ payer: 'reserve', pending: true }, 20]]) {
    const got = await read(config);
    assert.equal(got.billRemaining, 20, 'unassigned or pending reserve evidence leaves the hold');
    assert.equal(got.packetRemaining, packetRemaining, 'the assistant never lists it as paid');
  }
}

module.exports = { proveReserveCardBillsHold, read };
