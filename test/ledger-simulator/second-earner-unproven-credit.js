'use strict';

// A credit into Bills the day before payday that nothing proves to be the second pay held the page on the day before and
// blanked Surplus. Rule (amendment 3.3, decision 1): "Surplus is a planning figure and always shows a number when income,
// bills and budget are known. One unsorted item does not withhold it."
//
// Hand arithmetic, the world of second-earner-pay-by-payer (seed 73), read Wed 2026-10-14, payday Thu 2026-10-15:
//   planned income 2,314.42 + 1,300.00 = 3,614.42, less deductions 682.36 = Surplus 2,932.06. The credit adds nothing.
//   Bills balance without the credit 6,837.41; with 1,337.40 in it 8,174.81: the balance shows what is really there.
const assert = require('node:assert/strict');
const { date } = require('./household');
const { read, atSource, moved, pay } = require('./second-earner-pay-by-payer');

const PERIOD = '2026-10-09', DAY = 5;
const cents = value => Math.round(value * 100);

function planned(reading, control, credit, why) {
  assert.equal(reading.asOf, date(DAY), why + ': the page is on today');
  assert.equal(reading.plan, 'live', why + ': the page is not held');
  assert.deepEqual(reading.pays, [], why + ': the credit is not the pay');
  const view = reading.period(PERIOD);
  assert.deepEqual([view.income, view.other, view.surplus], [3614.42, 0, 2932.06], why + ': the plan stands, the credit is not income');
  assert.equal(view.row.amount, 1300, why + ': the planned pay stays planned');
  assert.notEqual(view.row.status, 'received', why);
  assert.match(reading.html, /data-source="stackSummary\.surplus\.amount"[^>]*>[^<]*2,932\.06</, why + ': Surplus is printed');
  assert.doesNotMatch(reading.html, /to confirm|unconfirmed|Early deposit/i, why + ': no confirmation wording (decision 3)');
  const bills = r => r.recommendation.defaultView.billsAccountPeriodBalance;
  assert.equal(cents(bills(reading).observedCash), cents(bills(control).observedCash) + cents(credit), why + ': the real balance shows');
  assert.equal(bills(reading).futureIncome, 0, why + ': the payday is not added to a balance that may already hold it');
  assert.equal(reading.recommendation.savingsFunding.period.availableNow, control.recommendation.savingsFunding.period.availableNow,
    why + ': nothing more can be moved (decision 4)');
}

async function proveSecondEarnerUnprovenCredit() {
  const control = await read(DAY, []);
  assert.equal(control.recommendation.defaultView.billsAccountPeriodBalance.observedCash, 6837.41);
  planned(await read(DAY, [atSource(5, 1337.40, 'Invented stranger'), ...moved(5, 1337.40, null)]), control, 1337.40, 'an unknown payer');
  // These two are proven to be the payer's money, so they are income under ruling 2 (second-earner-every-deposit-once), and the
  // page is not held for them either: 2,314.42 + 2,627.40 = 4,941.82; 2,314.42 + 650 received + 650 planned = 3,614.42.
  const two = await read(DAY, [atSource(4, 1337.40), ...moved(4, 1337.40), atSource(5, 1290), ...moved(5, 1290)]);
  const half = await read(DAY, [atSource(4, 650), ...moved(5, 650)]);
  for (const [reading, income, surplus, why] of [[two, 4941.82, 4259.46, 'two payer deposits'], [half, 3614.42, 2932.06, 'half the plan']]) {
    const view = reading.period(PERIOD);
    assert.deepEqual([reading.asOf, reading.plan, reading.pays, view.income, view.other, view.surplus],
      [date(DAY), 'live', [], income, 0, surplus], why);
    assert.equal(reading.recommendation.defaultView.billsAccountPeriodBalance.futureIncome, 0, why + ': the payday is not added again');
  }
  // The transfer is 7.40 short of the employer's deposit, so it is not that deposit and adds nothing. The deposit itself, posted at
  // the source under the bank's word for pay, counts at the amount deposited while it waits (D175, 2026-12-21; before, the plan's
  // 3,614.42 and 2,932.06 stood until the pay reached Bills): 2,314.42 + 1,337.40 = 3,651.82 and Surplus 2,969.46.
  const fee = await read(DAY, [atSource(4, 1337.40), ...moved(5, 1330)]);
  assert.deepEqual([fee.asOf, fee.plan, fee.pays, fee.period(PERIOD).income, fee.period(PERIOD).other, fee.period(PERIOD).surplus],
    [date(DAY), 'live', [], 3651.82, 0, 2969.46], 'a transfer short of the deposit');
  assert.equal(fee.period(PERIOD).row.alreadyInCash, false);
  // Control: the same credit proven to be the pay is still the pay.
  assert.deepEqual((await read(DAY, [pay(DAY, 1337.40)])).pays, ['2026-10-15:1337.4']);
}

module.exports = { proveSecondEarnerUnprovenCredit };
