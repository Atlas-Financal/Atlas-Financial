'use strict';

// #2484, #2485 and #2300: a period can end ahead and still go short.
// Only the invented amounts below are used to derive the expectations.
const assert = require('node:assert/strict');
const Live = require('../../scripts/live-plan');
const { loadStackPage } = require('../lib/budget-page-harness');

function inventedWorld() {
  const registry = require.resolve('../../docs/connectivity/transaction-identity.json');
  const fixture = require.resolve('../fixtures/card-coverage-aggregate-world');
  const source = require.resolve('../fixtures/card-backfill-data');
  const prior = [registry, fixture, source].map(id => [id, require.cache[id]]);
  require.cache[registry] = { id: registry, loaded: true, exports: { rules: [], billPaymentPayees: [] } };
  try {
    delete require.cache[fixture];
    delete require.cache[source];
    return require(fixture).world;
  } finally {
    for (const [id, entry] of prior) if (entry) require.cache[id] = entry; else delete require.cache[id];
  }
}

function cashFixture({ price = 500, date = '2026-09-22', income = 100, combined = false,
  second = 0, floor = 0, missing = false, postedPay = false, weeklyCash = 0, lag = null,
  openingWeekly = 0, debit = 0, peerDebit = false, futureBill = 0, benefit = false,
  transferred = 0, toWeekly = false } = {}) {
  const w = inventedWorld()([], { reserveSavings: combined, identity: { rules: [], billPaymentPayees: [] } });
  if (weeklyCash) w.payload.accounts[1].balance = weeklyCash;
  if (lag != null) {
    const cash = w.payload.accounts[lag];
    cash.updated_at = cash.balance_last_update = cash.last_fetch = '2026-09-19T17:00:00Z';
  }
  const plan = w.data.plan;
  if (openingWeekly) plan.startingCash.breakdown.find(row => row.id === 'chequing-b').value = openingWeekly;
  if (debit) {
    const account = w.payload.accounts[peerDebit ? 1 : 0];
    w.payload.transactions.push({ id: 9000124, account_id: account.id, date: '2026-09-19', amount: debit,
      payee: 'Invented household debit', category_name: 'Other', is_pending: false, status: 'reviewed', currency: 'cad' });
    account.balance -= debit;
  }
  plan.defaults.targetBuffer = floor;
  if (postedPay) {
    w.identity.rules.push({ eventId: 'payroll', atlasAccountId: 'chequing-a', direction: 'credit',
      requiredCurrency: 'cad', requiredPostingEvidence: 'posted', payeePatterns: ['INVENTED EMPLOYER'] });
    w.payload.transactions.push({ id: 9000123, account_id: 3001, date: '2026-09-18', amount: -1000,
      payee: 'INVENTED EMPLOYER', category_name: 'Income', is_income: true, is_pending: false,
      status: 'reviewed', currency: 'cad', notes: null });
    w.payload.accounts[0].balance += 1000;
  }
  if (transferred) {
    for (const [account, amount, direction] of [[0, transferred, 'TO'], [toWeekly ? 1 : 2, -transferred, 'FR']]) {
      const row = w.payload.accounts[account];
      w.payload.transactions.push({ id: 9000130 + account, account_id: row.id, date: '2026-09-18',
        amount, payee: 'BB201 TFR-' + direction + ' Invented peer', category_name: 'Transfer',
        is_pending: false, status: 'reviewed', currency: 'cad' });
      row.balance -= amount;
    }
  }
  plan.budget.categories = [];
  const invoice = (id, day, amount) => ({ id, label: 'Invented invoice', frequency: 'once',
    date: day, amount, payingAccount: 'chequing-a', confidence: 'confirmed' });
  plan.bills.push(invoice('fixture-invoice', date, price));
  if (futureBill) plan.bills.push(invoice('future-bill', '2026-10-04', futureBill));
  if (benefit) plan.income.push({ id: 'childBenefit', label: 'Invented benefit', frequency: 'once',
    date: '2026-10-04', amount: 30, depositAccount: 'chequing-b', confidence: 'confirmed' });
  if (second) plan.bills.push(invoice('fixture-next', '2026-09-24', second));
  if (income) plan.income.push({ id: 'fixture-later', label: 'Invented receipt', frequency: 'once',
    date: '2026-09-25', amount: income, depositAccount: 'chequing-a', confidence: 'confirmed' });
  if (missing) delete plan.bills.at(-1).amount;
  const observed = Live.fromObservation(w);
  assert.ifError(observed.error);
  return observed.data;
}

