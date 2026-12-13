'use strict';

const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');

const PERIOD_START = '2026-10-09';
const DUE = '2026-10-12';
const RETURN_DAY = '2026-10-13';
const READ_DAY = '2026-10-14';
const BILL_AMOUNT = 90;
const BILL_ID = 'invented-power';
const ITEM_ID = 777;
const PAYEE = 'Invented power company';

function transaction(id, date, amount, fields = {}) {
  const raw = { recurring_id: ITEM_ID, ...fields.raw };
  return H.lm({
    id, date, amount, category: 'Utilities', account: 'chequing-a', payee: PAYEE, ...fields, raw,
  });
}

const debit = transaction(81001, DUE, BILL_AMOUNT);
const returned = transaction(81002, RETURN_DAY, -BILL_AMOUNT, {
  originalName: 'RETURNED ITEM INVENTED POWER COMPANY',
});
const retry = transaction(81003, READ_DAY, BILL_AMOUNT);
const competingDebit = transaction(81004, '2026-10-11', BILL_AMOUNT);

function observe({ transactions, found, billsCash, otherCash = 500, asOf: readDay = READ_DAY, dueDate = DUE }) {
  const world = H.baseWorld(readDay);
  const billsAccount = world.accounts.find(account => account.id === 'chequing-a');
  billsAccount.value = billsCash;
  world.accounts.find(account => account.id === 'chequing-b').value = otherCash;
  world.bills = [{
    id: BILL_ID, label: PAYEE, payee: PAYEE, payingAccount: 'chequing-a',
    amount: BILL_AMOUNT, frequency: 'monthly', day: Number(dueDate.slice(-2)), confidence: 'confirmed',
    rule: { lunchMoneyRecurringIds: [String(ITEM_ID)], settlementFrom: 'lunchmoney-matched-occurrences' },
  }];
  world.transactions = [
    H.lm({ id: 81010, date: PERIOD_START, amount: -1400, category: 'Payroll',
      account: 'chequing-a', payee: 'Invented employer' }),
    ...structuredClone(transactions),
  ];
  world.recurringItems = {
    status: 'read',
    read: {
      unexpectedPaginationEvidence: false,
      requestedWindow: { startDate: world.windowStart, endDate: readDay },
      items: [{
        providerId: String(ITEM_ID), status: 'reviewed', unavailableFields: [],
        criteria: { startDate: '2026-08-12', endDate: null, granularity: 'month', quantity: 1,
          anchorDate: '2026-08-12', currency: 'CAD', amount: '90.00',
          plaidAccountId: String(billsAccount.providerId), manualAccountId: null },
        matches: {
          expectedOccurrenceDates: [dueDate],
          missingTransactionDates: found.length === 0 ? [dueDate] : [],
          foundTransactions: found.map(tx => ({ date: tx.date, transactionId: tx.id })),
        },
      }],
    },
  };

  H.productionOpening(world);
  const { data } = Live.fromObservation({
    data: H.canonicalOf(world, H.planOf(world)), payload: H.rawPayload(world),
    accountMap: H.accountMapOf(world), identity: H.identityOf(world),
  });
  assert.equal(data.liveOverlay.applied, true);
  const packet = data.liveOverlay.currentPeriodActuals;
  assert.equal(packet.transactionCoverage, 'complete');

  const asOf = Forecast.budgetAsOf(data);
  assert.equal(asOf, readDay);
  const opts = Forecast.budgetRecommendInputs(data);
  const periods = Forecast.recommend(data.plan, asOf, opts).payPeriodViews;
  if (readDay !== READ_DAY) return periods;
  const period = periods.find(view => view.role === 'active');
  assert.equal(period.start, PERIOD_START);
  const bill = period.bills.find(row => row.id === BILL_ID);
  assert.ok(bill);
  const walk = Forecast.simulate(data.plan, asOf, { ...opts, horizonDays: 9, viewDays: 3, weeklyVariable: 0 });
  return {
    payment: {
      checked: bill.stackBillPaid === true,
      remaining: bill.remaining,
      actual: bill.actual,
      paid: period.stackSummary.bills.paid,
      providerMatches: packet.representedActuals.filter(row => row.id === BILL_ID)
        .map(row => [row.date, row.postedOn, row.actual, row.occurrenceLink]),
    },
    planning: {
      surplus: period.stackSummary.surplus.amount,
      billsClose: period.billsAccountPeriodBalance.amount,
      currentCash: period.fromTodayFunding.currentCash,
      operatingBills: period.fromTodayFunding.operatingBills,
      availableNow: period.fromTodayFunding.availableNow,
      forecastBills: walk.totals.bills,
      forecastEnd: walk.ending,
    },
  };
}

const due = { checked: false, remaining: 90, actual: null, paid: 0, providerMatches: [] };
function paid(postedOn) {
  return {
    checked: true, remaining: 0, actual: 90, paid: 90,
    providerMatches: [[DUE, postedOn, 90, 'provider-matched']],
  };
}

function check(reading, payment, planning) {
  assert.deepEqual(observe(reading), { payment, planning });
}

// Pay is $1,400. Household budget is $400 and the one bill is $90, leaving $910.
// The cash fixture starts with $2,000 in Bills and $500 in spending before the
// bill debit. A posted debit/credit is reflected in the stated starting cash.
// Forecast.simulate isolates the bill by taking a zero weekly allowance.
const unpaidPlan = {
  surplus: 910, billsClose: 1510, currentCash: 2500, operatingBills: 90,
  availableNow: 2010, forecastBills: 90, forecastEnd: 2410,
};
const settledPlan = {
  surplus: 910, billsClose: 1510, currentCash: 2410, operatingBills: 0,
  availableNow: 2010, forecastBills: 0, forecastEnd: 2410,
};

