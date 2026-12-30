'use strict';
/* One rule for money that comes back (#1706, #2511, #2519, #2536, #2591, #2624, #2687). The return lands on another card than its purchase,
 * or the purchase is older than the household.
 * On the running page, in the finished period and in both saves, for three pay periods in a row. The households: lib/money-back/cases.js.
 * `node test/test-money-back-other-card.js` */
require('./lib/money-back/household').prove(require('./lib/money-back/cases').otherCard).then(() => process.exit(0), error => { console.error(error); process.exit(1); });
