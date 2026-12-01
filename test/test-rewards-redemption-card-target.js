'use strict';
/* #1839: a posted TD rewards redemption (Grok Bot ruling, rule 17, 2026-11-17) is a known non-payment credit. The card
 * publication now reads Forecast's one qualification of it (primitives.tdRewardsRedemptionCredit), as card purchase coverage
 * already did, so the credit no longer withholds the card's Spent or drops the repayment target to the minimum. It stays in the
 * card's balance movement and is listed as a rewards redemption; it is neither Paid nor Spent. A pending or unflagged credit is
 * unchanged and still withholds.
 *
 * The whole path runs, no stub: invented provider payload -> the real observer -> Forecast.recommend -> the Credit line. The
 * figures are hand arithmetic in test/ledger-simulator/rewards-redemption-card-target.js (the gate case).
 *
 * Invented data only. `node test/test-rewards-redemption-card-target.js`
 */
const { proveRewardsRedemptionCardTarget } = require('./ledger-simulator/rewards-redemption-card-target');

proveRewardsRedemptionCardTarget();
console.log('PASS rewards redemption keeps card spending and the repayment target (#1839)');
