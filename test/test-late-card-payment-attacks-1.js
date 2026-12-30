'use strict';
// A late card payment never takes off too much, part 1: listed again under another id, amount or date, repaying a counted purchase, from Savings, equal payments, a record that already holds it, one that came back.
// Hand figures: test/lib/late-card-payment/cases.js. Invented data only. `node test/test-late-card-payment-attacks-1.js`
const { attacks } = require('./lib/late-card-payment/cases');
require('./lib/late-card-payment/prove')(attacks, 0, 2).then(() => process.exit(0), error => { console.error(error); process.exit(1); });
