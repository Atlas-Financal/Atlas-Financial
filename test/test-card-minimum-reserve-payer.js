'use strict';
// Manual p.17: any household cash or reserve account is a valid payer. A payment the reserve or the weekly account funded, noted
// to a card, counts on that card's line and settles its minimum exactly as one from Bills does, and the assistant keeps the row
// with 0 remaining (TL ruling, 2026-12-22; this replaces #1916's Bills-only release). A payment that names no card settles nothing. Invented provider rows run through the served Stack page and the assistant packet.
const assert = require('node:assert/strict');
const { proveReserveCardBillsHold, read } = require('./ledger-simulator/reserve-card-bills-hold');

const noted = (id, key) => ({ id, key, cents: 2000, payee: 'ZZ123 TFR-TO C/C', notes: 'card payment: Travel Visa' });

(async () => {
  await proveReserveCardBillsHold();
  // Two payments, whichever side comes first: both add to the card's Paid back, and the minimum never reads below zero.
  for (const [payer, other] of [['reserve', 'bills'], ['bills', 'reserve']]) {
    assert.deepEqual(await read({ payer, more: [noted(779003, other)] }),
      { billRemaining: 0, packetRemaining: 0, cardPaid: 40, cardCovered: true },
      payer + ' then ' + other + ': the minimum is settled once');
  }
  assert.deepEqual(await read({ payer: 'weekly' }),
    { billRemaining: 0, packetRemaining: 0, cardPaid: 20, cardCovered: true },
    'a noted weekly-account payment settles the card minimum too');
  assert.deepEqual(await read({ payer: 'weekly', more: [noted(779003, 'bills')] }),
    { billRemaining: 0, packetRemaining: 0, cardPaid: 40, cardCovered: true },
    'a weekly payment then a Bills payment: settled once');
  assert.deepEqual(await read({ payer: 'reserve', more: [noted(779003, 'reserve')] }),
    { billRemaining: 0, packetRemaining: 0, cardPaid: 40, cardCovered: true },
    'a second reserve payment never takes the settled row below zero');
  // On an issuer-cutoff line the noted reserve payment settles the minimum in both places. A 24 minimum whose statement reflects the two Bills payments through 2026-09-21 (33 gross).
  const { observeStatement, activeView } = require('./fixtures/issuer-cutoff-credit-world');
  const note = { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', notes: 'card payment: Travel Visa' };
  const receipt = { original_name: 'PAYMENT - THANK YOU' };
  const cutoff = (payer, day, tx = note) => {
    const view = activeView(observeStatement('2026-09-21', [[payer, 24, day, 'cash', tx], ['card', -24, day, 'credit', receipt]]));
    const line = view.stackSummary.credit.lines.find(row => row.id === 'travelvisa');
    return { credit: [line.paidBack.amount, line.stillToPayBack.amount, line.minimumCovered.value],
      billRemaining: view.bills.find(row => row.id === 'travel').remaining };
  }
  assert.deepEqual(cutoff('savings', '2026-09-22'), { credit: [57, 0, true], billRemaining: 0 },
    'a noted reserve payment after the cutoff settles the minimum on the card and in the list');
  assert.deepEqual(cutoff('weekly', '2026-09-22'), cutoff('savings', '2026-09-22'),
    'a noted weekly payment of the minimum reads exactly as the same payment from the reserve');
  assert.deepEqual(cutoff('weekly', '2026-09-22'), { credit: [57, 0, true], billRemaining: 0 },
    'weekly-account payment: Credit shows paid, nothing still to pay back, and the row is settled');
  assert.deepEqual(cutoff('bills', '2026-09-22'), { credit: [57, 0, true], billRemaining: 0 }, 'control: the same payment from Bills reads the same');
  assert.deepEqual(cutoff('savings', '2026-09-21'), { credit: [57, 24, false], billRemaining: 24 },
    'a reserve payment the statement already reflects (debit on the cutoff) does not cover it twice');
  assert.deepEqual(cutoff('savings', '2026-09-22', { payee: note.payee, original_name: note.original_name }),
    { credit: [33, 24, false], billRemaining: 24 }, 'an unnamed reserve payment stays unassigned and covers nothing');
  console.log('card minimum reserve payer: ok');
})().catch(error => { console.error(error); process.exit(1); });
