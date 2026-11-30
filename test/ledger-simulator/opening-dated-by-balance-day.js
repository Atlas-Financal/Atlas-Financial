'use strict';

// #1718 item 6 (OD-068 follow-up): a saved opening is dated by its balances' own household day, never by the day it
// is written. Lunch Money's daily bank sync can land late in the evening, which is already the next day in UTC. If
// such a reading opened the plan on the day it was written, the plan would carry balances from the evening before
// as that day's opening.
//
// The simulator's invented household, read through the production paginated reader. Every required cash balance is
// stamped 23:20 Vancouver on day D (06:20 UTC on D + 1), and the reading is taken on D + 1. The opening writer's
// preview (`canonical-refresh.js` `previewFrom`, the step every opening write is approved from):
//
//   - refuses an opening dated D + 1 (the day it is written): each posted chequing balance is dated D, not fresh;
//   - accepts the same balances, fresh by exact day, for an opening dated D (their balance day).
//
// The expected days are written from the household-day rule here, not read from the code. Invented data only.
const assert = require('node:assert/strict');
const { world, date } = require('./household');
const { fetchPayload } = require('./transport');
const C = require('../../scripts/canonical-refresh');

const CASH = ['chequing-a', 'chequing-b', 'savings'];
// The simulator household's savings is a pool account the opening preview does not read as a posted balance (it is
// MISSING on every day), so the dating proof is on the two chequing balances it does read.
const POSTED = ['chequing-a', 'chequing-b'];

async function proveOpeningDatedByBalanceDay(seed = 73, day = 5) {
  const input = world(seed, day, []);
  const reading = await fetchPayload(input.payload, day, null);
  // 23:20 Vancouver on D: D + 1 in UTC (Vancouver is seven or eight hours behind; 06:20 or 07:20 UTC).
  const pacificOffset = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Vancouver', timeZoneName: 'shortOffset' })
    .formatToParts(new Date(date(day) + 'T12:00:00Z')).find(p => p.type === 'timeZoneName').value.replace('GMT', ''));
  const late = new Date(Date.parse(date(day) + 'T23:20:00.000Z') - pacificOffset * 3600000).toISOString();
  assert.equal(late.slice(0, 10), date(day + 1), 'precondition: 23:20 Vancouver on D is already D + 1 in UTC');
  const cashIds = new Set(input.accountMap.mappings.filter(m => m.canonical && m.canonical.collection === 'cash'
    && CASH.includes(m.canonical.id)).map(m => String(m.providerAccountId)));
  assert.equal(cashIds.size, CASH.length, 'the simulator maps the three required cash accounts');
  const payload = structuredClone(reading);
  for (const account of payload.accounts) {
    if (cashIds.has(String(account.id))) Object.assign(account, { balance_last_update: late, updated_at: late });
  }
  payload.fetchedAt = date(day + 1) + 'T18:00:00.000Z';

  const preview = asOf => C.previewFrom({ provider: 'lunchmoney', payload: structuredClone(payload), accountMap: input.accountMap,
    data: structuredClone(input.data), identity: input.identity, fetchedAt: payload.fetchedAt }, { cutoverAsOf: asOf }).preview.openingCutover;
  const cash = cutover => POSTED.map(id => (cutover.accountFreshness || []).find(row => row.locator === 'cash:' + id) || null);

  const written = preview(date(day + 1));
  assert.deepEqual(cash(written).map(row => [row && row.evidenceDate, row && row.freshForRequestedAsOf]),
    POSTED.map(() => [date(day), false]), '#1718: each chequing balance is dated D (its household day), not fresh for D + 1');
  assert.equal(written.status, 'BLOCKED', '#1718: an opening dated the day it is written (D + 1) is refused');
  assert.ok((written.blockers || []).filter(b => b.code === 'stale-posted-opening-evidence'
    && POSTED.some(id => b.locator === 'cash:' + id)).length === POSTED.length, 'each chequing balance blocks it as stale');

  const balanceDay = preview(date(day));
  assert.deepEqual(cash(balanceDay).map(row => [row && row.evidenceDate, row && row.freshForRequestedAsOf, row && row.freshnessBasis]),
    POSTED.map(() => [date(day), true, C.FRESHNESS_EXACT_DAY]), 'the same balances are fresh, by exact day, for an opening dated D');
  assert.ok(!(balanceDay.blockers || []).some(b => b.code === 'stale-posted-opening-evidence' && POSTED.some(id => b.locator === 'cash:' + id)),
    'no chequing balance blocks the opening dated its balance day');
}

module.exports = { proveOpeningDatedByBalanceDay };

if (require.main === module) {
  proveOpeningDatedByBalanceDay().then(() => console.log('PASS opening dated by its balance day (#1718 item 6)'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
