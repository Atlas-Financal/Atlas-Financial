'use strict';
/* An earlier payment of a bill, in the separate 200-day history read (payload.amountHistory).
 *
 * Bills rule (decision of 2026-12-16): an occurrence is identified by a specific recurring link or by qualifying bill history, not
 * by timing. D24: a new recurring bill stays due until it has an earlier occurrence of its own, or its ledger row has an item note
 * or a recurring link. D59: a debit settles a bill only through a note that names the bill, or a merchant match that qualifying
 * bill history supports. A test whose subject is what follows once
 * a payee-matched payment is known to be the bill therefore gives the world that earlier payment. The rows are the caller's own. */
function withBillHistory(payload, rows) {
  const end = String(payload.fetchedAt || payload.transactionWindow.endDate).slice(0, 10);
  const start = new Date(Date.parse(end + 'T00:00:00Z') - 199 * 86400000).toISOString().slice(0, 10);
  return { ...payload, amountHistory: { transactions: rows,
    transactionWindow: { startDate: start, endDate: end, complete: true, hasMore: false, truncated: false } } };
}
module.exports = { withBillHistory };
