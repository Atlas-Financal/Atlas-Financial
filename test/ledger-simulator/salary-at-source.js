'use strict';

const assert = require('node:assert/strict');
const { observation } = require('./replay');
const { terms } = require('./household');
const { loadStackPage } = require('../lib/budget-page-harness');

const SEED = 73, PAYDAY = 6;
const salaryId = require('../fixtures/budget-income-receipts').rules[1].eventId;
const employer = 'Invented studio payroll';
const actual = 876.23, planned = 880;

function posting(id, key, cents, label, payee, when = PAYDAY) {
  return { id, key, cents, label, payee, when, sync: when };
}

async function period(day, rows) {
  const event = { start: 0, rows, entries: rows.filter(row => !row.pending).map(row => ({ ...row, day: row.when })),
    configure(w) {
      w.income.push({ id: salaryId, label: 'Invented salary', day: 15, frequency: 'monthly',
        amount: planned, confidence: 'confirmed' });
      w.identityRules.push({ eventId: salaryId, direction: 'credit', atlasAccountId: 'chequing-a',
        settlesWhen: 'near-scheduled-amount-and-payday', amountToleranceDollars: 5,
        postingBusinessDays: 3, counterpartExternalId: 'sim-studio', salaryReceiptPayeePatterns: [employer] });
    } };
  const reading = await observation(SEED, day, [event]);
  assert.ok(reading.qualified, 'invented ledger refresh qualifies');
  const page = await loadStackPage({ data: reading.data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(p => p.start === page.selectedKey());
  const matches = view.income.filter(row => row.id === salaryId);
  assert.equal(matches.length, 1);
  return { row: matches[0], income: view.incomeTotal, person: view.stackSummary.income.amanda.amount, close: view.billsAccountPeriodBalance,
    waterfall: page.blockHtml('waterfall') };
}

async function proveSalaryAtSource() {
  const payroll = terms(SEED).pay / 100;
  const source = posting(915001, 'studio', -87623, 'Payroll', employer);
  const direct = posting(915002, 'bills', -87623, 'Payroll', employer);
  const transfer = [posting(915003, 'studio', 87623, 'Transfer', 'Invented move', PAYDAY + 1),
    posting(915004, 'bills', -87623, 'Transfer', 'Invented move', PAYDAY + 1)];
  const baseline = await period(PAYDAY, []);
  assert.equal(baseline.row.actual, null);
  assert.notEqual(baseline.row.status, 'received');
  assert.equal(baseline.income, payroll + planned);
  const pending = await period(PAYDAY, [{ ...source, pending: true }]);
  assert.equal(pending.row.actual, null);
  assert.equal(pending.row.status, baseline.row.status);
  assert.equal(pending.row.alreadyInCash, false);
  assert.equal(pending.income, baseline.income);
  assert.equal(pending.close.amount, baseline.close.amount);
  assert.equal(pending.close.observedCash, baseline.close.observedCash);
  const received = await period(PAYDAY, [source]);
  assert.equal(received.row.actual, -actual, 'posted employer receipt proves the actual salary at source');
  assert.equal(received.row.status, 'received');
  assert.equal(received.row.alreadyInCash, false);
  assert.equal(received.income, payroll + actual);
  assert.equal(received.close.observedCash, baseline.close.observedCash);
  assert.equal(received.close.futureIncome, baseline.close.futureIncome);
  assert.equal(received.close.amount, baseline.close.amount);
  assert.equal(received.row.remaining, actual);
  for (const unpaid of [baseline, pending]) {
    assert.match(unpaid.waterfall, /data-source="stackSummary\.income\.\w+\.amount">\$880<\/span>/);
  }
  const printedActual = /data-source="stackSummary\.income\.\w+\.amount">\$876<\/span>/;
  assert.equal(received.person, 876.23, 'her own income line, to the cent');
  assert.match(received.waterfall, printedActual);
  const waiting = await period(PAYDAY + 1, [source]);
  assert.equal(waiting.row.status, 'received');
  assert.equal(waiting.row.actual, -actual);
  assert.equal(waiting.row.alreadyInCash, false);
  assert.equal(waiting.row.remaining, actual);
  assert.equal(waiting.income, payroll + actual);
  assert.equal(waiting.person, 876.23);
  assert.match(waiting.waterfall, printedActual);
  const nextDay = await period(PAYDAY + 1, []);
  assert.equal(waiting.close.observedCash, nextDay.close.observedCash);
  assert.equal(waiting.close.futureIncome, nextDay.close.futureIncome);
  assert.equal(waiting.close.amount, nextDay.close.amount);
  for (const [settled, before] of [[await period(PAYDAY + 1, [source, ...transfer]), waiting],
    [await period(PAYDAY, [direct]), baseline]]) {
    assert.equal(settled.row.actual, -actual);
    assert.equal(settled.row.status, 'received');
    assert.equal(settled.row.alreadyInCash, true);
    assert.equal(settled.row.remaining, 0);
    assert.equal(settled.income, payroll + actual);
    assert.equal(Math.round(settled.close.observedCash * 100) - Math.round(before.close.observedCash * 100), 87623);
    assert.match(settled.waterfall, printedActual);
  }
}

module.exports = { proveSalaryAtSource };
