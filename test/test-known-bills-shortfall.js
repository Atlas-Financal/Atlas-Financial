'use strict';

// Invented receipts through the normal observer and Budget recommendation.
// The card reserve and the Bills ledger balance are reconciled independently.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const periodsPath = path.resolve(__dirname, '../public/periods.json');
const dataPath = path.resolve(__dirname, '../data.json');
const read = fs.readFileSync;
fs.readFileSync = function (file, ...opts) {
  const absolute = typeof file === 'string' ? path.resolve(file) : file;
  if (absolute === periodsPath) return '{"monthly":[]}';
  if (absolute === dataPath) throw new Error('This test uses invented observations');
  return read.call(this, file, ...opts);
};

try {
  const Forecast = require('../public/forecast');
  const Live = require('../scripts/live-plan');
  const Refresh = require('../scripts/refresh-trust');
  const History = require('../scripts/private-period-history');
  const Assistant = require('../scripts/assistant-packet');
  const Operating = require('../scripts/operating-answer');
  const { capturePages } = require('../scripts/figures-page-capture');
  const { world } = require('./fixtures/card-coverage-aggregate-world');
  const periods = { asOf: '2026-09-20', periods: {
    ytd: { label: 'Invented', months: 6, spending: [{ label: 'Groceries', total: 1800 }] },
  } };

  function scenario(balance, charges, {
    editBills = rows => rows, editObservation = observation => observation, editInput = () => {}, extraRows = [], reserveSavings = false,
  } = {}) {
    const rows = charges ? [['card', charges, null, 'purchase']] : [];
    const input = world([...rows, ...extraRows], { reserveSavings, edit(candidate) {
      candidate.identity = { rules: [], billPaymentPayees: [] };
      candidate.payload.accounts[0].balance = balance;
      for (const account of candidate.payload.accounts) {
        account.last_fetch = candidate.asOf + 'T17:00:00Z';
      }
      editInput(candidate);
    } });
    const { data, report } = Live.fromObservation(input);
    const cash = data.plan.startingCash;
    cash.breakdown = editBills(cash.breakdown);
    data.liveOverlay.observedCash = editObservation(data.liveOverlay.observedCash);
    const advice = Forecast.recommend(data.plan, input.asOf, Forecast.budgetRecommendInputs(data, { periods }));
    const active = advice.payPeriodViews.find(view => view.role === 'active');
    return { coverage: advice.cardPurchaseCoverage, active, advice, data, report, input };
  }

  const controls = [
    ['missing', rows => rows.filter(row => row.id !== 'chequing-a')],
    ['duplicated', rows => rows.concat(rows.find(row => row.id === 'chequing-a'))],
    ['unknown', rows => rows.map(row => row.id === 'chequing-a' ? { ...row, unknown: true } : row)],
    ['nonfinite', rows => rows.map(row => row.id === 'chequing-a' ? { ...row, value: Infinity } : row)],
  ];
  for (const [name, edit] of controls) {
    const refused = scenario(5, 10, { editBills: edit });
    assert.equal(refused.coverage.status, 'unavailable', name + ' backing fails closed');
    assert.equal(refused.coverage.reservedCash, null);
    assert.equal(refused.active.fromTodayFunding.availableNow, null);
    assert(refused.coverage.issues.some(row => row.code === 'coverage-bills-backing-unconfirmed'));
  }
  // A finite figure in the plan does not make a stale, missing or conflicting
  // bank observation safe to use as the basis of a current funding result.
  const evidenceControls = [
    ['missing', () => null],
    ['incomplete', observation => ({ ...observation, complete: false })],
    ['stale', observation => ({
      ...observation,
      accounts: observation.accounts.map(row => row.id === 'chequing-a' ? { ...row, evidenceDate: '2026-09-19' } : row),
    })],
    ['duplicate Bills', observation => ({
      ...observation, accounts: [...observation.accounts, observation.accounts.find(row => row.id === 'chequing-a')],
    })],
    ['estimated Bills', observation => ({
      ...observation,
      accounts: observation.accounts.map(row => row.id === 'chequing-a' ? { ...row, confidence: 'estimated' } : row),
    })],
    ['conflicting', observation => ({
      ...observation,
      accounts: observation.accounts.map(row => row.id === 'chequing-a' ? { ...row, value: 4 } : row),
    })],
  ];
  for (const [name, edit] of evidenceControls) {
    const refused = scenario(5, 10, { editObservation: edit });
    assert.equal(refused.coverage.status, 'unavailable', name + ' bank evidence cannot qualify the shortfall');
    assert.equal(refused.active.fromTodayFunding.availableNow, null, name + ' evidence creates no available cash');
  }
  const ambiguous = scenario(5, 10, { extraRows: [['bills', 20, null, 'cash']] });
  assert.equal(ambiguous.coverage.status, 'unavailable', 'an unrelated unconfirmed payment still holds coverage');
  assert(ambiguous.coverage.issues.some(row => row.code === 'coverage-payment-destination-unconfirmed'));
  assert.equal(ambiguous.active.fromTodayFunding.availableNow, null);

  const legacy = scenario(5, 10, { editInput(input) { delete input.data.plan.cardPurchaseCoverage.rule; } });
  assert.equal(legacy.coverage.status, 'unavailable', 'explicit-record coverage keeps its gate');
  assert(legacy.coverage.issues.some(row => row.code === 'coverage-bills-backing-unconfirmed'));

  const noCharges = scenario(12, 0);
  const enough = scenario(12, 10);
  assert.equal(enough.coverage.status, 'ready');
  assert.equal(enough.coverage.reservedCash, 10);
  assert.equal(enough.coverage.estimateBasis, undefined, 'a sufficient balance clears the shortfall');
  assert.equal(Refresh.fromIncumbent(enough).exactFiguresAvailable, true);
  for (const [balance, reserve] of [[-4, 0], [5, 10]]) {
    const observed = scenario(balance, reserve);
    assert.equal(observed.active.liveCurrentBalance, balance, 'posted Bills cash remains independently visible');
    assert.equal(observed.coverage.status, 'ready', 'known Bills shortfall keeps qualified card coverage visible');
    assert.equal(observed.coverage.reservedCash, reserve, 'full uncovered reserve remains set aside');
    assert.equal(observed.coverage.trust, 'estimated', 'amounts derived from the shortfall stay conservative');
    assert.equal(observed.coverage.estimateBasis, 'card-bills-backing-shortfall');
    assert.deepEqual(observed.coverage.issues, []);
    assert.equal(observed.coverage.toConfirm, undefined, 'a known stock gap is not a transaction to confirm');

    const { advice, active, input, report } = observed;
    const funding = active.fromTodayFunding;
    assert.equal(funding.availableNow, 0, 'no available cash is invented');
    // The purchase is already inside the groceries reserve. It enters the Bills floor once.
    assert.equal(active.billsAccountPeriodBalance.amount, balance - 25 - 150);
    assert.equal(active.billsAccountPeriodBalance.household.requiredCashFloor, reserve);
    assert.equal(active.billsAccountPeriodBalance.additionalCardCash, 0);
    assert.equal(active.billsAccountPeriodBalance.trust, 'estimated');
    assert.equal(active.billsAccountPeriodBalance.grantsSpendPermission, false);
    assert.equal(active.plannedPeriodCloseTrust, 'estimated');
    assert(active.plannedPeriodCloseReason.includes(observed.coverage.estimateReason));
    assert.equal(funding.contribution, null);
    assert.equal(funding.estimateCause, undefined);
    assert.equal(advice.paydayShellEstimateCause?.available, undefined);
    assert.equal(advice.paydayShellEstimateCause?.household, undefined);
    assert.equal(funding.cashAfterProposal, null);
    assert(funding.periods.every(period => period.status === 'unavailable' && period.contribution === null));
    assert.equal(advice.planSpendPaydayFunding.status, 'unavailable');
    assert.equal(advice.paydayAllocation.extraDebt.allocated, null);
    assert.equal(advice.paydayAllocation.extraDebt.absorbable, null);
    assert.equal(advice.weekly, 0);
    assert.equal(advice.infeasible.shortfall, reserve - (balance - 25));
    assert.equal(advice.sim.endingSurplus, null);
    assert.equal(advice.sim.extraDebtCapacity, null);
    assert.equal(advice.currentPeriodAction.spendPermission, null);
    assert.equal(advice.currentPeriodAction.moneyMovementRequired, null);
    assert.equal(advice.currentPeriodAction.noMovementToday, null);
    assert.deepEqual(advice.currentPeriodAction.todayActions, []);
    assert(advice.currentPeriodAction.bills.some(bill => bill.id === 'travel' && bill.remaining === 25),
      'the scheduled minimum is still an independent fact');

    // The card purchase, Budget and Credit offset reconcile without using the
    // Bills shortfall or available cash. The waterfall keeps the same terms.
    const stack = active.stackSummary;
    const cardSpent = view => view.stackSummary.credit.lines.find(row => row.id === 'travelvisa').spent.amount;
    assert.equal(cardSpent(active), reserve > 0 ? reserve : cardSpent(noCharges.active));
    assert.equal(active.householdBudget.find(row => row.id === 'groceries').spent, reserve);
    assert.equal(stack.surplus.amount, 1000 - 150 - (25 - reserve));
    const page = { URLSearchParams, location: { search: '?view=classic' },
      document: { addEventListener() {}, getElementById() { return null; } } };
    page.window = page;
    vm.createContext(page);
    for (const asset of ['stack-shell.js', 'stack-waterfall.js']) {
      vm.runInContext(read(path.join(__dirname, '../public', asset), 'utf8'), page);
    }
    const html = page.StackWaterfall.html({
      data: observed.data, plan: observed.data.plan, recommendation: advice, selectedPeriodKey: active.start,
    }, { creditOpen: true });
    assert(html.includes('$' + stack.surplus.amount), 'the real Stack renders the independent surplus');
    assert(!html.includes('card-bills-backing-shortfall'), 'the internal reason is not a page label');

    assert.equal(Refresh.fromIncumbent(observed).exactFiguresAvailable, false);
    const history = History.sourceCompletenessFor({
      period: active, fetchedAt: input.payload.fetchedAt, transactionWindow: input.payload.transactionWindow,
      pendingCoverage: input.payload.pendingCoverage, report, publication: active,
    });
    assert.equal(history.status, 'incomplete');
    assert(history.reasons.includes('publication:card-bills-backing-shortfall'));
  }
  const outsideBills = scenario(5, 10, {
    reserveSavings: true,
    editInput(input) {
      input.payload.accounts[1].balance = 3000;
      input.data.plan.startingCash.breakdown[0].value = 5;
      input.data.plan.startingCash.breakdown[1].value = 3000;
    },
  });
  assert.equal(outsideBills.coverage.reservedCash, 10);
  assert.equal(outsideBills.coverage.estimateBasis, 'card-bills-backing-shortfall');
  assert.equal(outsideBills.advice.savingsFunding.backing.status, 'ready');
  assert.equal(outsideBills.advice.savingsFunding.period.reason, outsideBills.coverage.estimateReason);
  assert.equal(outsideBills.advice.savingsFunding.period.proposal, null, 'other cash cannot release a Savings proposal');
  assert.equal(outsideBills.advice.currentPeriodAction.spendPermission, null);
  assert.deepEqual(outsideBills.advice.currentPeriodAction.todayActions, []);
  const allocation = outsideBills.advice.paydayAllocation;
  const essentialsLine = allocation.lines.find(row => row.kind === 'essentials');
  assert(essentialsLine.amount > 0, 'fixture funds an essentials reserve from other cash');
  for (const candidate of [allocation, allocation.essentials, essentialsLine]) {
    assert.equal(candidate.weeklyCap, null);
    assert.equal(candidate.spendPermission, null);
  }

  const planCase = (bills, weekly, edit = () => {}) => scenario(bills, 300, {
    editInput(input) {
      input.payload.accounts[1].balance = weekly;
      input.payload.accounts[3].credit_limit = input.data.debts[0].limit = 750;
      input.data.plan.obligations.push({ id: 'invented-interest', label: 'Invented interest',
        frequency: 'once', date: '2026-09-24', amount: 100, confidence: 'confirmed',
        nonCash: true, effect: 'capitalise', debtId: 'travelvisa' });
      input.data.plan.commitments = [{ id: 'invented-trip', label: 'Invented trip',
        amount: 300, date: '2026-11-15', confidence: 'confirmed', flexibility: 'protected' }];
      edit(input);
    },
  });
  const packetFor = observed => Assistant.buildPacket({ data: observed.data, periods,
    questionsMarkdown: '', env: {}, now: observed.input.payload.fetchedAt });

  // Independent 365-day ledger in sevenths of a cent, keeping the weekly
  // amount exact through daily spending. Day 0 pays the minimum, day 12 is
  // the first $1,000 payday, and the trip is 56 days from the opening.
  function ledger(openingCents, weeklyCents, tripCents = 30000) {
    let balance = (openingCents - 2500) * 7;
    return Array.from({ length: 365 }, (_, day) => {
      if (day % 14 === 12) balance += 100000 * 7;
      if (day === 56) balance -= tripCents * 7;
      balance -= weeklyCents;
      return balance;
    });
  }
  const low = walk => Math.min(...walk);
  const dollars = units => Math.round(units / 7) / 100;
  const fullReserve = 30000 * 7;
  const plannedWalk = ledger(230000, 51500);
  assert(low(plannedWalk) >= fullReserve, 'the $515 step covers the full reserve');
  assert(low(ledger(230000, 52000)) < fullReserve, 'the next $5 step fails the full reserve');

  const normal = planCase(2000, 300);
  const shortfall = planCase(200, 2100);
  const normalPacket = packetFor(normal);
  const packet = packetFor(shortfall);
  const headline = packet.forecast;
  assert.equal(shortfall.advice.weekly, 515);
  assert.equal(shortfall.advice.weeklyTrust, 'estimated');
  assert.equal(shortfall.advice.mode, 'normal');
  assert.equal(shortfall.advice.holds, true);
  assert.equal(shortfall.advice.infeasible, null);
  assert.equal(shortfall.coverage.reservedCash, 300);
  assert.equal(Forecast.planStatus(shortfall.advice).id, 'onPlan');
  assert.equal(headline.recommendation.trust, 'estimated');
  assert.equal(headline.recommendation.weekly, normalPacket.forecast.recommendation.weekly);
  assert.equal(headline.recommendation.holds, true);
  assert.deepEqual(headline.cardCoverageEstimate, { basis: shortfall.coverage.estimateBasis,
    reason: shortfall.coverage.estimateReason, toConfirmCount: 0 });
  assert.equal(headline.horizon.trust, 'estimated');
  assert.equal(headline.horizon.minBalance, dollars(low(plannedWalk)));
  assert.equal(headline.horizon.minBalance, normalPacket.forecast.horizon.minBalance);
  assert.notEqual(headline.horizon.minBalance, dollars(low(ledger(230000, 0))));
  assert.equal(headline.horizon.minDate, '2027-09-16');
  const [trip] = headline.majorPlanFunding.items;
  assert.equal(trip.verdict, 'ON TRACK');
  assert.equal(trip.verdict, normalPacket.forecast.majorPlanFunding.items[0].verdict);
  assert.equal(trip.verdictTrust, 'estimated');
  assert.equal(trip.margin, dollars(plannedWalk[56] - fullReserve));
  assert.equal(trip.remaining, 0);
  // The card opens at 400 + 300, pays 25, then capitalises 100.
  assert(400 + 300 < 750 && 400 + 300 - 25 + 100 > 750);
  assert.deepEqual(headline.facilityCrossings.items, [{
    id: 'travelvisa', label: 'Invented card', date: '2026-09-24', day: 4, limit: 750, alreadyOver: false,
  }]);
  assert.deepEqual(headline.facilityCrossings.items, normalPacket.forecast.facilityCrossings.items);
  assert.equal(headline.facilityCrossings.trust, 'estimated');
  assert.equal(packet.planning.trajectory.status, 'ready');
  assert.equal(packet.planning.trajectory.trust, 'estimated');
  assert.equal(packet.planning.trajectory.months[0].cash.amount, dollars(plannedWalk[10]));
  assert.equal(packet.planning.trajectory.months[0].debt.consumer, 400 + 300 - 25 + 100);
  assert.deepEqual(packet.planning.trajectory.months, normalPacket.planning.trajectory.months);
  assert.equal(headline.budgetCap.weekly, 515);
  assert.equal(headline.budgetCap.trust, 'estimated');
  const close = headline.payPeriodTotals.periods[0].billsEndingBalance;
  assert.equal(close.amount, 200 - 25 - 300);
  assert.equal(close.trust, 'estimated');
  assert.equal(normalPacket.forecast.payPeriodTotals.periods[0].billsEndingBalance.amount, 2000 - 25 - 300);
  assert.deepEqual(headline.paydayAllocation.runningLeftover, {
    currentBalance: 2300, afterBills: 2300 - 25, afterHouseholdBudget: 2300 - 25,
    afterDebtRepayment: null, afterBigPurchases: null,
  });
  for (const field of ['currentBalance', 'afterBills', 'afterHouseholdBudget']) {
    assert.equal(headline.paydayAllocation.runningLeftover[field], normalPacket.forecast.paydayAllocation.runningLeftover[field]);
  }
  assert.equal(headline.paydayAllocation.trust, 'estimated');
  assert.equal(headline.paydayAllocation.extraDebt.allocated, null);
  assert.equal(headline.currentPeriodAction.weeklyCap, null);
  assert.equal(headline.currentPeriodAction.noMovementToday, null);
  assert.deepEqual(shortfall.advice.currentPeriodAction.todayActions, []);
  assert.equal(shortfall.advice.currentPeriodAction.spendPermission, null);
  assert.equal(shortfall.advice.knowledge.freeCash, null);
  assert.equal(Forecast.unallocatedCash(shortfall.advice.sim, null, shortfall.data.plan).amount, null);
  assert.equal(packet.current.spendableHouseholdCash.value, null);
  assert.equal(packet.current.spendableHouseholdCash.observedCash, 2300);
  assert.equal(Forecast.mission(shortfall.advice).status, 'unavailable');
  assert.equal(Forecast.nextMove(shortfall.data.plan, shortfall.advice).status, 'unavailable');
  const debt = Forecast.plannedDebt(shortfall.data.plan, shortfall.input.asOf, {
    ...Forecast.budgetRecommendInputs(shortfall.data, { periods }), allowPlannedDebt: true,
  });
  assert.equal(debt.status, 'unavailable');
  assert.equal(debt.borrowed, null);
  assert.equal(shortfall.advice.planSpendPaydayFunding.status, 'unavailable');
  const operating = Operating.fromRefreshedState(shortfall.data, { mode: 'live-overlay' });
  assert.equal(operating.moneyAvailable.value, null);
  assert.equal(operating.currentSpendingPermission.weekly, null);
  assert.equal(operating.currentSpendingPermission.weeklyCap, null);
  assert.equal(operating.currentSpendingPermission.spendPermission, null);

  function render(observed, weeklyOverride) {
    const states = weeklyOverride == null ? undefined : [
      { id: 'default', set: {} },
      { id: 'override', set: { 'state.weeklyVariable': weeklyOverride } },
    ];
    const { runs: [page] } = capturePages(observed.data, periods, path.join(__dirname, '..'), {
      instrument: false, recordHtml: true, states,
    });
    assert.deepEqual(page.loadErrors, []);
    const shown = page.states.at(-1);
    assert.equal(shown.error, null);
    return shown.html;
  }
  const html = render(shortfall);
  assert.match(html['status-band'], /On plan/);
  assert.match(html['cap-headline'], /≈ \$515/);
  assert.match(html['budget-out'], /≈ \$515/);
  assert.match(html['hero-ledger'], /Lowest projected balance<\/span><span><span class="est">≈ \$1,362\.14/);
  assert.match(html['hero-ledger'], /Projected ending cash<\/b><\/span><span><b><span class="est">≈ \$2,215\.00/);
  assert.match(html['major-plans-list'], /Invented trip[\s\S]+≈ ON TRACK/);
  assert.match(html['risk-list'], /Invented card goes over its limit on September 24/);
  assert.match(html['operating-surface-body'], /data-bills-closing-state="estimated"/);
  assert.match(html['operating-surface-body'], /data-bills-closing-amount data-sign="negative">−\$125\.00/);
  assert.match(html['payday-answer-body'], /data-spend-decision="unavailable"/);
  assert.doesNotMatch(html['payday-answer-body'], /Stay under this|This is the spending permission/);
  assert.equal(html['plan-mission'], shortfall.coverage.estimateReason);
  assert.match(html['nextmove-card'], /Budget funding schedule unavailable/);
  assert.doesNotMatch(html['score-note'], /the cap is a cash instruction/);
  assert.match(html['priorities-ledger'], /Unallocated[\s\S]+Not established/);

  // The shown four-week window bottoms out after 26 daily spends, one 1,000
  // payday and the opening 25 minimum. Solve that cash identity at the 300
  // floor, and cross it on both sides without changing the account evidence.
  const overrideAtFloor = (2300 - 25 + 1000 - 300) * 7 / 26;
  for (const [weekly, expected] of [
    [overrideAtFloor - 0.01, 'onPlan'],
    [overrideAtFloor, 'onPlan'],
    [overrideAtFloor + 0.01, 'overrideBreach'],
    [850, 'overrideBreach'],
  ]) {
    const windowLow = low(ledger(230000, weekly * 100).slice(0, 28));
    const sim = Forecast.simulate(shortfall.data.plan, shortfall.input.asOf, {
      ...shortfall.advice.simOptions, weeklyVariable: weekly,
    });
    assert(Math.abs(sim.min.balance - windowLow / 700) < 1e-8, 'the shown low agrees with the independent ledger');
    assert.equal(sim.requiredCashFloor, 300);
    assert.equal(sim.buffer, 0, 'the configured buffer is unchanged');
    const status = Forecast.planStatus(shortfall.advice, { weeklyOverride: weekly, sim });
    assert.equal(status.id, expected);
    const overrideHtml = render(shortfall, weekly);
    assert.match(overrideHtml['hero-tiles'], /the forecast supports ≈ \$515\/wk/);
    if (expected === 'onPlan') {
      assert.match(overrideHtml['status-band'], /On plan/);
    } else {
      assert.equal(status.gapAmount, null);
      assert.equal(status.recommended, 515);
      assert.match(overrideHtml['status-band'], /\/week does not work/);
      assert.doesNotMatch(overrideHtml['status-band'], /On plan|gap covered|INFEASIBLE/);
      assert.match(overrideHtml['status-band'], /≈ \$515/);
    }
    assert.match(overrideHtml['payday-answer-body'], /data-spend-decision="unavailable"/);
    if (weekly === 850) {
      assert.equal(dollars(windowLow), 117.86);
      assert.match(overrideHtml['hero-ledger'], /Lowest projected balance<\/span><span><span class="est">≈ \$117\.86/);
    }
  }
  assert.deepEqual(packetFor(shortfall).forecast.recommendation, headline.recommendation,
    'the packet still publishes the evaluated recommendation');

  // A supported $0 cap remains the plan's spending assumption.
  const atReserve = packetFor(planCase(200, 125));
  assert.equal(atReserve.forecast.recommendation.holds, true);
  assert.equal(atReserve.forecast.recommendation.weekly, 0);
  assert.equal(atReserve.forecast.horizon.minBalance, 300);
  assert.equal(atReserve.planning.trajectory.weeklyVariable, 0);
  assert.equal(atReserve.planning.trajectory.months[0].cash.amount, 300);

  const plannedWeeklyCents = 7500;
  const largerTripCents = 340000;
  const plannedDeficit = ledger(20000, plannedWeeklyCents, largerTripCents);
  const partial = planCase(200, 0, input => {
    input.data.plan.commitments[0].amount = largerTripCents / 100;
    input.data.plan.commitments.push({ id: 'later-trip', label: 'Later invented trip',
      amount: 80, date: '2027-01-17', confidence: 'confirmed', flexibility: 'protected' });
  });
  const complete = planCase(200, 0, input => {
    input.data.plan.commitments[0].amount = largerTripCents / 100;
    input.data.plan.payrollPlanningAssumptions = { salaryRaiseFactor: 1, bonusRate: 0, authorizedThroughYear: 2027 };
    input.data.plan.income.push({ id: 'invented-january-credit', label: 'Invented January credit',
      amount: 500, date: '2027-01-01', frequency: 'once', confidence: 'confirmed' });
  });
  // The first 103 days end in December. Beyond that, the confirmed extra
  // credit covers the remaining 262 days of budget even before any payroll,
  // so a later day cannot displace the independently measured low.
  const throughDecember = plannedDeficit.slice(0, 103);
  const lowBeforeJanuary = low(throughDecember);
  assert(throughDecember.at(-1) + 50000 * 7 - 262 * plannedWeeklyCents > lowBeforeJanuary);
  for (const observed of [partial, complete]) {
    const projected = packetFor(observed);
    const forecast = projected.forecast;
    assert.deepEqual(forecast.recommendation.infeasible, {
      date: '2026-09-20', label: 'Cash held for card purchases', shortfall: 125,
    });
    assert.equal(forecast.recommendation.weekly, 0);
    assert.equal(forecast.recommendation.mode, 'infeasible');
    assert.equal(forecast.recommendation.holds, false);
    assert.equal(projected.planning.trajectory.weeklyVariable, plannedWeeklyCents / 100);
    assert.equal(projected.planning.trajectory.months[0].cash.amount, dollars(plannedDeficit[10]));
    const projectedTrip = forecast.majorPlanFunding.items.find(row => row.id === 'invented-trip');
    assert.equal(forecast.majorPlanFunding.source, 'Forecast.baselineTrajectory');
    assert.deepEqual(forecast.upcomingModeledCommitments, forecast.majorPlanFunding);
    assert.equal(projectedTrip.verdict, 'FUNDING GAP');
    assert.equal(projectedTrip.verdictTrust, 'estimated');
    assert.equal(projectedTrip.margin, dollars(plannedDeficit[56] - fullReserve));
    assert.equal(projectedTrip.remaining, dollars(fullReserve - plannedDeficit[56]));
    assert.equal(forecast.payPeriodTotals.periods[0].billsEndingBalance.amount, 200 - 25 - 300);
    assert.equal(forecast.currentPeriodAction.weeklyCap, null);
    assert.equal(forecast.currentPeriodAction.noMovementToday, null);
    assert.equal(projected.current.spendableHouseholdCash.value, null);
    const answer = Operating.fromRefreshedState(observed.data, { mode: 'live-overlay' });
    assert.equal(answer.recommendMode, 'infeasible');
    assert.equal(answer.currentSpendingPermission.weekly, null);
    assert.equal(answer.currentSpendingPermission.weeklyCap, null);
    assert.equal(answer.currentSpendingPermission.spendPermission, null);
    assert.equal(answer.extraDebtAllocation.allocated, null);
    assert(answer.futureCostProtection.futureCosts.every(row => row.allocated == null && row.verdict == null));
    assert.equal(forecast.horizon.source, 'Forecast.baselineTrajectory');
    if (observed === partial) {
      const unknown = projected.planning.trajectory.months.find(row => row.cash.status === 'unavailable');
      assert.equal(unknown.month, '2027-01');
      assert.equal(forecast.horizon.minBalance, null);
      assert.equal(forecast.horizon.minDate, null);
      assert.equal(forecast.horizon.minReason, unknown.cash.reason);
      const later = forecast.majorPlanFunding.items.find(row => row.id === 'later-trip');
      assert.deepEqual([later.need, later.verdict, later.margin, later.remaining], [80, null, null, null]);
      assert.equal(later.fundingReason, unknown.cash.reason);
    } else {
      assert.equal(forecast.horizon.minBalance, dollars(lowBeforeJanuary));
      assert(['2026-10-01', '2026-11-26'].includes(forecast.horizon.minDate), 'both dates tie to the cent');
    }
  }

  for (const bills of [200, 10]) {
    const short = planCase(bills, 0, input => {
      input.data.plan.funding = { options: [{ id: 'invented-transfer', label: 'Invented transfer', available: 500 }] };
    });
    const failed = packetFor(short).forecast;
    const zeroLow = low(ledger(bills * 100, 0));
    assert.equal(short.advice.funding, undefined, 'the hold never inserts an opening transfer');
    assert.equal(failed.recommendation.weekly, 0);
    assert.equal(failed.recommendation.mode, 'infeasible');
    assert.equal(failed.recommendation.holds, false);
    assert.equal(failed.recommendation.infeasible.shortfall, dollars(fullReserve - zeroLow));
    assert.equal(failed.horizon.minBalance, null, 'the original fixture has no qualified 2027 payroll');
    assert.equal(Forecast.planStatus(short.advice).shortfall, dollars(fullReserve - zeroLow));
    const failedHtml = render(short);
    assert.match(failedHtml['status-band'], /INFEASIBLE — the protected plan cannot work/);
    assert(failedHtml['status-band'].includes('$' + dollars(fullReserve - zeroLow).toFixed(2)));
  }

  console.log('PASS known Bills shortfall is distinct from unreadable backing');
} finally {
  fs.readFileSync = read;
}
