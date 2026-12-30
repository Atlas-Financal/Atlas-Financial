'use strict';
/* One rule for money that comes back (#1706, #2511, #2519, #2536, #2591, #2624, #2687). The return comes one or two pay periods later, after the purchase's own period was saved.
 * On the running page, in the finished period and in both saves, for three pay periods in a row. The households: lib/money-back/cases.js.
 * `node test/test-money-back-later-period.js` */
require('./lib/money-back/household').prove(require('./lib/money-back/cases').laterPeriod).then(() => process.exit(0), error => { console.error(error); process.exit(1); });
