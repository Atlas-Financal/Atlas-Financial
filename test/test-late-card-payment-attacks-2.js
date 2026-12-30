'use strict';
// A late card payment never takes off too much, part 2.
// Hand figures: test/lib/late-card-payment/cases.js. Invented data only. `node test/test-late-card-payment-attacks-2.js`
const { attacks } = require('./lib/late-card-payment/cases');
require('./lib/late-card-payment/prove')(attacks, 1, 2).then(() => process.exit(0), error => { console.error(error); process.exit(1); });
