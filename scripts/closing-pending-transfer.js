'use strict';

// The published bank row for an unresolved outgoing transfer, as used by #2590.
function pendingCloseTransfer(tx) {
  return tx?.eTransferDescriptor === true && tx.pending === true && tx.pendingPostedDuplicate !== true
    && tx.accountRole === 'household-cash' && tx.amount > 0
    && /^(?:(?:credit card |cc )?payment|(?:payment\W+)?transfer)$/i.test(String(tx.categoryLabel || '').trim());
}

module.exports = pendingCloseTransfer;
