'use strict';
require('./ledger-simulator/monthly-income-day').proveMonthlyIncomeDay()
  .then(() => console.log('PASS monthly income schedule'))
  .catch(error => { console.error(error); process.exitCode = 1; });
