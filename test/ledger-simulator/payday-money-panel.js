'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadStackPage } = require('../lib/budget-page-harness');
const { bankReading, serve, IDENTITY, IDENTITY_RULES, YESTERDAY, PAYDAY } = require('./payday-previous-day-budget');

// The panel that printed this is gone from the page (Dale, 2026-12-29). What Forecast publishes for it stays: the bills still
// to pay, from the running period while the bank is a day behind, else from the payday allocation.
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
      const { currentPeriodAction: action, payPeriodViews: views, paydayAllocation } = page.context().recommendation;
      const running = views.find(row => row.timelineRole === 'current' && row.start === action.periodStart);
      const required = action.scheduledActionsOnly === true ? running.remainingBills : paydayAllocation.obligations.wanted;
      assert.equal('$' + required.toFixed(2), expected,
        `#1870: ${requestDay} with bank stock dated ${evidenceDay} publishes the active bill requirement`);
    }
  } finally {
    fs.readFileSync = originalRead;
  }
}

module.exports = { provePaydayMoneyPanel };

if (require.main === module) {
  provePaydayMoneyPanel().then(() => console.log('PASS payday bill requirement (#1870)'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
