'use strict';
// #2386 S1 (owner rule, Dale, #821 7551983625; Dot, #2307 7590736916 and 7594141358 (b)): a card month with no statement yet is planned
// at the row's own previous statement minimum, estimated, even when the monthly row carries no standing plan amount of its own, so the
// line is never blank. Invented data only, through the real observer, live plan and the served page. The statement for the month wins
// when it exists. With no statement or standing amount, #2445 shows one due row without a figure; explicit zero and fixed-interest
// behavior remain separate, and a later statement is never read for an earlier month. The dated amount schedule
// precedence is proven in test-future-minimums-carry-current (section 6, with a mutant): the served harness publishes no row for a card
// with an amount schedule even on main, so it cannot show it here.
const assert = require('node:assert/strict');
const Live = require('../../scripts/live-plan');
const { loadStackPage } = require('../lib/budget-page-harness');
const identity = { rules: [], billPaymentPayees: [] };
const identityModule = require.resolve('../../docs/connectivity/transaction-identity.json');
const worldModule = require.resolve('../fixtures/card-coverage-aggregate-world');
const backfillModule = require.resolve('../fixtures/card-backfill-data');
function loadWorld() {
  const modules = [identityModule, backfillModule, worldModule];
  const prior = modules.map(id => require.cache[id]);
  require.cache[identityModule] = { id: identityModule, loaded: true, exports: identity };
  try { return require(worldModule).world; }
  finally { modules.forEach((id, i) => { if (prior[i]) require.cache[id] = prior[i]; else delete require.cache[id]; }); }
}
const statement = (scheduledDate, dueDate, minimum) => ({ scheduledDate, dueDate, minimum, currency: 'cad', confidence: 'confirmed', dateConfidence: 'confirmed' });
const SEPTEMBER = statement('2026-09-25', '2026-09-26', 25);
const OCTOBER = statement('2026-10-25', '2026-10-26', 31);

async function read({ amount = 'absent', statements = [SEPTEMBER], schedule = null, fixed = null, confidence = undefined } = {}) {
  const world = loadWorld();
  const x = world([], { asOf: '2026-10-03', minimumDate: '2026-09-25', identity, edit(example) {
    // One monthly row on the 25th. Its September statement is the previous one; October has none unless a case supplies it.
    const row = example.data.plan.obligations[0];
    delete row.date; delete row.lastDue; row.frequency = 'monthly'; row.day = 25; row.firstDue = '2026-09-25';
    if (amount === 'absent') delete row.amount; else row.amount = amount;
    if (confidence !== undefined) row.confidence = confidence;
    if (statements.length) row.statementOccurrences = statements.map(item => ({ ...item }));
    if (schedule) row.amountSchedule = schedule;
    if (fixed) row.fixedInterestMinimum = fixed;
    for (const account of example.payload.accounts) account.last_fetch = account.plaid_last_successful_update = account.updated_at;
  } });
  const { data } = Live.fromObservation(x);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const views = page.context().recommendation.payPeriodViews;
  // The October occurrence falls on or just after the 25th/26th: the pay period of 2026-10-16 to 2026-10-29.
  const due = views.find(view => view.start === '2026-10-16');
  assert.ok(due, 'the October occurrence has its pay period');
  const row = (due.bills || []).find(bill => bill.id === 'travel') || null;
  // An unknown amount withholds the Credit publication and the Bills split whole: they read null, never a number.
  const credit = due.stackSummary.credit, bills = due.stackSummary.bills;
  const line = credit && credit.lines.find(item => item.id === 'travelvisa');
  return { due, row, line, pick: row && [row.date, row.amount, row.confidence], figures: JSON.stringify({
    minimum: line ? line.minimum.amount : null, trust: line ? line.minimum.trust : null,
    bills: bills && bills.cardMinimums ? bills.cardMinimums.find(card => card.debtId === 'travelvisa')?.amount ?? null : null,
    surplusCredit: due.stackSummary.surplus.terms ? due.stackSummary.surplus.terms.credit : null }) };
}

