'use strict';

// Independent worksheet for the existing pre-raise estimate fixtures. Read
// only pre-change contractual inputs from December, never the calculated
// tax, contributions or net. The B.C. CPP/EI credit uses the 2027 maximums
// (base CPP 3,477.00 and EI 1,161.12, T4127 ch. 5), as the federal line does.
const assert = require('node:assert/strict');
const round = value => Math.round(value * 100) / 100;
const FEDERAL = [
  [0, .14, 0], [60044, .205, 3903], [120088, .26, 10508],
  [186157, .29, 16092], [265203, .33, 26701],
];
const BC = [
  [0, .056, 0], [50363, .077, 1058], [100728, .105, 3878],
  [115648, .1229, 5948], [140430, .147, 9332], [190405, .168, 13331],
  [265545, .205, 23156],
];
function beforeCredits(taxable, brackets) {
  const [, rate, constant] = brackets.filter(([floor]) => taxable > floor).at(-1) || brackets[0];
  return taxable * rate - constant;
}
function annualTax(taxable) {
  const phase = Math.max(0, Math.min(1, (taxable - 186157) / 79046));
  const personal = round(16879 - phase * 1665);
  return Math.max(0, beforeCredits(taxable, FEDERAL) - .14 * (personal + 3477 + 1161.12 + 1540))
    + Math.max(0, beforeCredits(taxable, BC) - .056 * (13216 + 3477 + 1161.12));
}
function expected2027Payroll(Forecast, plan) {
  const baseline = Forecast.daleEstimatedPayrollDeposits(plan, '2026-12-01', '2026-12-31');
  const terms = baseline.deposits.find(row => row.kind === 'regular');
  assert.ok(terms && terms.salaryAnnual > 0 && terms.gross > 0 && terms.pension >= 0,
    'pre-change regular terms must be available');
  const { gross, pension, salaryAnnual } = terms;
  const taxable = (gross - pension) * 26;
  const cpp = round((gross - 3500 / 26) * .0575);
  const ei = round(gross * .0164);
  assert.ok(gross * 5 < 70800 && gross * 5 < 76700, 'regular fixture is below the early caps');
  const regular = round(gross - pension - round(annualTax(taxable) / 26) - cpp - ei);

  // Four regular cheques precede this fixture's bonus. Neither the fifth
  // deposit's regular portion nor the bonus takes these fixtures into CPP2.
  const extra = round(salaryAnnual * plan.payrollPlanningAssumptions.bonusRate);
  assert.ok(4 * gross + extra < 70800 && 4 * gross + extra < 76700,
    'bonus fixture is below the early caps');
  const bonus = round(extra - round(annualTax(taxable + extra) - annualTax(taxable))
    - round(extra * .0575) - round(extra * .0164));
  return { regular, bonus };
}

module.exports = { expected2027Payroll };
