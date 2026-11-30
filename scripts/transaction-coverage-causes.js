'use strict';
/* #1727 item 4: the closed words for why the observer's transaction coverage
 * stamp is not complete. The observer (scripts/provider-observe.js) writes the
 * ones that fired beside the stamp; the assistant packet shows them next to a
 * card hold for incomplete history, and passes only these words. Each names a
 * check, never an account, row, date or amount. */
const TRANSACTION_COVERAGE_CAUSES = Object.freeze([
  'account-sync-failed', // an account's provider sync failed
  'card-row-unconfirmed', // a card row the observer could not confirm
  'category-row-dropped', // a dropped row whose budget category is still certain
  'currency-unconfirmed', // a row whose currency settlement is not confirmed
  'evidence-unproven', // the window, Bills identity, posting state or a split does not prove complete
  'row-dropped', // a household row dropped from the coverage window
  'row-unmapped', // a row on an account with no Atlas mapping
  'sanitization-failed', // the packet failed its own sanitization check and was emptied
  'window-truncated', // the provider window is truncated or has more rows
]);

// The causes as a sorted, de-duplicated list of known words, or null.
function transactionCoverageCauses(value) {
  if (!Array.isArray(value)) return null;
  const known = [...new Set(value.filter(word => TRANSACTION_COVERAGE_CAUSES.includes(word)))].sort();
  return known.length ? known : null;
}

module.exports = { TRANSACTION_COVERAGE_CAUSES, transactionCoverageCauses };
