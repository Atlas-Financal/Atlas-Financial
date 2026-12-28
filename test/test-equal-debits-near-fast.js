'use strict';

const assert = require('node:assert/strict');

// Capture the export with the observer's own helpers, counting only calls to Forecast's exact calendar counter.
const incomePath = require.resolve('../scripts/provider-observe-income');
const bindIncome = require(incomePath);
let candidates;
let calendarCalls = 0;
require.cache[incomePath].exports = helpers => {
  const Forecast = {
    ...helpers.Forecast,
    businessDaysAfter(...args) {
      calendarCalls++;
      return helpers.Forecast.businessDaysAfter(...args);
    },
  };
  const income = bindIncome({ ...helpers, Forecast });
  candidates = income.nearPaydaySalaryCandidates;
  return income;
};
try {
  require('../scripts/provider-observe');
} finally {
  require.cache[incomePath].exports = bindIncome;
}

const bills = 'bills';
const reserve = 'reserve';
const outside = 'outside';
const amount = 1300.004;
const accountMap = { mappings: [
  { providerAccountId: bills, canonical: { id: bills }, atlasRole: 'household-cash' },
  { providerAccountId: reserve, canonical: { id: reserve }, atlasRole: 'household-reserve' },
  { providerAccountId: outside, atlasRole: 'household-external', externalId: 'studio-pay' },
] };
const payer = 'Invented Studio Payroll';
const secondPay = { id: 'second-pay', amount: 1300, frequency: 'biweekly', anchor: '2026-12-11' };
const plan = { income: [{ id: 'first-pay', amount: 1800 }, secondPay] };
const rule = {
  eventId: secondPay.id,
  direction: 'credit',
  atlasAccountId: bills,
  counterpartExternalId: 'studio-pay',
  settlesWhen: 'near-scheduled-amount-and-payday',
  postingBusinessDays: 0,
  amountToleranceDollars: 5,
  salaryReceiptPayeePatterns: [payer],
};

function row(id, account, value, date, details = {}) {
  return {
    providerTransactionId: id,
    providerAccountId: account,
    amount: value,
    ...(date === undefined ? {} : { date }),
    pending: false,
    savingsPostingEvidence: 'posted',
    currency: 'cad',
    ...details,
  };
}

function match(transactions, postingBusinessDays) {
  return candidates({
    accountMap,
    plan,
    transactionWindow: { complete: true, startDate: '2023-01-01', endDate: '2027-01-31' },
    transactions,
  }, [{ ...rule, postingBusinessDays }]);
}

// The interval excludes its first date. Each row reaches the full calendar span for its weekday count.
// January 1 counts when it is a weekday in this equal-debit lookup.
const boundaries = [
  // Business days, start, last accepted, first rejected.
  [0, '2026-12-11', '2026-12-13', '2026-12-14'],
  [1, '2026-12-10', '2026-12-13', '2026-12-14'],
  [2, '2026-12-09', '2026-12-13', '2026-12-14'],
  [5, '2026-12-11', '2026-12-20', '2026-12-21'],
  [6, '2026-12-10', '2026-12-20', '2026-12-21'],
  [0, '2023-12-29', '2023-12-31', '2024-01-01'],
  [1, '2026-12-31', '2027-01-03', '2027-01-04'],
  [2, '2026-12-30', '2027-01-03', '2027-01-04'],
  [5, '2023-12-29', '2024-01-07', '2024-01-08'],
  [6, '2026-12-31', '2027-01-10', '2027-01-11'],
];
for (const [days, start, inside, outsideDate] of boundaries) {
  for (const [end, qualifies] of [[inside, true], [outsideDate, false]]) {
    for (const [creditDate, debitDate] of [[start, end], [end, start]]) {
      const context = `${days} business days, credit ${creditDate}, debit ${debitDate}`;
      const ownCredit = row(1, bills, -amount, creditDate, { payee: payer });
      const ownDebit = row(2, reserve, amount, debitDate, { kind: 'transfer' });
      assert.deepEqual(match([ownCredit, ownDebit], days).map(candidate => candidate.tx),
        qualifies ? [] : [ownCredit], `own-account debit veto: ${context}`);

      const salaryCredit = row(1, bills, -amount, creditDate, { kind: 'transfer' });
      const salaryDebit = row(2, outside, amount, debitDate, { kind: 'transfer' });
      const salary = match([salaryCredit, salaryDebit], days);
      assert.deepEqual(salary.map(candidate => [candidate.tx, candidate.fromSalarySource, candidate.salaryEvidence]),
        qualifies ? [[salaryCredit, true, true]] : [], `outside payroll debit: ${context}`);
    }
  }
}

const payday = '2026-12-11';
for (const date of ['not-a-date', undefined]) {
  const credit = row(1, bills, -amount, payday, { payee: payer });
  const badDebit = row(2, reserve, amount, date, { kind: 'transfer' });
  const badCredit = row(1, bills, -amount, date, { payee: payer });
  const debit = row(2, reserve, amount, payday, { kind: 'transfer' });
  assert.deepEqual(match([credit, badDebit], 0).map(candidate => candidate.tx), [credit], `debit date ${date}`);
  assert.deepEqual(match([badCredit, debit], 0), [], `credit date ${date}`);
}

// Reference checks visit the eligible source debits in ledger order and stop at the matching one.
// Both amounts match within half a cent, but the first row rounds into the higher cents bucket.
const referencesRead = [];
const transfer = row(1, bills, -amount, payday, { kind: 'transfer', originalName: 'AB123 TFR-FR 7000001' });
const firstDebit = row(2, outside, 1300.006, '2026-12-13');
const secondDebit = row(3, outside, amount, payday);
Object.defineProperty(firstDebit, 'originalName', { get() {
  referencesRead.push(2);
  return 'CD456 TFR-TO 7000002';
} });
Object.defineProperty(secondDebit, 'originalName', { get() {
  referencesRead.push(3);
  return 'AB123 TFR-TO 7000002';
} });
const ordered = match([transfer, firstDebit, secondDebit], 0);
assert.deepEqual(ordered.map(candidate => [candidate.tx, candidate.sharedReference]), [[transfer, true]]);
assert.deepEqual(referencesRead, [2, 3], 'equal debits are checked in ledger order');
console.log('PASS behavior: weekend and New Year boundaries, invalid and missing dates, and debit order');

const day = offset => new Date(Date.UTC(2026, 5, 1 + offset)).toISOString().slice(0, 10);
const debits = Array.from({ length: 300 }, (_, i) => row(i + 1, outside, amount, day(i % 200)));
const credits = Array.from({ length: 200 }, (_, i) => row(i + 301, bills, -amount, day(i), { payee: payer }));
calendarCalls = 0;
const dense = match([...debits, ...credits], 0);
assert.deepEqual(dense.map(candidate => [candidate.tx, candidate.fromSalarySource]), credits.map(tx => [tx, true]));
const equalPairs = debits.length * credits.length;
console.log(`Forecast.businessDaysAfter: ${calendarCalls} calls for ${equalPairs} equal debit/credit pairs`);
assert.ok(calendarCalls < equalPairs / 10, 'the exact calendar counter must run for fewer than one in ten equal pairs');
