'use strict';
/* #1893 (Dale, #821 7287669800): a purchase tagged to its savings item is paid from that item's pot (#1804), but with no
 * payment yet moved to the card it must not stand in for the card's minimum. The classifier now passes the existing exact-tag
 * flag to the card publication, which keeps such a charge out of "counted above" and out of the card's cash target, so the
 * minimum stays reserved until a payment reaches the card. Hand figures and the zero / partial / exact / excess payment
 * controls are in test/ledger-simulator/pot-tag-does-not-cover-minimum.js (also a gate case).
 *
 * Invented data only. `node test/test-pot-tag-does-not-cover-minimum.js`
 */
const { provePotTagDoesNotCoverMinimum } = require('./ledger-simulator/pot-tag-does-not-cover-minimum');

provePotTagDoesNotCoverMinimum();
console.log('PASS a savings tag does not cover an unpaid card minimum (#1893)');
