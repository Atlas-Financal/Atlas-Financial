'use strict';
// The HELOC and card fallback payee labels, amounts untouched, on Forecast's published card period movements. Each
// string is proved on invented input, and the amounts, kinds, directions and tags are pinned to independently written
// invented values. The old Budget page's sign and estimate wording (category over/left text, bill line prefix, card sign
// note) retired with that page.
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const { copy, helocFixture } = require('./fixtures/card-period-movements-data');
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };

// The HELOC fallback label, amounts untouched.
const publish = x => F.cardPeriodMovements(x.plan, x.debts, x.asOf, x.window,
  { currentPeriodActuals: x.packet, cardPeriodBalanceEvidence: x.balanceEvidence, liveOverlay: x.overlay || null });
const h = helocFixture ? helocFixture() : null;
if (h) {
  const unlabeled = copy(h);
  for (const tx of unlabeled.packet.transactions) delete tx.displayedPayee;
  const row = publish(unlabeled).cards.find(c => c.id === 'heloc');
  const rowsOf = r => [...r.posted, ...r.pending];
  eq(rowsOf(row).every(tx => tx.payee === 'Transaction'), true, 'HELOC fallback payee is "Transaction"');
  const card = publish(unlabeled).cards.find(c => c.id !== 'heloc' && rowsOf(c).length);
  // CORE1-r4 R10b (L1b; R10b section 1): a card's own interest charge prints its closed label 'Interest charge' on the
  // card sheet instead of the generic fallback; every other unlabeled row keeps 'Card transaction'. Display only: amount and kind are pinned below.
  if (card) {
    eq(rowsOf(card).filter(tx => tx.kind === 'interest').map(tx => tx.payee), ['Interest charge'], 'the card interest charge prints its closed label');
    eq(rowsOf(card).filter(tx => tx.kind !== 'interest').every(tx => tx.payee === 'Card transaction'), true, 'card fallback payee unchanged');
  }
  // Amounts, kinds, directions and tags are the invented values, unchanged.
  const labeled = publish(h).cards.find(c => c.id === 'heloc');
  eq(rowsOf(row).map(t => [t.amount, t.direction, t.pending]), rowsOf(labeled).map(t => [t.amount, t.direction, t.pending]), 'label-only: amounts/directions/pending identical');
  // Kinds on the unlabeled input are the invented, independently written values
  // (the classifier reads the payee text, so kinds are compared on this input only).
  eq(rowsOf(row).map(t => [t.amount, t.kind]), [[500, 'movement-unconfirmed'], [-600, 'payment'], [125.35, 'interest'], [900, 'movement-unconfirmed']], 'kinds and amounts on the unlabeled HELOC input');
  eq(JSON.stringify(row.netChange), JSON.stringify(labeled.netChange), 'net change and tag identical');
}


console.log('PASS HELOC and card fallback labels (' + checks + ' checks)');
