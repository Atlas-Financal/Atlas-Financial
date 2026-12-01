'use strict';

// #1712 (Budget page truth audit, part 4 item 10): the Bills account card printed "now" beside a bank reading the
// page itself had dated. OD-068 counts a sync from today or the previous household day as current; a refused
// refresh shown from an older retained cohort is dated, so its card prints the figure and the reading's own date
// only. The invented household, its seed and days are the simulator's; the retained display follows the same two
// server calls as replay.js (server memory, then Live.withLatestCompleteRefresh).
const assert = require('node:assert/strict');
const Live = require('../../scripts/live-plan');
const Memory = require('../../scripts/server-observation-memory');
const F = require('../../public/forecast');
const { date, world } = require('./household');
const { observation } = require('./replay');
const { loadStackPage } = require('../lib/budget-page-harness');

const context = 'invented-ledger-simulator';
const SEED = 73;

// The Bills account card head as the Stack page draws it (tags stripped, spaces collapsed).
async function billsHead(data) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered', 'the simulator Stack page must render');
  const html = page.blockHtml('cards');
  const at = html.indexOf('data-stack-card="billsacct"');
  assert.ok(at >= 0, 'the Bills account card is drawn for the active pay period');
  const card = html.slice(html.lastIndexOf('<details', at), html.indexOf('</details>', at));
  return card.slice(card.indexOf('<summary'), card.indexOf('</summary>')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

// A refused day-N refresh displayed from the day-0 qualified cohort, as the server does.
function retainedDisplay(qualified, refused) {
  const memory = Memory.create();
  memory.publish(context, { schema: Memory.SCHEMA, payload: qualified.payload }, {
    context, householdAccountId: context, lastBudgetAccountId: context, credentialSource: 'env',
    data: qualified.data, checkedAt: qualified.payload.fetchedAt,
  }, undefined, F.cardActivityForDisplay(qualified.data));
  const retained = memory.readDisplay(context);
  assert.ok(retained, 'the qualified day-0 cohort is retained');
  const stamp = refused.payload.fetchedAt;
  return Live.withLatestCompleteRefresh(retained, { source: 'provider', checkedAt: stamp, attemptedAt: stamp,
    reason: refused.data.liveOverlay.reason });
}

async function proveDatedBillsReading() {
  const fresh = await observation(SEED, 1, []);
  assert.ok(fresh.qualified, 'control: the day-1 simulator reading is qualified');
  const day = (fresh.data.liveOverlay.effectiveAsOf || fresh.data.meta.asOf);
  assert.equal(day, date(1));
  const label = new Date(day + 'T12:00:00Z').toLocaleDateString('en-CA', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const freshHead = await billsHead(fresh.data);
  assert.match(freshHead, new RegExp('^Bills account Bank reading ' + label + ' \\$[\\d,]+ now$'),
    'control: a current reading keeps "now" (OD-068)');

  // #1797: a relied-on card last synced the day before the cash reading, so the page's own
  // data time (the oldest relied-on sync, printed as "Last updated") is the earlier day.
  // The Bills figure is today's, but "now" beside that older page time would disagree with
  // it: the figure and its own bank-reading date stand alone, no word added.
  const mixedInput = world(SEED, 1, []);
  const { providerId } = require('./household');
  for (const a of mixedInput.payload.plaid_accounts) a.plaid_last_successful_update = date(1) + 'T12:00:00Z';
  const cardAccount = mixedInput.payload.plaid_accounts.find(a => a.id === providerId('card'));
  cardAccount.plaid_last_successful_update = date(0) + 'T12:00:00Z';
  const mixed = await observation(SEED, 1, [], null, mixedInput);
  assert.ok(mixed.qualified, '#1797: the day-1 cash reading still qualifies with an older card sync');
  const mixedHead = await billsHead(mixed.data);
  const mixedAmount = freshHead.match(/\$[\d,]+/)[0];
  assert.equal(mixedHead, 'Bills account Bank reading ' + label + ' ' + mixedAmount,
    '#1797: no "now" when the page data time (oldest relied-on sync) is an earlier day than the Bills reading');

  // Day 3: every balance is still the day-1 stock (the bank missed a full day), so the refresh is refused.
  const input = world(SEED, 3, []);
  const stock = new Map(world(SEED, 1, []).payload.plaid_accounts.map(a => [a.id, a]));
  for (const a of input.payload.plaid_accounts) {
    const was = stock.get(a.id);
    assert.ok(was, 'every day-3 account has its day-1 stock');
    Object.assign(a, { balance: was.balance, balance_last_update: was.balance_last_update, last_fetch: was.last_fetch });
  }
  const error = console.error;
  console.error = () => {}; // the refused refresh logs its reason; the assertion below reads it from the view
  let refused;
  try { refused = await observation(SEED, 3, [], null, input); } finally { console.error = error; }
  assert.equal(refused.qualified, false, 'a two-day-old cohort is not a current reading');
  assert.equal(refused.data.liveOverlay.reason, 'stale-live-cash-evidence', 'refused for its dated cash, nothing else');
  const shown = retainedDisplay(fresh, refused);
  assert.ok(shown.liveOverlay.retainedRefresh, 'the page is served the dated, retained view');
  const datedHead = await billsHead(shown);
  const amount = freshHead.match(/\$[\d,]+/)[0];
  assert.equal(datedHead, 'Bills account Bank reading ' + label + ' ' + amount,
    '#1712: a dated Bills reading prints its figure and its own date, with no "now"');
  return { freshHead, datedHead };
}

module.exports = { proveDatedBillsReading };

if (require.main === module) {
  proveDatedBillsReading().then(r => console.log('dated Bills reading (#1712):', JSON.stringify(r)), e => {
    console.error(e); process.exit(1);
  });
}
