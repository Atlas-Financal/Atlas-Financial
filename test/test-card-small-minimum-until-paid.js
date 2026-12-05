'use strict';
// #2035 / OD-088. The hand-ledger proof is test/ledger-simulator/card-small-minimum-until-paid.js.
// Invented data only. `node test/test-card-small-minimum-until-paid.js`
const { proveSmallCardMinimumUntilPaid } = require('./ledger-simulator/card-small-minimum-until-paid');

proveSmallCardMinimumUntilPaid();
console.log('PASS a small card minimum stays owed to the cent until the payment posts');
