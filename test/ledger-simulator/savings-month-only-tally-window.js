'use strict';

// #2410 (Dot FINISH, #2307 7598044297; owner month-end rule #821 7566240924): a goal given a month and no day stays open to the END of that
// month, so tagged spending in its last days counts in Spent, the transaction record and Remaining, and agrees with the card's claim. The tally
// window is the later of the incumbent cutoff (planning day plus 14 days) and the month end for a uniquely resolved COMMITMENT occurrence only;
// it never shortens a window, starts no new 14 days after month end, and stays bounded by the link's effective-through date. Invented figures:
// kite and loom are 251.85 each, Savings holds 261.01, the tagged purchase is 60 on kite (tag 72101).
const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const { update } = require('./savings-item-remaining');
const { build } = require('./habits');
const { providerId, date } = require('./household');
const { loadStackPage } = require('../lib/budget-page-harness');
const { walk } = require('../lib/served-visibility');

const dayNumber = iso => Math.round((Date.parse(iso + 'T00:00:00Z') - Date.parse(date(0) + 'T00:00:00Z')) / 864e5);
const reportedAt = (day, value) => input => {
  const pool = input.payload.plaid_accounts.find(row => row.id === providerId('pool'));
  pool.balance = value.toFixed(2);
  for (const row of input.data.plan.savingsPoolObservation.accounts) row.value = row.accountId === 'savings' ? value : 0;
  input.data.plan.savingsPoolObservation.asOf = date(day);
  for (const key of ['balance_last_update', 'last_update', 'balance_as_of']) if (pool[key] !== undefined) pool[key] = date(day) + 'T12:00:00Z';
};
function purchase(day, cents, tag) {
  const event = build(37, 'savings-card', day), ids = new Set(event.purchases[0].ids);
  for (const row of event.rows) if (ids.has(row.id)) Object.assign(row, { key: 'pool', cents, tags: [tag] });
  event.entries = event.entries.map(entry => ids.has(entry.id) ? { ...entry, key: 'pool', cents } : entry);
  event.purchases = event.purchases.map(row => ({ ...row, key: 'pool', versions: row.versions.map(v => ({ ...v, cents })) }));
  return event;
}
const kiteLinks = input => input.accountMap.savingsLinks.links.filter(link => (link.goalRef || {}).id === 'kite' || (link.goalRef || {}).id === 'invented-project');
// `when` is month wording with no day (the goal's own date is removed); `occurrence` is its planning day (the 15th).
async function show({ when, occurrence, bought, read, pooled = true, edits = [] }) {
  const data = await update(Memory.create(), purchase(dayNumber(bought), 6000, 72101), dayNumber(read), 29000, 120, input => {
    const kite = input.data.plan.commitments.find(item => item.id === 'kite');
    if (when) { delete kite.date; kite.when = when; }
    if (occurrence) for (const link of kiteLinks(input)) link.occurrenceDate = occurrence;
    if (!pooled) {
      const pool = input.data.plan.savingsEarmarks.pools[0];
      pool.goalRefs = pool.goalRefs.filter(ref => ref.id !== 'kite');
    }
    reportedAt(dayNumber(read), 261.01)(input);
    edits.forEach(edit => edit(input));
  });
  const page = await loadStackPage({ data });
  const view = page.context().recommendation.payPeriodViews.find(period => period.timelineRole === 'current');
  const savings = view.stackSummary.savings;
  const detail = (savings.details || []).find(item => /kite|group/.test(item.key));
  const item = savings.items.find(row => /kite|group/.test(row.id));
  const text = detail ? walk(page.sandbox.StackSheet.html(page.context(), 'savings:' + detail.key)).text.replace(/\s+/g, ' ') : null;
  const term = name => text && (text.match(new RegExp(name + ' \\| ([^|]+?)(?= \\||$)')) || [])[1];
  return { claim: item && [item.saved, item.needed], unallocated: savings.totals.unallocated, present: !!detail, text,
    spent: term('Spent'), remaining: term('Remaining'), goal: term('Goal'), listed: text ? /PAYPAL \*INVENTED WORKSHOP/.test(text) : false };
}
const OCT = { when: 'October 2026', occurrence: '2026-10-15' };
const NOV = { when: 'November 2026', occurrence: '2026-11-15' };
const setExact = day => input => {
  const kite = input.data.plan.commitments.find(item => item.id === 'kite');
  kite.date = day;
  for (const link of kiteLinks(input)) link.occurrenceDate = day;
};

