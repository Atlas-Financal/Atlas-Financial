'use strict';
/* The HELOC minimum's settlement derives from the paying-side evidence the Credit line reads (lead 13 on the live
 * contradiction after #1641: the Credit row read the HELOC minimum covered while currentPeriodAction.bills, nextDue and
 * nextPaymentOut still read it unverified and overdue). One authority: Dale's ruling (#821 7161929211, "It can be counted
 * when it leaves the bills account") and Grok Bot's note line `card payment: HELOC` (rule 17, Plan #6), as #1641 reads them
 * (cardPeriodMovements → periodPayerPayments → payingSidePayment). The Bills row, the cash walk, nextDue and nextPaymentOut
 * now read that same figure through coveredCardMinimum, so they cannot disagree with the Credit line.
 *   1. A noted Bills payment above the minimum: Credit covered, and the HELOC minimum row settled ('represented') at the
 *      paid amount with nothing remaining, on the action list and the period view; the walk no longer carries it, so
 *      nextPaymentOut counts one overdue payment (the card minimum), not two.
 *   2. The same payment un-noted: unverified on both sides, carried and overdue, as before.
 *   3. A noted payment below the minimum: not covered on Credit, and partly covered on the row (the remainder still due).
 *   4. Mutant: the HELOC branch removed restores the independent verdict (the noted payment reads unverified again).
 * Invented data only: the #1641 fixture world, as of 2026-08-24 with a prior cash reading on 2026-08-20, so the walk
 * carries the HELOC minimum due 2026-08-22 (planned 210) as it does live. Expectations are written by hand. */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const Forecast = require('../public/forecast');
const { fixture } = require('./fixtures/card-posted-period-movement-data');
const { loadStackPage } = require('./lib/budget-page-harness');

const PAID = '2026-08-18';
const AS_OF = '2026-08-24';
const PRIOR = '2026-08-20';
const billsDebit = (amount, extra = {}) => ({ id: 'to-heloc', date: PAID, atlasAccountId: 'chequing-a', accountRole: 'household-cash',
  categoryLabel: 'Payment, Transfer', amount, currency: 'cad', pending: false,
  original_name: 'EF789 TFR-TO 7654321', displayedPayee: 'EF789 TFR-TO 7654321', ...extra });
const NOTE = { notes: 'HELOC payment\ncard payment: HELOC' };

function world(rows) {
  const { plan, debts, overlay, packet } = fixture();
  debts.push({ id: 'heloc', label: 'Example HELOC', structure: 'Interest-only revolving — never amortises', secured: true,
    balance: 42025.35, evidenceDate: AS_OF, limit: 60000, pending: 0, rate: 4.9 });
  const travel = plan.obligations.find(o => o.debtId === 'travelvisa');
  travel.amount = 20;
  plan.obligations.push({ ...JSON.parse(JSON.stringify(travel)), id: 'heloc-minimum', debtId: 'heloc', name: 'HELOC minimum', amount: 210 });
  plan.cardPurchaseCoverage.opening.asOf = '2026-08-13';
  plan.opening = { asOf: AS_OF, priorAsOf: PRIOR };
  packet.syncEvidence.push({ id: 'chequing-a', role: 'household-cash', syncEvidence: 'proven', fields: { last_fetch: true } });
  packet.syncEvidence.push({ id: 'heloc', role: 'heloc', syncEvidence: 'proven', fields: { last_fetch: true } });
  packet.observationAsOf = AS_OF;
  packet.coverageThrough = AS_OF;
  packet.transactionWindow.endDate = AS_OF;
  packet.transactions = rows.map(raw => {
    const { notes, original_name, ...row } = raw;
    return { ...row, ...Forecast.classifyCurrentPeriodTransaction.derivedFlags(raw, plan),
      coverageRef: 'invented-' + row.id, savingsPostingEvidence: row.pending ? 'pending' : 'posted' };
  });
  overlay.overlays = overlay.overlays.map(item => ({ ...item, evidenceDate: AS_OF }));
  overlay.overlays.push({ locator: 'debts:heloc', field: 'balance', proposedValue: 42025.35, evidenceDate: AS_OF });
  return { meta: { asOf: AS_OF }, accounts: [], revolvingExtra: [], plan, debts,
    liveOverlay: { ...overlay, operatingPlan: 'live', currentPeriodActuals: packet } };
}

async function read(rows, Engine, pendingCoverage) {
  const data = world(rows);
  if (pendingCoverage) data.liveOverlay.currentPeriodActuals.pendingCoverage = pendingCoverage;
  const page = await loadStackPage({ data, ...(Engine ? { Forecast: Engine } : {}) });
  assert.equal(page.status(), 'rendered');
  const rec = page.context().recommendation;
  const view = rec.payPeriodViews.find(v => v.timelineRole === 'current');
  const line = view.stackSummary.credit.lines.find(l => l.id === 'heloc');
  const action = (rec.currentPeriodAction.bills || []).filter(b => b.id === 'heloc-minimum');
  const shown = (view.bills || []).filter(b => b.id === 'heloc-minimum');
  assert.equal(action.length, 1, 'one HELOC minimum row on the action list');
  assert.equal(shown.length, 1, 'one HELOC minimum row on the period view');
  const carried = rec.sim.events.filter(e => e.debtId === 'heloc' && e.date === '2026-08-22' && e.amount < 0);
  return { line, row: action[0], shown: shown[0], carried, nextDue: Forecast.nextDue(rec.sim.events, AS_OF),
    nextOut: Forecast.nextPaymentOut(rec.sim.events, AS_OF) };
}

