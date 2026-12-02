'use strict';
// #1916 (Grok Bot, rule 17, 2026-12-02): a payment the reserve account funded, noted to a card, counts on that
// card's own line but never releases the minimum assigned to the Bills account. Only the debit's own account shows
// who paid. Invented provider rows run through the served Stack page and the assistant packet.
const assert = require('node:assert/strict');
const { proveReserveCardBillsHold, read } = require('./ledger-simulator/reserve-card-bills-hold');

const noted = (id, key) => ({ id, key, cents: 2000, payee: 'ZZ123 TFR-TO C/C', notes: 'card payment: Travel Visa' });

(async () => {
  await proveReserveCardBillsHold();
  // A Bills-funded payment still releases the hold whichever side comes first, and the reserve payment adds to
  // the card's Paid back without being counted a second time toward the Bills minimum.
  for (const [payer, other] of [['reserve', 'bills'], ['bills', 'reserve']]) {
    assert.deepEqual(await read({ payer, more: [noted(779003, other)] }),
      { billRemaining: 0, packetRemaining: 0, cardPaid: 40, cardCovered: true },
      payer + ' then ' + other + ': the Bills payment alone releases the Bills row');
  }
  // Two reserve payments are still no Bills payment.
  assert.deepEqual(await read({ payer: 'reserve', more: [noted(779003, 'reserve')] }),
    { billRemaining: 20, packetRemaining: 20, cardPaid: 40, cardCovered: true },
    'a second reserve payment does not release the Bills row either');
  console.log('card minimum reserve payer: ok');
})().catch(error => { console.error(error); process.exit(1); });
