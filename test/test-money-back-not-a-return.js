'use strict';
/* One rule for money that comes back (#1706, #2511, #2519, #2536, #2591, #2624, #2687). What is no return, or can't be known to be one: Surplus is never higher for it.
 * On the running page, in the finished period and in both saves, for three pay periods in a row. The households: lib/money-back/cases.js.
 * `node test/test-money-back-not-a-return.js` */
require('./lib/money-back/household').prove(require('./lib/money-back/cases').noReturn).then(() => process.exit(0), error => { console.error(error); process.exit(1); });
