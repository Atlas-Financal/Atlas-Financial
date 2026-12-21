'use strict';

const Forecast = require('../../public/forecast');

const amount = 22.61;
const payee = 'Invented special debit';

async function withOwnerConfirmation(run) {
  const classify = Forecast.classifyCurrentPeriodTransaction;
  const previous = classify.ownerConfirmedSpotify;
  // Supply the existing explicit marker for one invented receipt. The product's
  // private, hard-coded receipt details are not fixture inputs.
  classify.ownerConfirmedSpotify = tx => previous(
    tx?.payee === payee && tx.date === '2026-09-22' && tx.amount === amount
      ? { ...tx, ownerConfirmedSpotify: true }
      : tx
  );
  try {
    return await run();
  } finally {
    classify.ownerConfirmedSpotify = previous;
  }
}

module.exports = { amount, payee, withOwnerConfirmation };