function proveBillReturn() {
  const test = (label, run) => {
    try { run(); } catch (error) { error.message = label + ': ' + error.message; throw error; }
  };
  test('unpaid and provider-matched paid controls reserve the bill only once', () => {
    check({ transactions: [], found: [], billsCash: 2000 }, due, unpaidPlan);
    check({ transactions: [debit], found: [debit], billsCash: 1910 }, paid(DUE), settledPlan);
  });

  test('a unique posted return reopens the bill without releasing the required $90', () => {
    // The debit and returned money net to zero. Opening cash is back to $2,000
    // and the unpaid bill still requires $90. Reverse the source row order too.
    for (const transactions of [[debit, returned], [returned, debit]]) {
      check({ transactions, found: [debit], billsCash: 2000 }, due, unpaidPlan);
    }
  });

  test('an independently provider-matched retry pays the bill once', () => {
    // The first debit and the return net to zero. Only the retry leaves cash,
    // so household cash and Surplus must match the original paid-only control.
    check({ transactions: [debit, returned, retry], found: [retry], billsCash: 1910 },
      paid(READ_DAY), settledPlan);
  });

  test('a bare credit cannot withdraw the posted payment proof', () => {
    const credit = { ...returned, original_name: 'INVENTED POWER COMPANY' };
    // $90 of bank cash came in, but there's no affirmative return descriptor.
    check({ transactions: [debit, credit], found: [debit], billsCash: 2000 }, paid(DUE), {
      surplus: 910, billsClose: 1600, currentCash: 2500, operatingBills: 0,
      availableNow: 2100, forecastBills: 0, forecastEnd: 2500,
    });
  });

  test('unrelated series, fees and fee refunds cannot revoke a bill', () => {
    for (const change of [
      { recurring_id: 778 }, { recurring_id: null },
      { original_name: 'RETURNED ITEM FEE' }, { original_name: 'NSF RETURN REFUND' },
    ]) {
      check({ transactions: [debit, { ...returned, ...change }], found: [debit], billsCash: 2000 }, paid(DUE), {
        ...settledPlan, billsClose: 1600, currentCash: 2500, availableNow: 2100, forecastEnd: 2500,
      });
    }
  });

  test('a return descriptor on another account cannot undo the bill debit', () => {
    const wrongAccount = transaction(81005, RETURN_DAY, -BILL_AMOUNT, {
      account: 'chequing-b', originalName: returned.original_name,
    });
    // Bills still has the debit. Only the spending account has the credit.
    check({ transactions: [debit, wrongAccount], found: [debit], billsCash: 1910, otherCash: 590 },
      paid(DUE), {
        surplus: 910, billsClose: 1510, currentCash: 2500, operatingBills: 0,
        availableNow: 2100, forecastBills: 0, forecastEnd: 2500,
      });
  });

  test('two plausible earlier debits do not prove which payment returned', () => {
    // Both earlier debits have the same provider item/account/amount. Only the
    // due-day debit is linked to this occurrence. The return cannot revoke
    // its proof because the other debit is equally possible.
    const transactions = [competingDebit, debit, returned];
    check({ transactions, found: [debit], billsCash: 1910 }, paid(DUE), {
      ...settledPlan, surplus: 820,
    });
  });

  test('a later read cannot restore a returned payment or carry it into a new period', () => {
    for (const day of ['2026-10-12', '2026-10-22']) {
      const original = { ...debit, date: day };
      const reversal = { ...returned, date: day === DUE ? RETURN_DAY : '2026-10-23' };
      const periods = observe({ transactions: [original, reversal], found: [original], billsCash: 2000,
        asOf: '2026-10-24', dueDate: day });
      const oldBill = periods.find(v => v.start === PERIOD_START).bills.find(bill => bill.id === BILL_ID);
      assert.equal(oldBill.stackBillPaid, false);
      assert.equal(oldBill.remaining, 90);
      assert.ok(!periods.find(v => v.role === 'active').bills.some(bill => bill.id === BILL_ID));
    }
  });

  test('a competing bill identity on a credit cannot withdraw payment proof', () => {
    check({ transactions: [debit, { ...returned, notes: 'bill paid: Invented heat' }], found: [debit], billsCash: 2000 },
      paid(DUE), { ...settledPlan, billsClose: 1600, currentCash: 2500, availableNow: 2100, forecastEnd: 2500 });
  });

  test('two competing returns cannot both claim the debit or pick a winner by row order', () => {
    const duplicate = { ...returned, id: 81006 };
    for (const transactions of [[debit, returned, duplicate], [duplicate, returned, debit]]) {
      const result = observe({ transactions, found: [debit], billsCash: 2090 });
      assert.deepEqual(result.payment, paid(DUE));
    }
  });

  test('a pending return cannot undo a posted bill debit', () => {
    const pending = { ...returned, is_pending: true };
    // A pending return has not increased posted cash.
    check({ transactions: [debit, pending], found: [debit], billsCash: 1910 }, paid(DUE), settledPlan);
  });
}

module.exports = { proveBillReturn };
if (require.main === module) proveBillReturn();
