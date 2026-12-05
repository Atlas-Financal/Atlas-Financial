'use strict';
// D3c. The hand-ledger proof is test/ledger-simulator/credit-dropdown-planned-repayment.js.
// Invented data only. `node test/test-credit-dropdown-planned-repayment.js`
const { proveCreditDropdownPlannedRepayment } = require('./ledger-simulator/credit-dropdown-planned-repayment');

proveCreditDropdownPlannedRepayment()
  .then(() => console.log('PASS the Credit dropdown shows planned repayments and their capped paid figures'))
  .catch(error => { console.error(error); process.exit(1); });
