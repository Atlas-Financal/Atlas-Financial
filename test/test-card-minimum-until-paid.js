'use strict';
// D12 / OD-088. The hand-ledger proof is test/ledger-simulator/card-minimum-until-paid.js.
// Invented data only. `node test/test-card-minimum-until-paid.js`
const { proveCardMinimumUntilPaid } = require('./ledger-simulator/card-minimum-until-paid');

proveCardMinimumUntilPaid();
console.log('PASS an unpaid card minimum counts against Surplus until the payment posts');