test('1. a noted Bills payment above the minimum settles the HELOC minimum at the paid amount, on every reading', async () => {
  const r = await read([billsDebit(300, NOTE)]);
  assert.equal(r.line.paidBack.amount, 300);
  assert.equal(r.line.minimumCovered.value, true, 'Credit: covered');
  assert.equal(r.row.settlement, 'represented', 'action list: settled');
  assert.equal(r.row.actual, 300, 'at the paid amount, not the plan 210');
  assert.equal(r.row.remaining, 0);
  assert.equal(r.row.minimumCoverage.source, 'Forecast.periodPayerPayments');
  assert.equal(r.row.minimumCoverage.trust, 'calculated');
  assert.equal(r.shown.status, 'PAID', 'period view: PAID');
  assert.equal(r.shown.settlement, 'represented');
  assert.equal(r.shown.actual, 300);
  assert.equal(r.carried.length, 0, 'the walk no longer carries it');
  // Due today: the card minimum 20 (carried from 08-22) and Internet 85. 20 + 85 = 105; the HELOC's 210 is gone.
  assert.equal(r.nextOut.amount, 105);
  assert.equal(r.nextOut.overdueCount, 1, 'one overdue payment (the card minimum), not two');
  assert.notEqual(r.nextDue.what, 'HELOC minimum');
});

test('2. the same payment un-noted stays unverified on both sides, carried and overdue', async () => {
  const r = await read([billsDebit(300)]);
  assert.equal(r.line.minimumCovered.value, false, 'Credit: not covered');
  assert.equal(r.row.settlement, 'unverified');
  assert.equal(r.row.actual, null);
  assert.equal(r.row.remaining, 210);
  assert.equal(r.row.minimumCoverage, undefined);
  assert.equal(r.shown.status, 'still due');
  assert.equal(r.carried.length, 1, 'carried');
  assert.equal(r.nextOut.amount, 20 + 85 + 210);
  assert.equal(r.nextOut.overdueCount, 2);
});

test('OD-056 shows an in-flight HELOC payment on Credit while its cash settlement stays posted-only', async () => {
  // OD-088: the in-flight debit is on Paid back, and the minimum stays not yet paid until it posts.
  const pending = await read([billsDebit(210, { ...NOTE, pending: true })]);
  assert.deepEqual([pending.line.paidBack.amount, pending.line.paidBack.trust, pending.line.minimumCovered.value],
    [210, 'estimated', false]);
  assert.equal(pending.row.settlement, 'unverified');
  assert.equal(pending.row.remaining, 210);
  assert.equal(pending.carried.length, 1);

  const rows = [billsDebit(150, NOTE), billsDebit(60, { ...NOTE, id: 'awaiting-post', pending: true })];
  const mixed = await read(rows);
  assert.deepEqual([mixed.line.paidBack.amount, mixed.line.paidBack.trust, mixed.line.minimumCovered.value],
    [210, 'estimated', false], 'the posted 150 is short of 210, so the pending 60 does not cover the minimum');
  assert.equal(mixed.row.actual, 150);
  assert.equal(mixed.row.remaining, 60, 'the posted part alone settles the cash obligation');

  const partial = await read(rows, undefined, 'partial');
  assert.deepEqual([partial.line.paidBack.amount, partial.line.paidBack.trust, partial.line.minimumCovered.value],
    [null, 'unavailable', 'unknown'], 'an incomplete pending ledger withholds repayment progress');
  assert.deepEqual([partial.row.actual, partial.row.remaining], [150, 60], 'posted cash settlement remains visible');
});

test('3. a noted payment below the minimum is partly covered: the remainder stays due', async () => {
  const r = await read([billsDebit(150, NOTE)]);
  assert.equal(r.line.paidBack.amount, 150);
  assert.equal(r.line.minimumCovered.value, false, 'Credit: not covered');
  assert.notEqual(r.row.settlement, 'represented', 'never settled below the minimum');
  assert.equal(r.row.actual, 150);
  assert.equal(r.row.remaining, 60, '210 − 150');
  assert.equal(r.row.minimumCoverage.status, 'partial');
  assert.notEqual(r.shown.status, 'PAID');
  // The walk carries only the remainder: 20 + 85 + 60.
  assert.equal(r.nextOut.amount, 165);
});

test('4. mutant: removing the HELOC branch restores the independent verdict and is caught', async () => {
  const { readForecastPageProbe, readForecastBillsSource, compileForecastPageProbe } = require('./lib/engine-source');
  const source = readForecastBillsSource();
  const anchor = "    if (event.debtId === 'heloc') {\n";
  assert.equal(source.split(anchor).length, 2, 'anchor found exactly once');
  const forecast = compileForecastPageProbe({
    ...readForecastPageProbe(),
    bills: source.replace(anchor, "    if (false) {\n"),
  }, module, 'no-heloc-branch');
  const r = await read([billsDebit(300, NOTE)], forecast);
  assert.equal(r.line.minimumCovered.value, true, 'Credit still covered');
  assert.equal(r.row.settlement, 'unverified', 'the mutant reads the noted payment unverified: test 1 rejects it');
  assert.equal(r.nextOut.overdueCount, 2);
});
