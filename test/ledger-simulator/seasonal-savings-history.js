'use strict';

const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const { loadStackPage } = require('../lib/budget-page-harness');
const Live = require('../../scripts/live-plan');
const Observer = require('../../scripts/provider-observe');
const { fetchPayload } = require('./transport');

const itemId = 'christmas-2026';
const sheetKey = 'savings:commitment:' + itemId;
const tagId = 71601;

async function read(asOf) {
  const w = H.baseWorld(asOf);
  w.savingsPool = {};
  w.commitments = [{ id: itemId, label: 'Invented seasonal item', date: '2026-12-25',
    amount: 100, sinkingFund: true, confidence: 'confirmed' }];
  w.tags = [{ id: tagId, name: 'Invented seasonal purchases' }];
  w.links = [{ tagId, goalRef: { kind: 'commitment', id: itemId }, occurrenceDate: '2026-12-25',
    effectiveFrom: '2026-12-01', effectiveThrough: '2027-01-06' }];
  w.transactions = [
    H.lm({ id: 91601, date: '2026-12-03', amount: 28, category: 'Gifts', tagIds: [tagId] }),
    H.lm({ id: 91602, date: '2027-01-07', amount: 71, category: 'Gifts', tagIds: [tagId] }),
    H.lm({ id: 91603, date: '2027-01-08', amount: -1400, category: 'Payroll', account: 'chequing-a',
      payee: 'Invented employer' }),
  ];
  const canonical = H.canonicalOf(w, H.planOf(w));
  const accountMap = H.accountMapOf(w);
  const identity = H.identityOf(w);
  const now = asOf + 'T18:00:00Z';
  const days = Live.livePostedHistoryDays(canonical, now, identity, accountMap);
  w.windowStart = Observer.lunchMoneyTransactionsUrl(now, days).startDate;
  const payload = await fetchPayload(H.rawPayload(w), 0, null, null, days);
  const { data } = Live.fromObservation({ data: canonical, accountMap, identity, payload });
  assert.equal(data.liveOverlay.applied, true, 'the current reading must reach the page');
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  return { start: payload.transactionWindow.startDate, card: page.blockHtml('cards'),
    sheet: page.sandbox.StackSheet.html(page.context(), sheetKey) };
}

async function proveSeasonalSavingsHistory() {
  // December 3 is the only tagged purchase inside the configured link. The
  // January 7 charge tests the distinct purchase and display cutoffs.
  for (const day of ['2027-01-08', '2027-01-09', '2027-01-10']) {
    const { start, card, sheet } = await read(day);
    assert.ok(start <= '2026-12-01', day + ': the requested history reaches the tag start');
    assert.ok(card.includes('data-stack-sheet="' + sheetKey + '"'), day + ': the item is listed');
    assert.match(sheet, /<dt>Spent<\/dt><dd[^>]*>\$28<\/dd>/, day + ': the sheet keeps the December purchase');
    assert.match(sheet, />Dec 3<\/span>/, day + ': the opened item dates its purchase');
    assert.equal((sheet.match(/<li\b/g) || []).length, 1, day + ': only the in-window purchase is listed');
  }
  const after = await read('2027-01-11');
  assert.ok(after.start > '2026-12-03', 'after the item leaves, its old purchase no longer extends the read');
  assert.ok(!after.card.includes('data-stack-sheet="' + sheetKey + '"'));
  assert.equal(after.sheet, null);
}

module.exports = { proveSeasonalSavingsHistory };