async function proveSelectedPeriodCash() {
  const read = async options => {
    const page = await loadStackPage({ data: cashFixture(options) });
    assert.equal(page.status(), 'rendered');
    const root = page.document.__root;
    const panel = root.querySelector('#stack-budget-today-evidence');
    assert.doesNotMatch(root.innerHTML, /data-stack-operating-cash/, 'no cash row in the Budget overview');
    assert.match(panel.innerHTML, /data-stack-operating-cash/);
    const get = () => panel.querySelector('[data-stack-operating-cash]').innerHTML;
    const views = page.context().recommendation.payPeriodViews;
    const view = views.find(v => v.role === 'active');
    return { get, view, assessment: view.stackSummary.cashAssessment, views, page };
  };
  // Pay 1,000 plus 100 coming, less two invoices and a 25 minimum.
  // Yesterday's smaller or larger bank stock never changes that identity.
  for (const lag of [0, 1]) {
    const { get, view, assessment, page } = await read({ second: 30, postedPay: true, lag });
    assert.equal(view.stackSummary.surplus.amount, 545);
    assert.equal(view.stackSummary.surplus.trust, 'estimated');
    assert.equal(view.balanceAfterDeductions, null, 'no cash authority from independent Surplus');
    assert.equal(view.fromTodayFunding.availableNow, null);
    assert.equal(page.context().recommendation.paydayAllocation.spendPermission, null);
    assert.equal(assessment.status, 'unknown');
    assert.match(get(), lag === 0 ? /Bills account is a day behind/ : /spending account is a day behind/);
    assert.doesNotMatch(get(), /card purchase is not yet matched/i);
    const missing = await read({ second: 30, postedPay: true, missing: true, lag });
    assert.equal(missing.view.stackSummary.surplus.amount, null, 'a genuinely unknown bill still holds the total');
  }
  const caughtUp = await read({ second: 30, postedPay: true });
  assert.equal(caughtUp.assessment.status, 'covered');
  assert.equal(caughtUp.view.fromTodayFunding.availableNow, 945);
  // 500 opening, 25 minimum, two bills of 500 + 30, then 100 in.
  // First dip -25; low -55; recovery +45. Surplus includes the period's
  // payroll of 1000, independent from currently spendable operating cash.
  for (const combined of [false, true]) {
    const { get, assessment: a, page, views, view } = await read({ second: 30, combined });
    assert.equal(view.stackSummary.surplus.amount, 545);
    assert.equal(a.status, 'temporary');
    assert.equal(a.firstShortDay, '2026-09-22');
    assert.equal(a.lowDay, '2026-09-24');
    assert.equal(a.low, -55);
    assert.equal(a.required, 55);
    assert.equal(a.recoveryDay, '2026-09-25');
    assert.equal(a.trust, 'estimated');
    assert.match(get(), /Temporary shortfall/);
    assert.doesNotMatch(get(), /<details|<summary/, 'the info button is the only tap the forecast needs');
    assert.match(get(), /From Sep 22 · up to \$55 short/);
    assert.match(get(), /Low · Sep 24.*\$55/);
    assert.match(get(), /Sep 22.*Bills.*Sep 25/);
    const next = views.find(v => v.role === 'future');
    assert.equal(a.closing, 45, 'unobserved prior pay does not arrive at close');
    assert.equal(next.stackSummary.cashAssessment.status, 'unknown',
      'a sweep based on an assumed receipt has no dated cash proof');
    page.selectPeriod(next.start);
    assert.match(get(), /Unknown/);
    assert.doesNotMatch(get(), /Temporary shortfall/);
    const prior = views.find(v => v.lookback);
    if (prior) {
      page.selectPeriod(prior.start);
      assert.equal(get(), '', 'a live projection cannot replace a saved close');
    }
  }
  const unpaid = await read({ income: 0 });
  assert.equal(unpaid.assessment.status, 'shortfall');
  assert.equal(unpaid.assessment.required, 25);
  assert.equal(unpaid.assessment.recoveryDay, null);
  const later = unpaid.views.filter(v => v.role === 'future');
  assert.equal(later[0].stackSummary.cashAssessment.status, 'unknown', 'no assumed zero transfer after missing pay');
  assert.equal(later[1].stackSummary.cashAssessment.status, 'unknown', 'different opening behind the sweep');
  const assumed = await read({ combined: true, price: 600, income: 0 });
  assert.equal(assumed.assessment.status, 'shortfall');
  assert.equal(assumed.assessment.recoveryDay, null, 'no invented recovery at period end');
  assert.equal(assumed.assessment.closing, -125);
  const posted = await read({ combined: true, postedPay: true });
  const next = posted.views.find(v => v.role === 'future');
  // Dale, Dec 12. Move the prior Bills remainder on the first payday,
  // too. The 1,000 new pay stays in Bills. Never transfer Weekly cash.
  assert.equal(posted.assessment.closing, 1075);
  assert.equal(posted.view.paydaySweep, 1075);
  assert.equal(next.stackSummary.cashAssessment.opening, 0);
  assert.equal(next.stackSummary.cashAssessment.closing, 1000);
  assert.equal(next.paydaySweep, 1000);
  const funded = { postedPay: true, weeklyCash: 700, openingWeekly: 700 };
  for (const combined of [false, true]) {
    const split = await read({ ...funded, combined });
    const [first, following] = split.views.filter(v => v.role === 'future');
    assert.equal(split.view.stackSummary.surplus.amount, 575, 'current period plan still excludes opening cash');
    assert.equal(split.assessment.closing, 1775);
    assert.equal(split.view.paydaySweep, 1075);
    for (const future of [first, following]) {
      assert.equal(future.opening, 0);
      assert.equal(future.stackSummary.cashAssessment.status, 'covered');
      assert.equal(future.stackSummary.cashAssessment.opening, 700);
      assert.equal(future.stackSummary.cashAssessment.closing, 1700);
      split.page.selectPeriod(future.start);
      assert.match(split.get(), /Covered/);
    }
    if (combined) {
      const { recommendation: advice, Forecast } = split.page.context();
      const closing = period => Forecast.savingsFundingPublication(advice.savingsFunding, {
        asOf: advice.savingsFunding.asOf, advice, periodId: period.id }).forecastClosing;
      assert.equal(closing(first).contribution, 1075);
      assert.equal(closing(following).stock, 2075);
    }
    const short = await read({ ...funded, combined, price: 2350 });
    assert.equal(short.view.paydaySweep, 0);
    assert.equal(short.views.find(v => v.role === 'future').opening, -775);
    const nextShort = await read({ postedPay: true, combined, futureBill: 1100 });
    const gap = nextShort.views.find(v => v.role === 'future').stackSummary.cashAssessment;
    assert.equal(gap.status, 'shortfall');
    assert.equal(gap.firstShortDay, '2026-10-04');
    assert.equal(gap.required, 100);
    const masked = await read({ ...funded, combined, futureBill: 1100 });
    const laterBills = masked.views.find(v => v.role === 'future');
    const uncovered = laterBills.stackSummary.cashAssessment;
    assert.equal(uncovered.status, 'shortfall');
    assert.equal(uncovered.scope, 'bills');
    assert.equal(uncovered.required, 100);
    assert.equal(uncovered.household.closing, 600);
    masked.page.selectPeriod(laterBills.start);
    assert.match(masked.get(), /Bills account.*Oct 4.*\$100/);
    const moved = await read({ postedPay: true, combined, transferred: 500, futureBill: 1100 });
    assert.equal(moved.assessment.closing, 575);
    assert.equal(moved.view.paydaySweep, 575, 'the earlier transfer is already out of Bills');
    assert.equal(moved.views.find(v => v.role === 'future').stackSummary.cashAssessment.required, 100);
    const shifted = await read({ ...funded, combined, transferred: 20, toWeekly: true });
    assert.equal(shifted.assessment.closing, 1775, 'moving money between chequing accounts changes no household cash');
    assert.equal(shifted.view.paydaySweep, 1055);
    assert.equal(shifted.views.find(v => v.role === 'future').stackSummary.cashAssessment.opening, 720);
    for (const variant of [{ openingWeekly: 0.01 },
      { weeklyCash: 20, openingWeekly: 20, debit: 20, peerDebit: true }]) {
      const noSplit = await read({ postedPay: true, combined, futureBill: 1100, ...variant });
      assert.equal(noSplit.view.fromTodayFunding.status, 'ready', 'the independent current funding read survives');
      assert.equal(noSplit.assessment.status, combined && variant.openingWeekly === 0.01 ? 'unknown' : 'covered');
      assert.equal(noSplit.view.paydaySweep, null);
      assert.equal(noSplit.views.find(v => v.role === 'future').stackSummary.cashAssessment.status, 'unknown');
    }
  }
  const spent = await read({ ...funded, debit: 20 });
  assert.equal(spent.view.paydaySweep, 1055);
  for (const variant of [{ weeklyCash: 700.01 }, { debit: 20, peerDebit: true }]) {
    const pending = await read({ ...funded, ...variant });
    assert.equal(pending.assessment.status, 'covered');
    assert.equal(pending.views.find(v => v.role === 'future').stackSummary.cashAssessment.status, 'unknown');
  }
  const separate = await read({ ...funded, benefit: true });
  const [routed, dependent] = separate.views.filter(v => v.role === 'future');
  assert.equal(routed.stackSummary.cashAssessment.closing, 1730);
  assert.equal(routed.paydaySweep, null, 'a benefit arriving in Weekly cannot enter the Bills transfer');
  assert.equal(dependent.stackSummary.cashAssessment.status, 'unknown');
  const sameDay = await read({ date: '2026-09-25' });
  assert.equal(sameDay.assessment.status, 'covered');
  assert.equal(sameDay.assessment.low, 75);
  const exact = await read({ price: 475, income: 0, floor: 10 });
  assert.equal(exact.assessment.status, 'covered', 'a floor breach is not an operating deficit');
  assert.equal(exact.assessment.low, 0);
  assert.equal(exact.assessment.floorBreachDay, '2026-09-22');
  // Money already in the other account cannot pay an invoice from Bills.
  // The transfer between the two is never itself household spending.
  for (const income of [0, 100]) {
    const split = await read({ second: 30, income, weeklyCash: 700 });
    assert.equal(split.view.billsAccountPeriodBalance.amount, income - 55);
    const risk = split.assessment;
    assert.equal(risk.status, income ? 'temporary' : 'shortfall');
    assert.equal(risk.scope, 'bills');
    assert.equal(risk.firstShortDay, '2026-09-22');
    assert.equal(risk.lowDay, '2026-09-24');
    assert.equal(risk.required, 55);
    assert.equal(risk.recoveryDay, income ? '2026-09-25' : null);
    assert.equal(risk.household.closing, 645 + income);
    assert.equal(risk.household.status, 'covered');
    assert.match(split.get(), /Bills account.*Sep 22.*\$55/);
    assert.doesNotMatch(split.get(), /<strong>Covered/);
    split.page.selectPeriod(split.views.find(v => v.role === 'future').start);
    assert.doesNotMatch(split.get(), /From Sep 22/);
  }
  const noGap = await read({ weeklyCash: 700, price: 475, income: 0 });
  assert.equal(noGap.assessment.status, 'covered', 'Bills can reach exactly zero without a shortfall');
  const held = await read({ missing: true });
  assert.equal(held.assessment.status, 'unknown');
  assert.match(held.get(), /Unknown/);
  assert.doesNotMatch(held.get(), /\$|Covered|Shortfall/);
}

module.exports = { proveSelectedPeriodCash, cashFixture };
if (require.main === module) proveSelectedPeriodCash().then(() => console.log('PASS selected period cash'));
