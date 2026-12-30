'use strict';
// A late card payment when December's Surplus was moved to Savings: only what the transfer moved too much comes off in January.
// Hand figures: test/lib/late-card-payment/cases.js. Invented data only. `node test/test-late-card-payment-transfers.js`
const { transfers } = require('./lib/late-card-payment/cases');
require('./lib/late-card-payment/prove')(transfers).then(() => process.exit(0), error => { console.error(error); process.exit(1); });
