'use strict';

const { test } = require('node:test');
const { checkRunning, checkFinished, checkSaves, checkEarlierPeriods, checkRetained } = require('./ledger-simulator/line-payment-capitalised-plan');

test('A line of credit planned as added interest: outside payments above the plan on the running page', checkRunning);
test('The same on the finished page', checkFinished);
for (const day of ['2027-07-02', '2027-07-06', '2027-07-15']) {
  test('Saved first on ' + day + ' by refresh and by timer, and after a restart', () => checkSaves(day));
}
test('The periods a small payment from Bills left in', checkEarlierPeriods);
test('The same readings survive a live refresh and its replay', checkRetained);
