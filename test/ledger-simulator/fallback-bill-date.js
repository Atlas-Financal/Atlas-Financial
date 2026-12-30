'use strict';

const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const F = require('../../public/forecast');
const Live = require('../../scripts/live-plan');
const { buildPacket } = require('../../scripts/assistant-packet');
const { checkNoScheduleBills } = require('../lib/check-no-schedule-bills');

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

function proveFallbackSettlement() {
  const w = fallbackWorld(null);
  w.bills[0].day = 12;
  const rule = w.identityRules.find(row => row.eventId === 'studio');
  rule.payeePattern = 'Invented studio';
  w.transactions.push(H.lm({ date: '2026-10-12', account: 'chequing-a', payee: rule.payeePattern, amount: 80 }));
  // RP-BILLS owner Rule 2 (a name alone never settles a bill): the debit carries no recurring id, so the payee match needs
  // the bill's own payment history: the complete history read carries September's posted 80 (history only).
  w.amountHistory = { transactions: [H.lm({ date: '2026-09-12', account: 'chequing-a', payee: rule.payeePattern, amount: 80 })] };
  H.productionOpening(w);
  const canonical = H.canonicalOf(w, H.planOf(w));
  const before = H.clone(canonical);
  const observe = () => Live.fromObservation({ data: canonical, payload: H.rawPayload(w),
    accountMap: H.accountMapOf(w), identity: H.identityOf(w) });
  const linked = observe();
  assert.deepEqual(linked.report.recurringBillDateFallbacks, [{ billId: 'studio', fallbackFrom: '2026-10-01' }]);
  checkNoScheduleBills(assert.ok, before.plan.bills, canonical.plan.bills, linked.data.plan.bills, linked.report);
  assert.deepEqual(linked.data.plan.bills[0].timingBefore,
    { from: '2026-10-01', frequency: 'monthly', day: 12, dateConfidence: 'confirmed' });
  assert.deepEqual(linked.data.plan.opening.representedEvents,
    [{ id: 'studio', date: '2026-10-12', effectiveAsOf: w.asOf }]);

  // The same posted debit settles the same occurrence with only payee identity.
  delete rule.lunchMoneyRecurringIds;
  const unlinked = observe();
  assert.deepEqual(unlinked.report.recurringBillDateFallbacks || [], []);
  assert.deepEqual(unlinked.data.plan.bills, before.plan.bills);
  assert.deepEqual(linked.data.plan.opening.representedEvents, unlinked.data.plan.opening.representedEvents);
  const settled = linked.report.currentPeriodActuals.representedActuals;
  assert.ok(settled.some(row => row.id === 'studio' && row.date === '2026-10-12' && row.actual === 80));
  assert.deepEqual(settled, unlinked.report.currentPeriodActuals.representedActuals);
  assert.deepEqual(canonical, before);
}

function proveFallbackBillDate() {
  proveFallbackSettlement();
  // Last month's qualified payment and this month's wrong-account debit cannot settle this occurrence.
  for (const [asOf, account, status, actual, remaining, settlesWhen] of [
    ['2026-09-14', null, 'PAID', 80, 0],
    ['2026-10-14', null, 'to confirm', null, 80],
    ['2026-10-14', 'chequing-b', 'to confirm', null, 80],
    ['2026-10-14', 'chequing-a', 'PAID', 80, 0],
    ['2026-10-14', null, 'PAID', 80, 0, 'schedule-trust-on-due'],
  ]) {
    H.resetCaptures();
    const w = fallbackWorld(null, '2026-09-01');
    w.asOf = asOf;
    w.bills[0].day = 12;
    const payee = 'Invented studio';
    const rule = w.identityRules.find(row => row.eventId === 'studio');
    rule.payeePattern = payee;
    if (settlesWhen) rule.settlesWhen = settlesWhen;
    w.transactions.push(H.lm({ date: '2026-09-12', account: 'chequing-a', payee, amount: 80 }));
    // RP-BILLS owner Rule 2: the September payment needs its own history too: August's posted 80 (complete history read).
    w.amountHistory = { transactions: [H.lm({ date: '2026-08-12', account: 'chequing-a', payee, amount: 80 })] };
    if (account) w.transactions.push(H.lm({ date: '2026-10-12', account, payee, amount: 80 }));
    const { data, error } = H.dataOf(w);
    assert.ifError(error);
    const rec = F.recommend(data.plan, asOf, F.budgetRecommendInputs(data, { periods: [] }));
    const active = rec.payPeriodViews.find(period => period.role === 'active');
    const bill = active.bills.find(row => row.id === 'studio');
    assert.deepEqual([bill.status, bill.actual, bill.remaining, bill.dateConfidence], [status, actual, remaining, 'estimated']);
    if (asOf === '2026-10-14') {
      const packet = buildPacket({ data, periods: [], env: {}, questionsMarkdown: '', now: asOf + 'T12:00:00Z' });
      const published = packet.forecast.currentPeriodAction.bills.find(row => row.id === 'studio' && row.date === bill.date);
      assert.ok(published, 'the packet lists the October occurrence');
      assert.deepEqual([published.actual, published.remaining, published.settlementBasis], [actual, remaining, settlesWhen]);
    }
  }
  for (const [review, linkedFrom, day, tag, status, originalConfidence = 'confirmed'] of [
    ['day', '2026-10-01', '2026-10-20', 'estimated', 'to confirm'],
    [null, '2026-10-01', '2026-10-20', 'estimated', 'to confirm'],
    ['month', '2026-10-01', '2026-10-19', 'confirmed', 'still due'],
    ['day', '2026-11-01', '2026-10-20', 'confirmed', 'still due'],
    [null, '2026-11-01', '2026-10-20', 'estimated', 'still due', 'estimated'],
  ]) {
    H.resetCaptures();
    const w = fallbackWorld(review, linkedFrom);
    w.bills[0].dateConfidence = originalConfidence;
    const { data, error } = H.dataOf(w);
    assert.ifError(error);
    assert.equal(data.liveOverlay.applied, true);
    const rec = F.recommend(data.plan, w.asOf, F.budgetRecommendInputs(data, { periods: [] }));
    const period = rec.defaultView.calendarPeriods.find(p => p.start <= w.asOf && w.asOf <= p.end);
    const rows = period.bills.filter(b => b.id === 'studio');
    assert.deepEqual(rows.map(b => [b.date, b.dateConfidence]), [[day, tag]], String(review) + ' from ' + linkedFrom);
    assert.equal(rows[0].status, status);
    assert.equal(period.bills.find(b => b.id === 'unlinked').status, 'still due');
    assert.deepEqual(data.plan.bills.find(b => b.id === 'unlinked'), w.bills[1], 'unlinked bill keeps its own date evidence');
    assert.equal(w.bills[0].dateConfidence, originalConfidence, 'canonical input is unchanged');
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
    if (!await row.isVisible()) await row.locator('xpath=ancestor::details[1]/summary//*[@class="sc-go"]').click();
    await row.click();
    await page.locator('.stack-sheet-big').first().waitFor({ state: 'visible' });
    const lines = await page.locator('.stack-sheet-plain:visible').allInnerTexts();
    assert.ok(lines.includes('To confirm'), 'the selected fallback occurrence has no confirmed payment');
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