async function proveNoStandingAmountCarriesPreviousStatement() {
  // (1) No standing amount, a September statement of 25, nothing for October: the October line is 25, estimated, on its own scheduled date,
  // in the Credit line, the Bills card-minimum split and the planned Surplus deduction (one reader). Red on main: the row published nothing.
  const carried = await read();
  assert.equal(JSON.stringify(carried.pick), JSON.stringify(['2026-10-25', 25, 'estimated']), 'the October occurrence carries the September minimum, estimated, on its own date');
  assert.equal(carried.figures, JSON.stringify({ minimum: 25, trust: 'estimated', bills: 25, surplusCredit: 25 }), 'Credit line, Bills split and Surplus read one figure');
  assert.equal(carried.row.displayAmountTrust, 'estimated', 'shown as an estimate, never more certain');
  // (2) The month's own statement wins, at its own date and certainty.
  const statedOctober = await read({ statements: [SEPTEMBER, OCTOBER] });
  assert.equal(JSON.stringify(statedOctober.pick), JSON.stringify(['2026-10-26', 31, 'confirmed']), 'the October statement replaces the stand-in');
  assert.equal(statedOctober.figures, JSON.stringify({ minimum: 31, trust: 'calculated', bills: 31, surplusCredit: 31 }));
  // (3) No statement or standing amount: disclose the scheduled occurrence, not a figure or settlement.
  const none = await read({ statements: [] });
  const rows = none.due.bills.filter(bill => bill.id === 'travel');
  assert.equal(rows.length, 1, 'the unpriced October minimum appears exactly once');
  assert.equal(none.row.date, '2026-10-25', 'use the scheduled date');
  assert.equal(none.row.amountUnknown, true);
  assert.equal(none.row.glanceKind, 'still-due');
  assert.equal(none.row.displayAmountBasis, 'schedule');
  for (const key of ['amount', 'planned', 'actual', 'remaining']) {
    assert.equal(none.row[key], null, 'no invented or carried ' + key);
  }
  assert.notEqual(none.row.stackBillPaid, true);
  assert.notEqual(none.row.status, 'PAID');
  const figures = JSON.parse(none.figures);
  for (const key of ['minimum', 'bills', 'surplusCredit']) {
    assert.equal(figures[key], null, key + ' remains unavailable');
  }
  assert.equal(none.due.stackSummary.credit.totals.deduction.amount, null);
  assert.equal(none.due.periodBillLoad, null);
  assert.equal(none.due.balanceAfterDeductions, null);
  assert.equal(none.due.stackSummary.surplus.amount, null);
  // (4) An explicit zero is not "absent": it keeps its own path and is not replaced by the statement.
  const zero = await read({ amount: 0 });
  assert.equal(zero.row, null, 'an explicit zero standing amount is not made the previous statement');
  // (5) A standing plan amount keeps its existing behaviour (the statement minimum, not the plan amount, as since #2389).
  const standing = await read({ amount: 40 });
  assert.equal(standing.figures, carried.figures, 'a row with a standing amount reads the same carried minimum as before');
  // (5b) No future leak: a LATER statement with no statement for the earlier month reads unknown, never that later minimum; with an
  // earlier statement present, the month reads the earlier one, not the later (nearest strictly earlier record only).
  const NOVEMBER = statement('2026-11-25', '2026-11-26', 44);
  const later = await read({ statements: [NOVEMBER] });
  assert.equal(later.row, null, 'a later statement alone is never read for October');
  const both = await read({ statements: [SEPTEMBER, NOVEMBER] });
  assert.equal(JSON.stringify(both.pick), JSON.stringify(['2026-10-25', 25, 'estimated']), 'October reads September, never November');
  // (5c) A fixed interest minimum is not changed: a row with and without a standing amount reads the same carried figure, and the
  // month's own statement is still floored by the fixed minimum (50, not 31).
  const FIXED = { balance: 3000, rate: 20, asOf: '2026-09-01' };
  const fixedAbsent = await read({ fixed: FIXED });
  const fixedStanding = await read({ amount: 30, fixed: FIXED });
  assert.equal(fixedAbsent.figures, fixedStanding.figures, 'a fixed interest row reads the same with or without a standing amount');
  assert.equal(fixedAbsent.pick[1], 25, 'and carries the previous statement, not the fixed amount');
  const fixedOwn = await read({ fixed: FIXED, statements: [SEPTEMBER, OCTOBER] });
  assert.equal(JSON.stringify([fixedOwn.pick[1], fixedOwn.pick[2]]), JSON.stringify([50, 'confirmed']), 'the month\'s own statement is still floored by the fixed minimum');
  // (6) A supplied unknown tag is not made an estimate.
  const unknown = await read({ confidence: 'unknown' });
  assert.equal(unknown.row, null, 'an unknown-tagged row is not carried and publishes nothing (unchanged)');
}
module.exports = { proveNoStandingAmountCarriesPreviousStatement, read };
if (require.main === module) proveNoStandingAmountCarriesPreviousStatement().then(() => console.log('PASS'), e => { console.error(e); process.exit(1); });
