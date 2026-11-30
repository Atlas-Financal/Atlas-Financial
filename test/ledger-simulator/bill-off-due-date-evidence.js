'use strict';

// #1705: reuse #1746's kiln journal and add an earlier posted occurrence
// linked by Lunch Money. The late-only option is an incumbent diagnostic
// control on invented input. The default path is the one under investigation.
const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');
const Memory = require('../../scripts/server-observation-memory');
const { world, date, providerId, terms } = require('./household');
const { build } = require('./habits');

const SEED = 73;
const READ_DAY = 5;
const DUE = date(3);
const PRIOR_DAY = -27;
const RECURRING_ID = '7130501';
const CENTS = terms(SEED).bill;

function read(habit, day, { history = true, native = false, lateOnly = false, pending = false, readDay = READ_DAY } = {}) {
  const current = build(SEED, habit, day);
  if (pending) {
    current.entries = [];
    Object.assign(current.rows[0], { pending: true, until: READ_DAY });
  }
  const earlier = build(SEED, 'bill-bills', PRIOR_DAY);
  const input = world(SEED, readDay, history ? [earlier, current] : [current]);
  const rule = input.identity.rules.find((row) => row.eventId === 'kiln');
  assert.ok(rule, 'the invented bill has an identity rule');
  rule.lunchMoneyRecurringIds = [RECURRING_ID];
  if (lateOnly) rule.postingDateRule = 'due-or-up-to-two-days-after';
  if (native) rule.settlementFrom = 'lunchmoney-matched-occurrences';

  const rawTransaction = (event) => input.payload.transactions.find((row) => row.id === event.rows[0].id);
  const foundTransactions = [];
  if (history) {
    const rawPrior = rawTransaction(earlier);
    assert.ok(rawPrior && !rawPrior.is_pending, 'the prior receipt is present and posted');
    rawPrior.recurring_id = Number(RECURRING_ID);
    foundTransactions.push({ date: rawPrior.date, transactionId: rawPrior.id });
  }
  const rawCurrent = rawTransaction(current);
  if (native) {
    assert.ok(rawCurrent && !rawCurrent.is_pending, 'the native link identifies a posted debit');
    rawCurrent.recurring_id = Number(RECURRING_ID);
    foundTransactions.push({ date: rawCurrent.date, transactionId: rawCurrent.id });
  }
  input.payload.recurringItems = {
    status: 'read',
    read: {
      unexpectedPaginationEvidence: false,
      requestedWindow: { startDate: input.payload.transactionWindow.startDate, endDate: date(readDay) },
      items: [{
        providerId: RECURRING_ID,
        status: 'reviewed',
        unavailableFields: [],
        criteria: {
          startDate: '2026-08-12', endDate: null, granularity: 'month', quantity: 1,
          anchorDate: '2026-08-12', currency: 'CAD',
          plaidAccountId: String(providerId('bills')), manualAccountId: null,
        },
        matches: {
          expectedOccurrenceDates: [date(PRIOR_DAY), DUE],
          missingTransactionDates: [!history && date(PRIOR_DAY), !native && DUE].filter(Boolean),
          foundTransactions,
        },
      }],
    },
  };

  // The simulator's default fake transport returns an empty recurring read.
  // Pass this invented packet to the production observer with the read intact.
  const { data, report } = Live.fromObservation(input);
  assert.equal(data.liveOverlay.applied, true);
  assert.equal(report.observationReceipt.readyForReconciliation, true);
  assert.ok(Memory.completeTransactionCohort(data) && !Memory.planWithheld(data), 'current, complete reading');
  const packet = data.liveOverlay.currentPeriodActuals;
  const links = packet.representedActuals.filter((row) => row.id === 'kiln');
  if (history) {
    const prior = links.filter((row) => row.date === date(PRIOR_DAY));
    assert.deepEqual(prior.map((row) => [row.postedOn, Math.round(row.actual * 100), row.paidTie]),
      [[date(PRIOR_DAY), CENTS, true]], 'the same bill has one earlier tied posted receipt');
  }

  const advice = Forecast.recommend(data.plan, data.meta.asOf, Forecast.budgetRecommendInputs(data));
  const active = advice.payPeriodViews.find((row) => row.role === 'active');
  const bill = active.bills.find((row) => row.id === 'kiln' && row.date === DUE);
  assert.ok(bill, 'the active Forecast keeps the scheduled occurrence');
  const settlements = links.filter((row) => row.date === DUE);
  const candidates = report.representedEventCandidates.filter((row) => row.id === 'kiln' && row.date === DUE);
  return { bill, settlements, candidates, rawCurrent, packet };
}

