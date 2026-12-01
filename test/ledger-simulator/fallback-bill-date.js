'use strict';

const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const F = require('../../public/forecast');

function fallbackWorld(review, linkedFrom = '2026-10-01') {
  const w = H.baseWorld('2026-10-14');
  const bill = { id: 'studio', label: 'Invented studio', confidence: 'confirmed', dateConfidence: 'confirmed',
    frequency: 'monthly', day: 20, payingAccount: 'chequing-a', amount: 80 };
  w.bills = [bill, { ...bill, id: 'unlinked', label: 'Invented unlinked studio' }];
  w.identityRules.push({ eventId: bill.id, linkedFrom, lunchMoneyRecurringIds: ['71'], direction: 'debit',
    atlasAccountId: 'chequing-a' });
  if (review) w.recurringItems = { status: 'read', read: { unexpectedPaginationEvidence: false,
    requestedWindow: { startDate: w.windowStart, endDate: w.asOf }, items: [{ providerId: '71', status: 'reviewed',
      unavailableFields: [], criteria: { startDate: '2026-01-01', endDate: null, granularity: review, quantity: review === 'day' ? 10 : 1,
        anchorDate: '2026-10-19', amount: '80.00', currency: 'CAD', plaidAccountId: '9001', manualAccountId: null },
      matches: { expectedOccurrenceDates: [], foundTransactions: [] } }] } };
  return w;
}

function proveFallbackBillDate() {
  for (const [review, linkedFrom, day, tag] of [
    ['day', '2026-10-01', '2026-10-20', 'estimated'],
    [null, '2026-10-01', '2026-10-20', 'estimated'],
    ['month', '2026-10-01', '2026-10-19', 'confirmed'],
    ['day', '2026-11-01', '2026-10-20', 'confirmed'],
  ]) {
    H.resetCaptures();
    const w = fallbackWorld(review, linkedFrom);
    const { data, error } = H.dataOf(w);
    assert.ifError(error);
    assert.equal(data.liveOverlay.applied, true);
    const rec = F.recommend(data.plan, w.asOf, F.budgetRecommendInputs(data, { periods: [] }));
    const period = rec.defaultView.calendarPeriods.find(p => p.start <= w.asOf && w.asOf <= p.end);
    const rows = period.bills.filter(b => b.id === 'studio');
    assert.deepEqual(rows.map(b => [b.date, b.dateConfidence]), [[day, tag]], String(review) + ' from ' + linkedFrom);
    assert.deepEqual(data.plan.bills.find(b => b.id === 'unlinked'), w.bills[1], 'unlinked bill keeps its own date evidence');
    assert.equal(w.bills[0].dateConfidence, 'confirmed', 'canonical input is unchanged');
  }
}

// Optional browser proof using the default Budget route and the ordinary observer output.
async function proveFallbackBillSheet() {
  await H.withBudget(fallbackWorld('day'), async ({ page, errors }) => {
    const served = await page.evaluate(async () => {
      const data = await (await fetch('/data.json')).json();
      return data.plan.bills.find(bill => bill.id === 'studio').dateConfidence;
    });
    assert.equal(served, 'estimated');
    const row = page.locator('[data-stack-sheet="bill:studio@2026-10-20"]').first();
    if (!await row.isVisible()) await row.locator('xpath=ancestor::details[1]/summary').click();
    await row.click();
    await page.locator('.stack-sheet-big').first().waitFor({ state: 'visible' });
    const lines = await page.locator('.stack-sheet-plain:visible').allInnerTexts();
    assert.ok(lines.includes('Oct 20'), 'the bill sheet prints the planned date');
    assert.doesNotMatch(lines.join(' '), /estimated|confirmed/i);
    assert.deepEqual(errors, []);
  }, { view: 'stack' });
}

module.exports = { proveFallbackBillDate };

if (require.main === module) {
  proveFallbackBillDate();
  if (process.argv.includes('--browser')) {
    proveFallbackBillSheet().finally(H.closeBrowser).catch(error => { console.error(error); process.exitCode = 1; });
  }
}
