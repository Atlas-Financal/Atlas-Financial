'use strict';
// A late card payment beside another card's early one, a period without a figure, a payment listed again across a payday, a return listed first, and a
// row too far back to be read. Hand figures: test/lib/late-card-payment/cases.js. Invented data only. `node test/test-late-card-payment-review.js`
const assert = require('node:assert/strict');
const { reviewed, farBack } = require('./lib/late-card-payment/cases'), { far, driver } = require('./lib/late-card-payment/household');
(async () => {
  await driver.ready;
  for (const [name, rows, hand] of farBack) assert.deepEqual(await far(rows), hand, name + ': the page of April 5, both saved figures');
  await require('./lib/late-card-payment/prove')(reviewed);
})().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
