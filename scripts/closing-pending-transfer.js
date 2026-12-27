'use strict';

// The published bank row for an unresolved outgoing transfer, as used by #2590.
// Filed Transfer or Payment: any e-transfer wording, as before. In any other category: only the bank's own "SEND E-TFR" (never
// its fee), and not one that names a card, which is the card ledger's.
function pendingCloseTransfer(tx) {
  return tx?.pending === true && tx.pendingPostedDuplicate !== true && tx.accountRole === 'household-cash' && tx.amount > 0
    && ((tx.eTransferDescriptor === true && /^(?:(?:credit card |cc )?payment|(?:payment\W+)?transfer)$/i.test(String(tx.categoryLabel || '').trim()))
      || (tx.outgoingETransferIdentity === true && !tx.cardPaymentNoteDestination && tx.cardPaymentIdentity !== true)
      // A card payment from Bills whose note names no card (#2528): any evidence Forecast counts one by.
      || (tx.atlasAccountId === 'chequing-a' && (!tx.cardPaymentNoteDestination || tx.cardPaymentNoteDestination === 'unknown')
        && (tx.cardPaymentIdentity === true || tx.tdCardPaymentIdentity === true || tx.payingSideCardPaymentKind === true
          || [tx.kindHint, tx.kind].includes('card-payment') || /^(?:credit card|cc) payment$/i.test(String(tx.categoryLabel || '').trim())
          || !!tx.cardPaymentDestination || !!tx.minimumCategoryDebt)));
}

module.exports = pendingCloseTransfer;
