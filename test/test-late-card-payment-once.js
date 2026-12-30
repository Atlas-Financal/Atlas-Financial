'use strict';
// A card payment that the ledger lists only after its pay period was saved comes off once, in the running period, and not again in the one after.
// Hand figures: test/lib/late-card-payment/cases.js. Invented data only. `node test/test-late-card-payment-once.js`
const { rows, kinds } = require('./lib/late-card-payment/cases');
require('./lib/late-card-payment/prove')([...rows, ...kinds], 0, 1).then(() => process.exit(0), error => { console.error(error); process.exit(1); });
