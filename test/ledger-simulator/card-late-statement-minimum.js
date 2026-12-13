'use strict';
// #1765: a posted payment in the next pay period can retire the one confirmed
// statement without rewriting the earlier cash close or spending the payment twice.
const assert = require('node:assert/strict');
const Live = require('../../scripts/live-plan');
const { loadStackPage } = require('../lib/budget-page-harness');
const identity = { rules: [], billPaymentPayees: [] };
const identityModule = require.resolve('../../docs/connectivity/transaction-identity.json');
const worldModule = require.resolve('../fixtures/card-coverage-aggregate-world');
const backfillModule = require.resolve('../fixtures/card-backfill-data');
const priorDue = '2026-09-25', payday = '2026-10-02', posted = '2026-10-03';
const minimum = 25;
const purchase = ['card', 80, '2026-09-20', 'purchase'];
function loadWorld() {
  const modules = [identityModule, backfillModule, worldModule];
  const prior = modules.map(id => require.cache[id]);
  require.cache[identityModule] = { id: identityModule, loaded: true, exports: identity };
  try { return require(worldModule).world; }
  finally {
    modules.forEach((id, i) => { if (prior[i]) require.cache[id] = prior[i]; else delete require.cache[id]; });
  }
}
function pair(amount = minimum, note = 'card payment: Travel Visa') {
  return [
    ['bills', amount, posted, 'cash', { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C',
      category_name: 'Transfer', notes: note }],
    ['card', -amount, posted, 'credit', { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU',
      category_name: 'Transfer' }],
  ];
}
async function read(world, rows, { newer = false, newerAmount = minimum, confirmed = true, reflected = false,
  plannedOnly = false, withSavings = false, twoCards = false, twoPrior = false, competing = false, represented = null, manual = false, asOf = posted } = {}) {
  const x = world(rows, { asOf, minimumDate: priorDue, identity, twoCards,
    ...(withSavings ? { reserveSavings: true, savingsOpening: 50 } : {}), edit(example) {
    if (withSavings) {
      const plan = example.data.plan;
      plan.groups = [{ id: 'club', label: 'Invented club', planSpendSummary: true }];
      plan.commitments = [{ id:'first', label:'Invented trip', group:'club', date:'2026-10-24', amount:500, confidence:'confirmed', adjustable:false, sinkingFund:true },
        { id:'second', label:'Invented gift', group:'club', date:'2026-11-02', amount:70, confidence:'confirmed', adjustable:false, sinkingFund:true }];
      plan.savingsEarmarks.pools[0].goalRefs = [{kind:'group',id:'club'}];
    }
    const row = example.data.plan.obligations[0];
    if (manual) example.data.plan.cardPurchaseCoverage.payDownOnly = [row.debtId];
    const statement = date => ({ scheduledDate: date, dueDate: date, minimum, currency: 'cad', confidence: 'confirmed' });
    if (confirmed) row.statementOccurrences = [{ ...statement(priorDue), ...(reflected ? { paymentsReflectedThrough: posted } : {}) }];
    if (twoPrior) example.data.plan.obligations.push({ ...row, id: 'another-invented-statement', date: '2026-09-27',
      statementOccurrences: [statement('2026-09-27')] });
    if (newer) example.data.plan.obligations.push({ ...row, id: 'new-invented-statement', date: '2026-10-06',
      statementOccurrences: plannedOnly ? [] : [{ ...statement('2026-10-06'), minimum: newerAmount }] });
    if (competing) example.data.plan.obligations.push({ ...row, id: 'second-minimum', debtId: 'mbna' });
    if (represented) example.data.plan.opening.representedEvents = [{ id: row.id, date: priorDue, effectiveAsOf: represented }];
    for (const account of example.payload.accounts) account.last_fetch = account.plaid_last_successful_update = account.updated_at;
  } });
  const { data } = Live.fromObservation(x);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectedKey(), asOf < '2026-10-16' ? payday : '2026-10-16');
  const { recommendation } = page.context();
  const view = recommendation.payPeriodViews.find(v => v.role === 'active');
  return { view, savings: recommendation.savingsFunding, plan: data.plan, sim: recommendation.sim, schedule: recommendation.planSpendPaydayFunding, views: recommendation.payPeriodViews, rows: view.bills.filter(b => b.carriedRemainder), coverage: recommendation.cardPurchaseCoverage,
    credit: view.stackSummary.credit.lines.find(line => line.id === x.cardId) };
}
async function proveLateStatementMinimum() {
  const world = loadWorld();
  const unpaid = await read(world, [purchase]);
  const paid = await read(world, [purchase, ...pair()]);
  assert.equal(paid.rows.length, 1, 'the one closed statement has one carried Bills row');
  assert.deepEqual([paid.rows[0].carriedRemainder.from, paid.rows[0].status, paid.rows[0].actual, paid.rows[0].remaining],
    [priorDue, 'PAID', minimum, 0]);
  const [payment] = paid.coverage.payments;
  assert.equal(paid.coverage.payments.length, 1, 'one pair stays one payment');
  assert.equal(payment.date, posted, 'do not rewrite the posting date');
  assert.deepEqual(Array.from(payment.minimumOccurrences, row => [row.scheduledDate, row.amount]),
    [[priorDue, minimum]], 'the payment settles the originating statement once');
  const closed = paid.coverage.minimumCoverage.find(m => !m.carriedFrom && m.scheduledDate === priorDue);
  assert.equal(closed.covered, 0, 'the late settlement does not rewrite the old period');
  assert.deepEqual([unpaid.credit.target.amount, unpaid.credit.stillToPayBack.amount, paid.credit.target.amount,
    paid.credit.paidBack.amount, paid.credit.stillToPayBack.amount],
  [80, 80, 80, minimum, 55], 'minimum is not added again to the independently qualified purchase remainder');
  assert.deepEqual([unpaid.view.plannedPeriodClose - paid.view.plannedPeriodClose,
    unpaid.view.stackSummary.surplus.amount - paid.view.stackSummary.surplus.amount],
  [0, 0], 'paying the reserved minimum cannot reduce the plan again');
  for (const [rows, settled, label] of [
    [[], 0, 'no payment'],
    [pair(20), 20, 'late partial settlement'],
    [pair(minimum, null), 0, 'unconfirmed statement purpose'],
    [[pair()[0]], 0, 'no qualified receipt'],
  ]) {
    const got = await read(world, rows);
    assert.equal(got.rows.length, 1, label);
    assert.equal(got.rows[0].remaining, minimum - settled, label);
    assert.equal(got.credit.minimumPaid.amount, settled, label);
    assert.equal(got.credit.minimumCovered.value, false, label);
    assert.equal(got.view.plannedPeriodClose, 1325, label + ': 500 plus 1000 less 150 less 25');
  }
  for (const [rows, options, label] of [
    [pair(), { confirmed: false }, 'no confirmed statement'],
    [pair(), { reflected: true }, 'already reflected through posting'],
    [pair(), { newer: true }, 'new issuer statement already includes the past due'],
  ]) {
    assert.equal((await read(world, rows, options)).rows.length, 0, label);
  }
  const unsettled = (observed, label) => {
    for (const row of observed.rows) assert.equal(row.remaining, minimum, label + ': no unsupported reduction');
    assert.ok(!observed.coverage.minimumCoverage.some(row => row.carriedFrom === priorDue && row.covered > 0),
      label + ': no unproved late payment reaches Forecast');
    assert.equal(observed.coverage.payments.some(payment => payment.minimumOccurrences.length > 0), false,
      label + ': no allocation to a statement');
  };

  // Keep the valid late pair present at a different amount. The extra
  // payment must genuinely reach the ambiguity-period guard; merely removing
  // the only eligible pair would make this proof pass without that guard.
  for (const [when, label] of [[posted, 'current'], [priorDue, 'prior']]) {
    // A competing pending debit can be a candidate, but is not a posted
    // unmatched debit that would trip a different guard and mask this test.
    const debit = ['bills', 10, when, 'cash', { is_pending: true }];
    const receipt = ['card', -10, when, 'credit'];
    const twoCards = await read(world, [purchase, ...pair(), debit, receipt, ['card2', ...receipt.slice(1)]],
      { twoCards: true });
    assert.equal(twoCards.coverage.issues.some(i => i.code === 'coverage-payment-pair-ambiguous'), true);
    assert.equal(twoCards.coverage.payments.length, 1, 'only the valid late pair is accepted');
    unsettled(twoCards, label + ' period: one debit with two card candidates');
    const twoDebits = await read(world, [purchase, ...pair(), debit, [...debit], receipt]);
    assert.equal(twoDebits.coverage.issues.some(i => i.code === 'coverage-payment-pair-ambiguous'), true);
    assert.equal(twoDebits.coverage.payments.length, 1, 'only the valid late pair is accepted');
    unsettled(twoDebits, label + ' period: two debit candidates for one receipt');
  }

  const twoPrior = await read(world, [purchase, ...pair()], { twoPrior: true });
  assert.equal(twoPrior.coverage.minimumCoverage.filter(row => !row.carriedFrom && row.date < payday).length, 2);
  unsettled(twoPrior, 'one late receipt cannot settle either of two prior statements');
  const twoPairs = await read(world, [purchase, ...pair(), ...pair(10)]);
  assert.equal(twoPairs.coverage.payments.length, 2, 'both pairs are accepted');
  assert.equal(twoPairs.rows[0].remaining, 0, 'a second proved payment does not revoke the first');
  assert.equal(twoPairs.coverage.payments.reduce((sum, p) => sum + p.minimumPayment, 0), minimum);
  const split = await read(world, [...pair(10), ...pair(15)]);
  assert.equal(split.rows[0].remaining, 0, 'two qualifying payments satisfy the same late minimum');
  assert.equal(split.credit.minimumPaid.amount, 25);
  assert.equal(split.view.plannedPeriodClose, 1325);
  const manual = await read(world, [pair()[0]], { manual: true });
  assert.equal(manual.rows[0].remaining, 0, 'a qualified named manual card payment needs no synthetic mirror');
  assert.equal(manual.view.plannedPeriodClose, 1325);
  const late = await read(world, pair(30), { newer: true, newerAmount: 30, asOf: '2026-10-21' });
  assert.equal(late.rows.length, 0, 'do not book uncertain arrears as another invoice');
  assert.equal(late.coverage.unresolvedArrears[0].maximumAdditional, 25,
    'settling the later total alone does not prove that it included the earlier debt');
  assert.equal(late.view.fromTodayFunding.availableNow, null);
  const proved = await read(world, pair(30), { newer: true, newerAmount: 30,
    asOf: '2026-10-21', represented: payday });
  assert.equal(proved.coverage.unresolvedArrears, undefined, 'independent original confirmation removes the bound');
  const newer = await read(world, pair(), { newer: true });
  // Distinguish posted payer proof from the purchase ledger. A zero in
  // the latter does not prove an absence of payment.
  const debit = pair(minimum, null)[0];
  debit[2] = '2026-09-26';
  const noDestination = await read(world, [debit]);
  assert.equal(noDestination.coverage.minimumCoverage.find(m => m.date === priorDue).covered, 0);
  assert.equal(noDestination.rows[0].remaining, minimum, 'the prior debit amount alone cannot settle the minimum');
  assert.equal(noDestination.view.plannedPeriodClose, 1300, 'cash left once and the obligation stays open');
  const receipt = pair()[1];
  receipt[2] = debit[2];
  const previouslyPaid = await read(world, [debit, receipt]);
  assert.equal(previouslyPaid.rows.length, 0, 'a qualified receipt prevents a second reserve');
  assert.equal(previouslyPaid.view.plannedPeriodClose, 1325);
  const suggested = await read(world, [[...debit.slice(0, 4),
    { ...debit[4], notes: 'card payment: Travel Visa (by amount)' }]]);
  assert.equal(suggested.rows[0].remaining, minimum, 'an amount-derived note is not a confirmed assignment');
  assert.equal(suggested.view.plannedPeriodClose, noDestination.view.plannedPeriodClose);

  const before = [...debit]; before[2] = '2026-09-30';
  const after = [...debit]; after[2] = posted;
  const landing = [...receipt]; landing[2] = payday;
  for (const [debits, expected] of [
    [[before, after], [false, false]], [[before], [true, false]], [[after], [false, true]],
  ]) {
    for (const order of [[...debits, landing], [landing, ...debits.slice().reverse()]]) {
      const result = await read(world, order, { newer: true });
      const periods = ['2026-09-18', payday].map(start => result.views.find(v => v.start === start));
      for (const [i, v] of periods.entries()) {
        const line = v.stackSummary.credit.lines.find(l => l.id === 'travelvisa');
        const invoice = v.bills.find(b => b.date === (i ? '2026-10-06' : priorDue));
        assert.equal(line.minimumCovered.value === true, expected[i]);
        assert.equal(invoice.status === 'PAID', expected[i]);
        assert.equal(line.minimumPaid.amount, expected[i] ? 25 : 0);
      }
      assert.equal(result.coverage.payments.length, debits.length === 1 ? 1 : 0,
        'a receipt spanning payday is eligible for at most one household payment');
    }
  }
  const pending = await read(world, [[...debit.slice(0, 4), { ...debit[4], is_pending: true, status: 'pending' }]]);
  assert.equal(pending.rows[0].remaining, 25, 'pending never settles a prior minimum');
  const unclear = await read(world, [debit], { twoCards: true, competing: true });
  assert.equal(unclear.rows.length, 2, 'a shared undirected debit cannot clear either statement');
  assert.ok(unclear.rows.every(row => row.remaining === 25));
  // A current grocery purchase offsets only the current minimum. The
  // older 25 stays protected with or without a combined issuer amount.
  for (const plannedOnly of [true, false]) {
    const result = await read(world, [['card', 80, '2026-10-03', 'purchase']], { newer: true, plannedOnly });
    assert.equal(result.credit.minimum.amount, plannedOnly ? 50 : 25);
    assert.equal(result.view.stackSummary.surplus.terms.credit, 25);
    assert.equal(result.view.stackSummary.surplus.amount, 825, '1000 less 150 Budget and 25 earlier minimum');
    assert.notEqual(result.credit.minimumCovered.value, true);
    if (!plannedOnly) {
      assert.equal(result.coverage.unresolvedArrears[0].maximumAdditional, 25);
      assert.equal(result.view.fromTodayFunding.availableNow, null);
      assert.equal(result.view.paydaySweep, null);
    }
  }
  const lower = await read(world, [], { newer: true, newerAmount: 10 });
  assert.equal(lower.rows[0].remaining, 15, 'only the excess over a newer issuer total needs a separate hold');
  assert.equal(lower.view.plannedPeriodClose, 1325, 'the earlier 25 is protected once, not 25 plus 10');
  const recorded = lower.coverage.minimumCoverage.find(m => m.obligationId === 'new-invented-statement');
  assert.equal(recorded.priorMinimums[0].from, priorDue);
  assert.equal(recorded.priorMinimums[0].remaining, minimum, 'a newer date cannot itself prove the old amount paid');
  assert.equal(lower.view.fromTodayFunding.availableNow, null, 'unknown overlap is not spending permission');
  assert.equal(lower.schedule.status, 'unavailable', 'uncertain arrears cannot publish a calculated funding capacity');
  assert.equal(lower.schedule.paydays.length, 0, 'no speculative contributions');
  assert.equal(lower.schedule.gap, null);
  const roster = require('../../public/forecast').planSpendPaydayFunding(lower.plan, posted, lower.sim, [
    { id: 'invented-goal', date: '2026-10-30', label: 'Invented goal', bounds: { floor: 70 }, confidence: 'confirmed' },
  ]);
  assert.equal(roster.status, 'unavailable');
  assert.deepEqual(roster.costs.map(c => [c.id, c.date, c.baseRequirement, c.nextContribution]),
    [['invented-goal', '2026-10-30', 70, null]], 'uncertainty about cash preserves the independent requirement');
  assert.equal(lower.coverage.unresolvedArrears[0].maximumAdditional, 10, 'only the overlapping 10 is uncertain');
  // Savings and the payday schedule share the same unresolved expense.
  // The 50 already saved and 570 of goals are independent of that gap.
  const savingsCases = [
    [{}, 325], [{ newer: true, newerAmount: 10 }, null],
    [{ newer: true, newerAmount: 10, represented: payday }, 340],
  ];
  for (const [input, expected] of savingsCases) {
    const { schedule, savings } = await read(world, [], { withSavings: true, ...input });
    assert.equal(savings.rows[0].saved, 50);
    assert.equal(savings.rows[0].needed, 570);
    assert.equal(schedule.status, expected === null ? 'unavailable' : 'ready');
    assert.equal(savings.period.availableNow, expected);
    assert.equal(savings.period.proposal, expected);
    if (expected === null) {
      assert.equal(savings.period.status, 'unavailable');
      assert.equal(savings.period.reason, schedule.reason);
    }
  }
  const confirmed = await read(world, [], { newer: true, newerAmount: 10, represented: payday });
  assert.equal(confirmed.rows.length, 0, 'a represented old minimum is no longer outstanding');
  assert.equal(confirmed.coverage.unresolvedArrears, undefined);
  assert.equal(confirmed.schedule.status, 'ready', 'settling the earlier obligation restores the funding calculation');
  assert.ok(confirmed.schedule.paydays.length > 0);
  assert.equal(confirmed.view.plannedPeriodClose, 1340, 'only the confirmed new 10 is due');
  const future = await read(world, [], { represented: '2026-10-04' });
  assert.equal(future.rows[0].remaining, 25, 'future confirmation cannot release today');
  assert.equal(newer.view.bills.find(b => b.id === 'new-invented-statement')?.status, 'PAID');
  assert.deepEqual(Array.from(newer.coverage.payments[0].minimumOccurrences, row => [row.scheduledDate, row.amount]),
    [['2026-10-06', minimum]], 'a newer issuer case never gets a second allocation');
}
module.exports = { proveLateStatementMinimum };
if (require.main === module) proveLateStatementMinimum().then(() => console.log('PASS late statement minimum'))
  .catch(error => { console.error(error); process.exitCode = 1; });
