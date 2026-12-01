'use strict';

// #1990: two identity rules that name one bill and one Lunch Money recurring
// item but record different linkedFrom months cannot establish a cutover, and
// the order the rules arrive in must never choose the bill's date. Simulator
// household, seed 73, read on day 1 (Oct 10). The kiln bill is planned on the
// 12th; the invented recurring item sits on the 14th. Everything else is the
// simulator's. Rule 17: Atlas only reads the existing links; nothing is written
// and no schedule is invented, so a conflicting pair leaves the plan's own date.
//
// The oracle is the simulator's own plan: with no link at all the kiln bill is
// due on the 12th, estimated. A link recording one month (October) moves the
// October occurrence to the item's 14th, confirmed (the control: proves the
// fixture can move the date at all). Two links recording October and November
// must serve the unlinked plan's dates in both orders.
const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');
const { world, date, providerId } = require('./household');

const SEED = 73;
const READ_DAY = 1;
const RECURRING_ID = '7130990';
const PLAN_DUE = date(3);
const ITEM_DUE = date(5);

function serve(linkMonths, { reverse = false } = {}) {
  const input = world(SEED, READ_DAY, []);
  const base = input.identity.rules.find((row) => row.eventId === 'kiln');
  assert.ok(base, 'the invented bill has an identity rule');
  const rules = linkMonths.map((month) => ({ ...base, lunchMoneyRecurringIds: [RECURRING_ID], linkedFrom: month }));
  if (reverse) rules.reverse();
  input.identity.rules = input.identity.rules.filter((row) => row !== base).concat(linkMonths.length ? rules : [base]);
  input.payload.recurringItems = {
    status: 'read',
    read: {
      unexpectedPaginationEvidence: false,
      requestedWindow: { startDate: input.payload.transactionWindow.startDate, endDate: date(READ_DAY) },
      items: [{
        providerId: RECURRING_ID,
        status: 'reviewed',
        unavailableFields: [],
        criteria: {
          startDate: '2025-01-01', endDate: null, granularity: 'month', quantity: 1,
          anchorDate: ITEM_DUE, currency: 'CAD',
          plaidAccountId: String(providerId('bills')), manualAccountId: null,
        },
        matches: { expectedOccurrenceDates: [], foundTransactions: [] },
      }],
    },
  };
  const { data, report } = Live.fromObservation(input);
  assert.equal(data.liveOverlay.applied, true);
  const advice = Forecast.recommend(data.plan, data.meta.asOf, Forecast.budgetRecommendInputs(data));
  const rows = [];
  for (const view of [...advice.payPeriodViews, ...(advice.defaultView?.calendarPeriods || [])]) {
    for (const bill of view.bills || []) if (bill.id === 'kiln') rows.push([bill.date, bill.dateConfidence ?? null]);
  }
  const refused = (data.liveOverlay.currentPeriodActuals?.lunchMoneyRecurring?.refused || [])
    .filter((row) => row.billId === 'kiln').map((row) => row.reasonCode);
  return { rows: rows.sort((a, b) => a[0].localeCompare(b[0])), refused, bill: data.plan.bills.find((b) => b.id === 'kiln') };
}

async function proveBillLinkConflictingMonths() {
  const unlinked = serve([]);
  assert.ok(unlinked.rows.some(([d]) => d === PLAN_DUE), 'control: the unlinked kiln bill is due on its planned day');
  const single = serve(['2026-10-01']);
  assert.ok(single.rows.some(([d, c]) => d === ITEM_DUE && c === 'confirmed'),
    'control: one recorded link month moves the October occurrence to the item day, confirmed');
  assert.deepEqual(single.refused, [], 'control: one link month is not refused');

  const forward = serve(['2026-10-01', '2026-11-01']);
  const backward = serve(['2026-10-01', '2026-11-01'], { reverse: true });
  assert.deepEqual(forward.rows, backward.rows, 'reversing the rules changes no served date or trust tag');
  assert.deepEqual(forward.rows, unlinked.rows, 'conflicting link months leave the plan\'s own dates');
  assert.ok(forward.rows.every(([, confidence]) => confidence !== 'confirmed'), 'no occurrence is published as confirmed');
  assert.equal(forward.bill.timingBefore, undefined, 'no cutover is written onto the bill');
  assert.deepEqual(forward.refused, ['link-anchor-conflict'], 'the refusal names the conflict');
  assert.deepEqual(backward.refused, ['link-anchor-conflict'], 'the same refusal in the reversed order');
  return { unlinked: unlinked.rows, single: single.rows, conflict: forward.rows };
}

module.exports = { proveBillLinkConflictingMonths };

if (require.main === module)
  proveBillLinkConflictingMonths().then(
    (r) => console.log('#1990 conflicting link months: order never picks the date', JSON.stringify(r)),
    (e) => {
      console.error(e.stack);
      process.exitCode = 1;
    }
  );
