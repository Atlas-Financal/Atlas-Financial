'use strict';

// #2415 call 2 (Dot, #2307 7603298124 / 7604407498). A goal whose funding requirement is still unresolved stops the Savings pour; a passed
// date alone does not prove it finished or zero, so it must stop the pour on BOTH sides of payday, exactly as Forecast's own allocation does.
// Before: the card dashed every goal on the last day of the pay period, then dropped the unresolved goal on payday and showed the next goal
// fully funded with an unallocated figure while Forecast still withheld it. Invented household (seed 37), read through the real observation
// path and the served Stack card. Day 13 is the last day of the pay period; day 14 is payday; day 27 is two weeks after the goal's date.
// Controls: the same goal proved (retires by date as before), the same goal closed by the owner (leaves the pour), and a missing tag anchor
// alone (every goal is unresolved on both days: no flip, so the anchor is not what this proves).
const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const { update, cardPurchase } = require('./savings-item-remaining-fixture');
const { loadStackPage } = require('../lib/budget-page-harness');

const BEFORE_PAYDAY = 13, PAYDAY = 14, TWO_WEEKS_AFTER = 27;
const GOAL = 'commitment:kite', LATER = 'commitment:loom';
const unproved = input => { input.data.plan.commitments.find(goal => goal.id === 'kite').confidence = 'unknown'; };
const ownerClosed = input => { unproved(input); input.data.plan.commitments.find(goal => goal.id === 'kite').settledOn = '2026-10-20'; };
const anchorOnly = input => { input.accountMap.savingsLinks.anchorRevision = 999; };

async function read(day, edit) {
  const data = await update(Memory.create(), cardPurchase(), day, 29000, 120, edit);
  const page = await loadStackPage({ data });
  const savings = page.context().recommendation.payPeriodViews.find(view => view.timelineRole === 'current').stackSummary.savings;
  const row = id => { const item = savings.items.find(entry => entry.id === id); return item ? [item.saved, item.needed] : undefined; };
  return { balance: savings.totals.balance, unallocated: savings.totals.unallocated, goal: row(GOAL), later: row(LATER),
    held: savings.totals.reasons.includes('pour-stopped-at-unknown-need'), left: savings.totals.reasons.includes('items-two-weeks-after-date-left') };
}

async function proveUnresolvedGoalHoldsPastPayday() {
  // Control: a proved goal retires by its date as before; the later goal is funded and the unallocated figure shows, on both days.
  const provedBefore = await read(BEFORE_PAYDAY), provedPayday = await read(PAYDAY);
  assert.deepEqual(provedBefore, provedPayday, 'a proved goal: nothing changes across payday');
  assert.deepEqual(provedPayday.later, [222.86, 222.86]);
  assert.equal(provedPayday.unallocated, 38.15);
  assert.equal(provedPayday.held, false);

  // The case: the same goal with an unresolved requirement. Everything that depends on it is withheld on BOTH days; the proved Balance is kept.
  const before = await read(BEFORE_PAYDAY, unproved), payday = await read(PAYDAY, unproved);
  assert.equal(before.held, true, 'before payday the pour stops at the unresolved goal');
  assert.equal(before.later?.[0] ?? null, null, 'before payday the later goal is withheld');
  assert.equal(before.unallocated, null, 'and no unallocated figure is published');
  assert.equal(before.balance, provedBefore.balance, 'the proved Balance is kept');
  assert.deepEqual(payday, before, 'on payday the same unresolved requirement is held exactly as the day before: no flip to a funded later goal');

  // Owner close: the goal leaves the pour, so the later goal is funded exactly as in the proved control, on both days.
  for (const day of [BEFORE_PAYDAY, PAYDAY, TWO_WEEKS_AFTER]) {
    const closed = await read(day, ownerClosed);
    assert.deepEqual([closed.later, closed.unallocated, closed.balance, closed.held],
      [provedPayday.later, provedPayday.unallocated, provedPayday.balance, false], 'an owner-closed goal leaves the pour (day ' + day + ')');
  }

  // A missing tag anchor alone: every goal is unresolved on both days. Same card on both days, nothing funded, no flip.
  const anchorBefore = await read(BEFORE_PAYDAY, anchorOnly), anchorPayday = await read(PAYDAY, anchorOnly);
  assert.deepEqual(anchorPayday, anchorBefore, 'a missing anchor alone gives the same withheld card on both sides of payday');
  assert.equal(anchorPayday.later?.[0] ?? null, null);
  assert.equal(anchorPayday.unallocated, null);

  // Row visibility is unchanged: two weeks after its date the unresolved goal's row leaves the card, but it still holds the pour (as
  // Forecast's own allocation does) until it is proved or the owner closes it.
  const stale = await read(TWO_WEEKS_AFTER, unproved);
  assert.equal(stale.goal, undefined, 'the unresolved goal leaves the card two weeks after its date');
  assert.equal(stale.left, true);
  assert.equal(stale.held, true, 'but it still holds the pour');
  assert.equal(stale.later?.[0] ?? null, null);
  assert.equal(stale.unallocated, null);
}
module.exports = { proveUnresolvedGoalHoldsPastPayday };
if (require.main === module) {
  proveUnresolvedGoalHoldsPastPayday().then(() => console.log('PASS'), error => { console.error(error.message); process.exitCode = 1; })
    .finally(() => require('../acceptance/harness').closeBrowser?.());
}
