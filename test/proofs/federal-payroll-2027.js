// Run: node test/proofs/federal-payroll-2027.js [--require-match].
// Standalone report and reusable invented proof for the January Ledger case.
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const vm = require('node:vm');
const fixture = require('../fixtures/federal-payroll-2027.json');

function proveFederalPayroll2027({ requireMatch = true, report = false } = {}) {
  const file = require.resolve('../../public/forecast.js');
  const source = fs.readFileSync(file, 'utf8');
  const entry = source.lastIndexOf("})(typeof window !== 'undefined'");
  assert.ok(entry > 0, 'Forecast closure moved; update the test-only adapter');
  const observed = { exports: {} };
  const expose = '\nmodule.exports = { payrollStatutoryForDate, t4127RegularTax, t4127BonusTax };\n';
  vm.compileFunction(source.slice(0, entry) + expose + source.slice(entry),
    ['module', 'require'], { filename: file })(observed, createRequire(file));
  const { payrollStatutoryForDate, t4127RegularTax, t4127BonusTax } = observed.exports;

  const mismatches = [];
  for (const row of fixture.cases) {
    assert.equal(row.regularTaxablePay * 26, row.annualTaxablePay, row.id);
    const statutory = payrollStatutoryForDate(row.payDate);
    // Remove only the provincial addend. Run the real federal selection and
    // regular/bonus calculation, with the fixture's pre-deducted taxable pay.
    const federalOnly = {
      ...statutory,
      bc: { ...statutory.bc, low: 0, brackets: [{ upTo: Infinity, rate: 0, k: 0 }] },
    };
    const actual = row.bonusTaxablePay === undefined
      ? t4127RegularTax(row.regularTaxablePay, 0, federalOnly)
      : t4127BonusTax(row.regularTaxablePay, 0, row.bonusTaxablePay, federalOnly);
    assert.ok(Number.isFinite(actual) && actual >= 0, row.id);
    const cents = Math.round(actual * 100);
    const match = cents === row.expectedFederalCents;
    if (!match) mismatches.push(row.id);
    if (report) console.log(`${match ? 'MATCH' : 'MISMATCH'} ${row.id}: expected ${row.expectedFederalCents}, got ${cents} federal cents (invented)`);
  }
  if (requireMatch) assert.deepEqual(mismatches, [], '2027 federal payroll cases must match CRA fixture');
}

if (require.main === module) {
  proveFederalPayroll2027({ requireMatch: process.argv.includes('--require-match'), report: true });
}
module.exports = { proveFederalPayroll2027 };
