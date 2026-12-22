'use strict';
// Pay for the Jan 1, 2027 holiday payday lands on Thursday, Dec 31. Invented household; every figure is worked by hand.
// Dec 18 period: 3100 income - 45 bills - 790 budget - 82 minimums = 2183; with nothing spent it closes at 2973.
// Jan 1 period: 2400 - 205 bills - 1300 mortgage - 790 - 60 = 45; with nothing spent it closes at 835.
process.env.REFRESH_HOUSEHOLD_START = '2026-12-04'; // Paydays Dec 4, Dec 18, Jan 1, Jan 15.
const assert = require('node:assert/strict'), path = require('node:path');
const { H, identity, play } = require('./lib/refresh-household/scenario');
identity.rules.find(rule => rule.eventId === 'payroll').earlyPayrollNote = true; // As in the household's own rule.
const driver = require('./lib/refresh-household/driver')(path.resolve(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
const HOLIDAY = '2027-01-01';
const pay = notes => at => [{ acct: 'chequing-a', date: '2026-12-31', cents: -240000, cat: 'Payroll', payee: 'Invented Employer',
  from: at('2026-12-31', 5), notes }];
const isHolidayPay = event => event.rows.some(row => row.cat === 'Payroll' && row.date === HOLIDAY);
// The January Travel Visa payment is exactly its 25 minimum.
const isVisaPayment = event => event.rows.some(row => row.acct === 'travelvisa' && row.date >= HOLIDAY);
const visa = at => [{ acct: 'chequing-a', cents: 2500, payee: 'TV226 TFR-TO C/C', notes: 'card payment: Travel Visa' },
  { acct: 'travelvisa', cents: -2500, payee: 'PAYMENT - THANK YOU' }]
  .map(row => ({ ...row, date: '2027-01-08', cat: 'Transfer', from: at('2027-01-08', 8) }));
const reads = [['2026-12-18', 12], ['2026-12-30', 12], ['2026-12-31', 12], ['2026-12-31', 21], [HOLIDAY, 9], ['2027-01-04', 12], ['2027-01-15', 9]];
const run = notes => play(driver, { drop: event => isHolidayPay(event) || isVisaPayment(event),
  rows: at => [...pay(notes)(at), ...visa(at)], reads });
(async () => {
  await driver.ready;
  await play(driver, { rows: () => [], reads: [['2026-12-18', 11]] }); // The first refresh in a process only warms it up.
  const noted = await run('early pay for scheduled payday ' + HOLIDAY);
  const shown = noted.map(r => [r.start, r.surplus, r.kept || r.blank]);
  const old = ['2026-12-18', 2183, null], holiday = [HOLIDAY, 45, null];
  assert.deepEqual(shown.slice(0, 6), [old, old, old, old, holiday, holiday]);
  assert.deepEqual(noted.map(r => r.income).slice(2, 6), [3100, 3100, 2400, 2400]);
  for (const [i, start, amount] of [[4, '2026-12-18', 2973], [6, HOLIDAY, 835]]) {
    const closed = noted[i].period(start);
    assert.deepEqual([closed.saved, closed.surplus], [true, amount], start);
  }
  console.log('  PASS  noted early holiday pay: current on Dec 31 and Jan 1, counted once, both periods close');
  const bare = await run();
  // Owner decision pending (BACKLOG U6): without the note the page keeps Dec 30's picture for the day, dated, and never adds the pay.
  assert.deepEqual(bare.slice(2, 4).map(r => [r.surplus, r.income, r.kept]), [[2183, 3100, '2026-12-30'], [2183, 3100, '2026-12-30']]);
  assert.deepEqual([bare[4].start, bare[4].surplus, bare[4].kept], [HOLIDAY, 45, null]);
  // The period that ended keeps its last clear reading, dated (OD-045); its own close waits for the pay to be told apart.
  assert.deepEqual([bare[4].period('2026-12-18').surplus, bare[4].period('2026-12-18').asOf], [2183, '2026-12-30']);
  console.log('  PASS  the same pay without the note: held and dated on Dec 31, current on Jan 1, never counted twice');
  driver.close();
})().catch(error => { console.log('  FAIL  ' + (error.stack || error)); process.exit(1); });
