'use strict';

// The published bank row for an unresolved outgoing transfer, as used by #2590.
// Filed Transfer or Payment: any e-transfer wording, as before. In any other category: only the bank's own "SEND E-TFR" (never
// its fee), and not one that names a card, which is the card ledger's. One beside a posted look-alike of its day counts once with it on
// the page. It may be that payment's copy or a second payment, so a close waits for it too: once it has posted or gone, both are known.
function pendingCloseTransfer(tx) {
  return tx?.pending === true && tx.accountRole === 'household-cash' && tx.amount > 0
    && ((tx.eTransferDescriptor === true && /^(?:(?:credit card |cc )?payment|(?:payment\W+)?transfer)$/i.test(String(tx.categoryLabel || '').trim()))
      || (tx.outgoingETransferIdentity === true && !tx.cardPaymentNoteDestination && tx.cardPaymentIdentity !== true)
      || pendingHeldDebit(tx));
}

// A payment filed Mortgage or under income that is no known bill's (#2781): it can post in either period, or vanish.
function pendingHeldDebit(tx) {
  return tx.representedBill !== true && !tx.cardPaymentNoteDestination && tx.cardPaymentIdentity !== true
    && (tx.isIncome === true || /^mortgage$/i.test(String(tx.categoryLabel || '').trim()));
}

module.exports = pendingCloseTransfer;