function expectUnsettled(result, label) {
  assert.deepEqual(result.candidates, [], label + ' produces no posted settlement candidate');
  assert.deepEqual(result.settlements, [], label + ' produces no posted settlement link');
  assert.equal(result.bill.stackBillPaid, false, label + ' leaves the bill unpaid');
  assert.equal(Math.round(result.bill.remaining * 100), CENTS, label + ' leaves the full amount due');
}

function expectSettled(result, postingDay, label) {
  assert.deepEqual(result.candidates.map((row) => row.postingDate), [date(postingDay)],
    label + ' produces one candidate for the original due date');
  assert.deepEqual(result.settlements.map((row) => [row.postedOn, Math.round(row.actual * 100)]),
    [[date(postingDay), CENTS]], label + ' produces one link for the journal amount');
  assert.equal(result.bill.stackBillPaid, true, label + ' marks the bill paid');
  assert.equal(Math.round(result.bill.remaining * 100), 0, label + ' leaves no amount due');
}

function proveBillOffDueDateEvidence({ expectOffDayLink = false } = {}) {
  expectSettled(read('bill-bills', 3), 3, 'due-day control');

  for (const [habit, day] of [
    ['bill-due-early-2', 1], ['bill-due-early-1', 2], ['bill-due-late-1', 4], ['bill-due-late-2', 5],
  ]) {
    const result = read(habit, day);
    const label = habit + ' with an earlier tied receipt';
    if (expectOffDayLink) {
      expectSettled(result, day, label);
    } else {
      expectUnsettled(result, label);
      assert.deepEqual(result.packet.transactions.filter((row) => row.date === date(day) && row.nearDueBillCandidate)
        .map((row) => row.nearDueBillCandidate), [{ id: 'kiln', date: DUE, offsetDays: day - 3 }],
      label + ' still has a near-due hold in the display packet');
    }
  }

  const late = read('bill-due-late-1', 4, { lateOnly: true });
  expectSettled(late, 4, 'same late debit with the incumbent late-only option');
  assert.equal(late.candidates[0].postingDateRelation, 'late-within-two-days');
  expectUnsettled(read('bill-due-early-2', 1, { lateOnly: true }), 'early debit under the late-only option');
  expectUnsettled(read('bill-renamed', 4, { lateOnly: true }), 'wrong payee inside an admitted window');
  expectUnsettled(read('bill-weekly', 4, { lateOnly: true }), 'wrong account inside an admitted window');
  expectUnsettled(read('bill-late', 7, { lateOnly: true, readDay: 7 }), 'debit more than two days later');
  expectUnsettled(read('bill-due-late-1', 4, { history: false }), 'unlinked debit without earlier posts');

  const native = read('bill-due-early-2', 1, { history: false, native: true });
  expectSettled(native, 1, 'native recurring link without earlier posts');
  assert.equal(native.settlements[0].occurrenceLink, 'provider-matched');

  const pending = read('bill-due-late-1', 4, { pending: true, lateOnly: true, readDay: 4 });
  assert.equal(pending.rawCurrent.is_pending, true);
  expectUnsettled(pending, 'visible pending debit');
  const disappeared = read('bill-due-late-1', 4, { pending: true, lateOnly: true });
  assert.equal(disappeared.rawCurrent, undefined);
  expectUnsettled(disappeared, 'disappearing pending debit');
}

module.exports = { proveBillOffDueDateEvidence };

if (require.main === module) {
  proveBillOffDueDateEvidence({ expectOffDayLink: process.argv.includes('--expect-off-day-link') });
  console.log('Off-due-date bill settlement and negative controls passed.');
}
