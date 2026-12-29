'use strict';
const Forecast = require('../public/forecast');

// The published bank row for an unresolved outgoing transfer, as used by #2590.
// Filed Transfer or Payment: any e-transfer wording, as before. In any other category: only the bank's own "SEND E-TFR" (never
// its fee), and not one that names a card, which is the card ledger's.
// #2518: a card payment is money on its way out as well, so it is held by this same rule: it can post here, in the next period, or vanish.
function pendingCloseTransfer(tx) {
  if (Forecast.classifyCurrentPeriodTransaction.pendingCardPaymentOut(tx)) return true;
  return tx?.pending === true && tx.pendingPostedDuplicate !== true && tx.accountRole === 'household-cash' && tx.amount > 0
    && ((tx.eTransferDescriptor === true && /^(?:(?:credit card |cc )?payment|(?:payment\W+)?transfer)$/i.test(String(tx.categoryLabel || '').trim()))
      || (tx.outgoingETransferIdentity === true && !tx.cardPaymentNoteDestination && tx.cardPaymentIdentity !== true));
}

module.exports = pendingCloseTransfer;
