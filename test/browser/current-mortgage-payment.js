'use strict';

const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const { mortgageObservation, sheetKey } = require('../ledger-simulator/current-mortgage-payment');

async function main() {
  try {
    const { data } = mortgageObservation();
    const app = await H.openBudget(data, { view: 'stack' });
    const { page } = app;
    try {
      const opener = page.locator(`[data-row="mortgage"] [data-stack-sheet="${sheetKey}"]`);
      assert.match(await opener.innerText(), /Mortgage\s+\$817/);
      await opener.click();
      const sheet = page.locator('.stack-sheet[role="dialog"]');
      assert.equal(await sheet.locator('.stack-sheet-big').innerText(), '$817');
      assert.equal(await sheet.locator('.stack-sheet-big + .stack-sheet-check[aria-label="Paid"]').count(), 1);
      const history = (await sheet.locator('.stack-sheet-hist li').allInnerTexts())
        .map(row => row.replace(/\s+/g, ' ').trim());
      assert.deepEqual(history, ['Oct 10 $817 ✓', 'Sep 9 $799 ✓', 'Aug 9 $817']);
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  } finally { await H.closeBrowser(); }
  console.log('Verified the linked mortgage posting from the served Stack waterfall.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