async function proveSavingsMonthOnlyTallyWindow() {
  // 31-day month, open on its last full day: the purchase on day 30 is inside the month, outside the old planning-day window (through the 29th).
  for (const pooled of [true, false]) {
    const label = pooled ? 'pooled' : 'unpooled';
    const open = await show({ ...OCT, bought: '2026-10-30', read: '2026-10-31', pooled });
    assert.deepEqual([open.spent, open.remaining, open.listed], ['$60', '$191.85', true], `31-day ${label}: Spent, Remaining and the record include the last days`);
    assert.deepEqual(open.claim, [191.85, 191.85], `31-day ${label}: the card claim agrees with Spent and Remaining (goal less the same spending)`);
    // The last day itself: the purchase is read the next morning, when the month-only goal has finished; its dated Spent and record stay readable.
    const last = await show({ ...OCT, bought: '2026-10-31', read: '2026-11-01', pooled });
    assert.deepEqual([last.spent, last.listed], ['$60', true], `31-day ${label}: a purchase on the last day is in Spent and the record`);
    // 30-day month: the last day is the 30th.
    const thirty = await show({ ...NOV, bought: '2026-11-30', read: '2026-12-01', pooled });
    assert.deepEqual([thirty.spent, thirty.listed], ['$60', true], `30-day ${label}: a purchase on the last day is in Spent and the record`);
  }

  // Control: a purchase inside the incumbent window (the 29th) counts exactly as before.
  const inside = await show({ ...NOV, bought: '2026-11-29', read: '2026-11-30' });
  assert.deepEqual([inside.spent, inside.remaining, inside.claim], ['$60', '$191.85', [191.85, 191.85]], 'inside the incumbent window: unchanged');

  // Control: no new 14 days after month end. A purchase on the 2nd of the next month, read the 3rd, is not counted.
  const post = await show({ ...OCT, bought: '2026-11-02', read: '2026-11-03' });
  assert.deepEqual([post.spent, post.listed], ['$0', false], 'a post-month day is still outside the window');

  // Control: an earlier configured effective-through date still bounds the window (here the 29th): the 30th is not counted.
  const capped = await show({ ...OCT, bought: '2026-10-30', read: '2026-10-31',
    edits: [input => { for (const link of kiteLinks(input)) link.effectiveThrough = '2026-10-29'; }] });
  assert.deepEqual([capped.spent, capped.listed, capped.claim], ['$0', false, [251.85, 251.85]], 'the configured effective-through date still bounds it');

  // Control: an exact-date goal (including a real day-15 date) keeps its window: the 28th counts, and after the 29th the item has left the card.
  const exactIn = await show({ bought: '2026-10-28', read: '2026-10-29', edits: [setExact('2026-10-15')] });
  assert.deepEqual([exactIn.spent, exactIn.listed], ['$60', true], 'an exact-date goal on a day-15 date: inside its window, unchanged');
  const exactOut = await show({ bought: '2026-10-30', read: '2026-10-31', edits: [setExact('2026-10-15')] });
  assert.equal(exactOut.present, false, 'an exact-date goal on a day-15 date is not given month-end treatment: it has left the card');

  // Control: a tag link that resolves through a GROUP is not a uniquely resolved commitment occurrence: its window is not extended.
  const viaGroup = await show({ ...OCT, bought: '2026-10-30', read: '2026-10-31', edits: [input => {
    const plan = input.data.plan;
    plan.groups = [{ id: 'invented-project', label: 'Invented project' }];
    plan.commitments.find(item => item.id === 'kite').group = 'invented-project';
    for (const link of kiteLinks(input)) link.goalRef = { kind: 'group', id: 'invented-project' };
  }] });
  assert.deepEqual([viaGroup.spent, viaGroup.listed], ['$0', false], 'a group-resolved link keeps the incumbent window');
}

module.exports = { proveSavingsMonthOnlyTallyWindow };
if (require.main === module) proveSavingsMonthOnlyTallyWindow().then(() => console.log('ok'), error => { console.error(error); process.exitCode = 1; });
