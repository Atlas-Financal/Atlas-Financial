'use strict';
// KNOWN RED (D832), real fault, no page prints this figure beside the row totals: a payment row of unclear direction no longer withholds
// the Credit subtotal, as the rule beside it says; fix before January 15, 2027.
// By hand: card a has a complete pair (spent 50, repaid 12), card c has none, and one payment row of unclear direction (-5,
// payment-direction-unresolved) is on file. An unresolved return withholds the subtotal (partial-credit-head-subtotal.js header), so null.
const assert = require('node:assert/strict');
const Cards = require('../public/forecast-card-period');
const fig = (amount, trust = 'calculated', reasons = []) => ({ amount, trust, reasons });
const lineOf = (id, spent, repaid) => ({ id, paidBack: fig(0), target: fig(0), targetCovered: { value: false, trust: 'calculated', reasons: [] },
  minimum: fig(10), spent, currentPurchaseRepayment: repaid });
function proveUnclearReturnWithholdsSubtotal() {
  const unavailable = fig(null, 'unavailable', ['current-purchase-allocation-unavailable']);
  const lines = [lineOf('a', fig(50), fig(12)), lineOf('c', fig(null, 'unavailable', ['x']), unavailable)];
  const totals = Cards.creditHeadTotals(lines, [{ amount: -5, reason: 'payment-direction-unresolved' }]);
  assert.equal(totals.currentSubtotal, null, 'an unresolved return withholds the subtotal');
}
module.exports = { proveUnclearReturnWithholdsSubtotal };
if (require.main === module) { try { proveUnclearReturnWithholdsSubtotal(); console.log('PASS'); } catch (e) { console.error(e); process.exitCode = 1; } }
