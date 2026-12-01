'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadStackPage } = require('../lib/budget-page-harness');
const { bankReading, serve, IDENTITY, IDENTITY_RULES, YESTERDAY, PAYDAY } = require('./payday-previous-day-budget');

async function provePaydayMoneyPanel() {
  // The old bill has a matching posted debit on all three reads. The only
  // bill in the new period is due on payday and has no matching debit.
  const cases = [
    { requestDay: YESTERDAY, evidenceDay: YESTERDAY, expected: '$0.00' },
    { requestDay: PAYDAY, evidenceDay: YESTERDAY, expected: '$90.00' },
    { requestDay: PAYDAY, evidenceDay: PAYDAY, expected: '$90.00' },
  ];
  const originalRead = fs.readFileSync;
  fs.readFileSync = (file, ...args) => {
    if (typeof file === 'string' && path.resolve(file) === IDENTITY) return JSON.stringify(IDENTITY_RULES);
    return originalRead.call(fs, file, ...args);
  };
  try {
    for (const { requestDay, evidenceDay, expected } of cases) {
      const { observation, data } = await serve(bankReading({ requestDay, evidenceDay, utilityPosted: true }));
      assert.equal(observation.qualified, true);
      const page = await loadStackPage({ data });
      assert.equal(page.status(), 'rendered');
      const panel = page.document.__root.querySelector('#stack-budget-today-evidence').innerHTML;
      const headline = panel.match(/<h3>Bills & required minimums<\/h3><span class="instruction-amount">(\$[\d,.]+)/);
      assert.equal(headline?.[1], expected,
        `#1870: the money panel on ${requestDay} with bank stock dated ${evidenceDay} shows the active bill requirement`);
    }
  } finally {
    fs.readFileSync = originalRead;
  }
}

module.exports = { provePaydayMoneyPanel };

if (require.main === module) {
  provePaydayMoneyPanel().then(() => console.log('PASS payday money panel (#1870)'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
