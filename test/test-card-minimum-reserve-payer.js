'use strict';
// #1916 (Grok Bot, rule 17, 2026-12-02): a payment any non-Bills account funded (the reserve, the weekly account),
// noted to a card, counts on that card's own line but never releases the minimum assigned to the Bills account. Only the debit's own account shows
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
  // Dot's weekly-cash carry control: the weekly account is no Bills account either.
  assert.deepEqual(await read({ payer: 'weekly' }),
    { billRemaining: 20, packetRemaining: 20, cardPaid: 20, cardCovered: true },
    'a noted weekly-account payment covers the card minimum and leaves the Bills row whole');
  assert.deepEqual(await read({ payer: 'weekly', more: [noted(779003, 'bills')] }),
    { billRemaining: 0, packetRemaining: 0, cardPaid: 40, cardCovered: true },
    'a weekly payment then a Bills payment: the Bills payment alone releases the Bills row');
  // Two reserve payments are still no Bills payment.
  assert.deepEqual(await read({ payer: 'reserve', more: [noted(779003, 'reserve')] }),
    { billRemaining: 20, packetRemaining: 20, cardPaid: 40, cardCovered: true },
    'a second reserve payment does not release the Bills row either');
  // On an issuer-cutoff line the noted reserve payment still releases the card's own minimum in the card section, and
  // never the Bills row. A 24 minimum whose statement reflects the two Bills payments through 2026-09-21 (33 gross).
  const { observeStatement, activeView } = require('./fixtures/issuer-cutoff-credit-world');
  const note = { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', notes: 'card payment: Travel Visa' };
  const receipt = { original_name: 'PAYMENT - THANK YOU' };
  const cutoff = (payer, day, tx = note) => {
    const view = activeView(observeStatement('2026-09-21', [[payer, 24, day, 'cash', tx], ['card', -24, day, 'credit', receipt]]));
    const line = view.stackSummary.credit.lines.find(row => row.id === 'travelvisa');
    return { credit: [line.paidBack.amount, line.stillToPayBack.amount, line.minimumCovered.value],
      billRemaining: view.bills.find(row => row.id === 'travel').remaining };
  }
  assert.deepEqual(cutoff('savings', '2026-09-22'), { credit: [57, 0, true], billRemaining: 24 },
    'a noted reserve payment after the cutoff covers the card minimum, and the Bills row keeps the full minimum');
  assert.deepEqual(cutoff('weekly', '2026-09-22'), cutoff('savings', '2026-09-22'),
    'a noted weekly payment of the minimum reads exactly as the same payment from the reserve');
  assert.deepEqual(cutoff('weekly', '2026-09-22'), { credit: [57, 0, true], billRemaining: 24 },
    'weekly-account payment: Credit shows paid, nothing still to pay back, minimum covered; Bills keeps the full minimum');
  assert.deepEqual(cutoff('bills', '2026-09-22'), { credit: [57, 0, true], billRemaining: 0 }, 'control: the same payment from Bills releases both');
  assert.deepEqual(cutoff('savings', '2026-09-21'), { credit: [57, 24, false], billRemaining: 24 },
    'a reserve payment the statement already reflects (debit on the cutoff) does not cover it twice');
  assert.deepEqual(cutoff('savings', '2026-09-22', { payee: note.payee, original_name: note.original_name }),
    { credit: [33, 24, false], billRemaining: 24 }, 'an unnamed reserve payment stays unassigned and covers nothing');
  console.log('card minimum reserve payer: ok');
})().catch(error => { console.error(error); process.exit(1); });
