'use strict';

const assert = require('node:assert/strict');
const { date, providerId, world } = require('./household');
const { observation } = require('./replay');
const { loadStackPage } = require('../lib/budget-page-harness');

const SEED = 37;
const DAY = 25; // Nov 3. The invented cards' latest statement cycle began Oct 14.
const CARD = 'travelvisa';
const READING_DATE = /<time datetime="([^"]+)" data-stack-credit-as-of>/;

async function show(balanceDay, priorDay = null) {
  const input = world(SEED, DAY, []);
  const providerCard = input.payload.plaid_accounts.find(row => row.id === providerId('card'));
  const storedCard = input.data.debts.find(row => row.id === CARD);
  // Keep the single Oct 9 posted $2.11 purchase. The other card and the rest
  // of the feed still have current activity. The stock matches the stored one.
  input.payload.transactions = input.payload.transactions.filter(
    row => row.plaid_account_id !== providerCard.id || row.date === '2026-10-09');
  const quietRows = input.payload.transactions.filter(row => row.plaid_account_id === providerCard.id);
  assert.deepEqual(quietRows.map(row => [row.date, Number(row.amount)]), [['2026-10-09', 2.11]]);
  const expectedBalance = (Math.round(storedCard.balance * 100) + 211) / 100;
  storedCard.balance = expectedBalance;
  providerCard.balance = String(expectedBalance);
  providerCard.balance_last_update = balanceDay ? balanceDay + 'T12:00:00Z' : null;
  if (priorDay) storedCard.evidenceDate = priorDay;
  else delete storedCard.evidenceDate;

  const reading = await observation(SEED, DAY, [], null, input);
  assert.ok(reading.qualified, 'the quiet transaction history leaves the normal observation qualified');
  assert.equal(reading.data.meta.asOf, date(DAY));
  assert.ok(!reading.data.liveOverlay.overlays.some(row => row.locator === 'debts:' + CARD && row.field === 'balance'),
    'the provider reported the same posted balance, so no balance replacement was needed');

  const page = await loadStackPage({ data: reading.data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(period => period.start === page.selectedKey());
  assert.equal(view.role, 'active');
  const line = view.stackSummary.credit.lines.find(row => row.id === CARD);
  const rowHtml = id => {
    const row = page.blockHtml('credit').split('data-stack-sheet="card:' + id + '"')[1]?.split('</button>')[0];
    assert.ok(row, 'the real Credit renderer draws ' + id);
    return row;
  };
  assert.equal(line.balance.amount, expectedBalance, 'the published stock is the opening plus the one invented purchase');
  return { line, html: rowHtml(CARD), sibling: rowHtml('cashback') };
}

async function proveQuietCardReadingDate() {
  const stale = await show('2026-10-13');
  assert.equal(stale.line.balance.asOf, '2026-10-13', 'the matched stock takes the actual older balance reading date');
  assert.equal(stale.line.balance.trust, 'estimated', 'a reading before the statement cycle remains estimated');
  assert.match(stale.html, /<time datetime="2026-10-13" data-stack-credit-as-of>as of Oct\.? 13<\/time>/,
    'the Credit row shows the dated stock using the existing wording');
  assert.doesNotMatch(stale.sibling, READING_DATE, 'the active card with a current reading stays unmarked');

  const current = await show('2026-11-03', '2026-10-09');
  assert.equal(current.line.balance.asOf, '2026-11-03', 'the same quiet ledger can have a current reading');
  assert.equal(current.line.balance.trust, 'calculated');
  assert.doesNotMatch(current.html, READING_DATE, 'old activity alone cannot produce a stale date');

  const unknown = await show(null);
  assert.equal(unknown.line.balance.asOf, null, 'the opening and fetch dates do not supply missing balance evidence');
  assert.equal(unknown.line.balance.trust, 'estimated');
  assert.doesNotMatch(unknown.html, READING_DATE);

  const future = await show('2026-11-04');
  assert.equal(future.line.balance.asOf, null, 'a reading after the page date cannot date the stock');
  assert.doesNotMatch(future.html, READING_DATE);

  const newerStored = await show('2026-10-13', '2026-10-17');
  assert.equal(newerStored.line.balance.asOf, '2026-10-17', 'an older repeat cannot replace the stock’s newer known date');
  assert.equal(newerStored.line.balance.trust, 'calculated');
  assert.match(newerStored.html, /<time datetime="2026-10-17" data-stack-credit-as-of>/);
}

module.exports = { proveQuietCardReadingDate };

if (require.main === module) {
  proveQuietCardReadingDate().then(() => console.log('PASS quiet card balance reading date (#1762 item 6)'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
