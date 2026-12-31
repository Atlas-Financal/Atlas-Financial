'use strict';
/* One rule for money that comes back (#1706, #2511, #2519, #2536, #2591, #2624, #2687). What the rule itself could get wrong, and the households that broke the earlier attempts (#2519, #2536, #2624, #2687).
 * On the running page, in the finished period and in both saves, for three pay periods in a row. The households: lib/money-back/cases.js.
 * `node test/test-money-back-earlier-attempts.js` */
require('./lib/money-back/household').prove(require('./lib/money-back/cases').edges).then(() => process.exit(0), error => { console.error(error); process.exit(1); });
