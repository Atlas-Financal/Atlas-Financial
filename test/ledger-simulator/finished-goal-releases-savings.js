'use strict';

// Dale (#821 7563782364, with the late-tag clarification 7563806796) and Dot's FINISH (#2307 7563892628): a goal whose own date
// has passed is finished from the day after its date: it claims nothing, takes no share and leaves the card's needed total,
// its tagged transactions kept only as its record; an open goal claims max(0, goal less tagged Spent); the observed Savings
// balance then pours due-date-first into the goals that remain. A transaction tagged after a goal finished changes only that
// goal's record. Read through the observer, Forecast and the served Stack savings card; invented data only.
// Hand figures from the invented seed: kite 251.85 due Oct 21, loom 251.85 due Dec 11, balance 261.01 after the loom card
// purchase 28.99 (loom's claim is then 222.86); Oct 21 is day 12 (kite due today), Oct 22 is day 13.
const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const { update } = require('./savings-item-remaining');
const { cardPurchase } = require('./savings-item-remaining-fixture');
const { loadStackPage } = require('../lib/budget-page-harness');
const { walk } = require('../lib/served-visibility');

const KITE_TAG = 72101;
const tagged = (id, tag, cents, date) => input => {
  const template = input.payload.transactions.find(tx => Number(tx.amount) === 28.99) || input.payload.transactions[0];
  input.payload.transactions.push({ ...template, id, tag_ids: [tag], amount: (cents / 100).toFixed(2), date, is_pending: false,
    status: 'reviewed', payee: 'Invented kite supplier', original_name: 'INVENTED KITE SUPPLIER ' + id });
};
async function read(day, ...edits) {
  const data = await update(Memory.create(), cardPurchase(), day, 29000, 120, input => edits.forEach(edit => edit && edit(input)));
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(period => period.timelineRole === 'current');
  const savings = view.stackSummary.savings;
  const share = id => { const item = savings.items.find(row => row.id === 'commitment:' + id); return item ? [item.saved, item.needed] : null; };
  const sheet = id => { try { return walk(page.sandbox.StackSheet.html(page.context(), 'savings:commitment:' + id)).text; } catch (error) { return null; } };
  return { kite: share('kite'), loom: share('loom'), kiteSheet: sheet('kite'), totals: { needed: savings.totals.needed, saved: savings.totals.saved,
    unallocated: savings.totals.unallocated }, details: savings.details || [] };
}

async function proveFinishedGoalReleasesSavings() {
  const today = await read(12);
  assert.deepEqual(today.kite, [251.85, 251.85], 'a goal dated today is still open and claims its full amount');
  assert.equal(today.totals.needed, 474.71);

  const after = await read(13);
  assert.deepEqual(after.kite, [null, null], 'the day after its date the goal is finished: display-only, no claim, no share, no figure');
  assert.deepEqual(after.loom, [222.86, 222.86], 'the later goal receives the released balance, to its own claim');
  assert.equal(after.totals.needed, 222.86, 'the finished goal leaves the needed total');
  assert.equal(after.totals.unallocated, 38.15, 'the rest of the observed balance stays unallocated');

  // A transaction tagged to the goal after it finished is only its record: nothing else moves.
  const late = await read(13, tagged(990001, KITE_TAG, 10000, '2026-10-22'));
  assert.deepEqual([late.kite, late.loom, late.totals], [after.kite, after.loom, after.totals],
    'a late tag never reopens the goal, never changes its claim and never changes another goal’s funding');

  // The finished goal's sheet still lists its Spent and tagged transactions as its record (no new label).
  assert.match(late.kiteSheet, /Spent[^$]*\$100/, 'the finished goal\u2019s sheet shows its tagged Spent');
  assert.match(late.kiteSheet, /Invented kite supplier/, 'and lists the tagged transaction');

  // In the next pay period the finished goal is still its record only (OD-062: listed with its tally, no figures, outside the
  // totals) until two weeks after its date; the goals that remain are unaffected.
  const next = await read(15);
  assert.deepEqual(next.kite, [null, null], 'next pay period: the finished goal is a figure-less record');
  assert.deepEqual(next.loom, [222.86, 222.86]);
  assert.equal(next.totals.needed, 222.86);

  // Open goal part-spent: its claim is the goal less the tagged Spent, so the released cash reaches the later goal.
  const part = await read(1, tagged(990002, KITE_TAG, 10000, '2026-10-10'));
  assert.deepEqual(part.kite, [151.85, 151.85], 'part-spent open goal: claim 251.85 less 100.00');
  const over = await read(1, tagged(990003, KITE_TAG, 30000, '2026-10-10'));
  assert.deepEqual(over.kite, [0, 0], 'overspent open goal: claim zero, never negative');
}

module.exports = { proveFinishedGoalReleasesSavings };
if (require.main === module) proveFinishedGoalReleasesSavings().then(() => console.log('PASS finished goals release Savings and open goals claim goal less Spent'), error => {
  console.error(error);
  process.exitCode = 1;
});
