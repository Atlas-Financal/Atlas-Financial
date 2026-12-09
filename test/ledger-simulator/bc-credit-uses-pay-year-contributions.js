'use strict';

// #2299: the B.C. CPP/EI tax credit in the payroll estimate must use the pay
// year's published maximums (T4127 chapter 5, K2P / K2E), not always 2026's.
//
// Method. Every estimated payday reports its own gross, pension and tax. The
// expected tax below is a hand-written T4127 annual calculation from published
// constants, applied to the payday's reported gross and pension, then divided
// over 26 pay periods. It shares no code with Forecast. The pay levels come
// from three invented raise factors, and no amount is printed.
//
// Published inputs used (T4127 124th edition for 2027, the 2026 table for the
// control). The credit amounts are the base CPP maximum and the EI maximum:
//   2027: base CPP 3,477.00, EI 1,161.12
//   2026: base CPP 3,519.45, EI 1,123.07
// B.C. basic personal amount stays 13,216 in both years (out of scope here).
//
// Expected result: the 2027 cases are one or more cents away from a run that
// credits 2026's maximums; the 2026 control and the bonus case are unchanged.
const assert = require('node:assert/strict');
const F = require('../../public/forecast');

const cent = n => Math.round(n * 100) / 100;
const bracket = (table, a) => table.find(r => a <= r.upTo);

const YEARS = {
  2027: {
    fed: { low: 0.14, bpaf: 16879, cea: 1540, cpp: 3477, ei: 1161.12, table: [
      { upTo: 60044, rate: 0.14, k: 0 }, { upTo: 120088, rate: 0.205, k: 3903 },
      { upTo: 186157, rate: 0.26, k: 10508 } ] },
    bc: { low: 0.056, bpa: 13216, cpp: 3477, ei: 1161.12, table: [
      { upTo: 50363, rate: 0.056, k: 0 }, { upTo: 100728, rate: 0.077, k: 1058 },
      { upTo: 115648, rate: 0.105, k: 3878 }, { upTo: 140430, rate: 0.1229, k: 5948 },
      { upTo: 190405, rate: 0.147, k: 9332 } ] },
  },
  2026: { // March uses the first-half B.C. table; December uses the second half (see H2)
    fed: { low: 0.14, bpaf: 16452, cea: 1501, cpp: 3519.45, ei: 1123.07, table: [
      { upTo: 58523, rate: 0.14, k: 0 }, { upTo: 117045, rate: 0.205, k: 3804 },
      { upTo: 181440, rate: 0.26, k: 10241 } ] },
    bc: { low: 0.0506, bpa: 13216, cpp: 3519.45, ei: 1123.07, table: [
      { upTo: 50363, rate: 0.0506, k: 0 }, { upTo: 100728, rate: 0.077, k: 1330 },
      { upTo: 115648, rate: 0.105, k: 4150 }, { upTo: 140430, rate: 0.1229, k: 6220 },
      { upTo: 190405, rate: 0.147, k: 9604 } ] },
  },
};

const H2 = { low: 0.0614, table: [
  { upTo: 50363, rate: 0.0614, k: 0 }, { upTo: 100728, rate: 0.077, k: 786 },
  { upTo: 115648, rate: 0.105, k: 3606 }, { upTo: 140430, rate: 0.1229, k: 5676 },
  { upTo: 190405, rate: 0.147, k: 9061 } ] };

function annualTax(year, a, secondHalf) {
  const { fed } = YEARS[year];
  const bc = secondHalf ? { ...YEARS[year].bc, ...H2 } : YEARS[year].bc;
  const f = bracket(fed.table, a);
  const federal = Math.max(0, f.rate * a - f.k - fed.low * fed.bpaf - fed.low * (fed.cpp + fed.ei) - fed.low * fed.cea);
  const p = bracket(bc.table, a);
  const provincial = Math.max(0, p.rate * a - p.k - bc.low * bc.bpa - bc.low * (bc.cpp + bc.ei));
  return federal + provincial;
}

function deposits(factor, start, end) {
  const plan = {
    income: [{ id: 'payroll', label: 'Payroll — Seaspan', frequency: 'biweekly',
      anchor: '2026-08-14', amount: 1000, confidence: 'estimated' }],
    payrollPlanningAssumptions: { salaryRaiseFactor: factor, bonusRate: 0.18,
      authorizedThroughYear: 2027, trust: 'estimated', provenance: 'owner-stated' },
    obligations: [], bills: [], commitments: [],
  };
  const out = F.daleEstimatedPayrollDeposits(plan, start, end);
  assert.equal(out.status, 'ready', 'the invented plan produces an estimate');
  return out.deposits;
}

function proveBcCreditUsesPayYearContributions() {
  const regularTax = (year, d) => cent(annualTax(year, 26 * (d.gross - d.pension), d.date >= '2026-07-01' && year === 2026) / 26);

  // 2027 regular pay, three pay levels. These are the cases that were wrong.
  for (const factor of [0.6, 1, 1.2]) {
    const rows = deposits(factor, '2027-01-01', '2027-01-31').filter(d => d.kind === 'regular');
    assert.ok(rows.length >= 2, 'January 2027 has regular paydays');
    for (const d of rows) {
      assert.equal(d.statutoryYear, 2027);
      assert.equal(d.tax, regularTax(2027, d), `${d.date} (level ${factor}): the credit uses the 2027 base CPP and EI maximums`);
    }
  }

  // 2026 control: the same calculation with 2026's inputs is unchanged.
  for (const factor of [0.6, 1, 1.2]) {
    const rows = deposits(factor, '2026-03-01', '2026-03-31').filter(d => d.kind === 'regular');
    assert.ok(rows.length >= 1, 'March 2026 has a regular payday');
    for (const d of rows) {
      assert.equal(d.statutoryYear, 2026);
      assert.equal(d.tax, regularTax(2026, d), `${d.date} (level ${factor}): the 2026 credit is unchanged`);
    }
  }

  // The planning raise is effective from 2027-02-22, so the raise factor only
  // changes the pay level from the first March 2027 payday. These are the
  // paydays where distinct invented levels really differ: the six levels
  // below land in at least four different B.C. brackets, checked here from
  // each payday's own annual amount, so a collapse back to one level fails.
  const bcBracketOf = a => YEARS[2027].bc.table.findIndex(r => a <= r.upTo);
  const bracketsSeen = new Set();
  const levelsSeen = new Set();
  for (const factor of [0.3, 0.5, 0.7, 0.8, 1, 1.2]) {
    const rows = deposits(factor, '2027-03-01', '2027-03-31').filter(d => d.kind === 'regular');
    assert.ok(rows.length >= 2, 'March 2027 has regular paydays');
    for (const d of rows) {
      assert.equal(d.statutoryYear, 2027);
      assert.equal(d.tax, regularTax(2027, d), `${d.date} (level ${factor}): the credit uses the 2027 base CPP and EI maximums`);
      bracketsSeen.add(bcBracketOf(26 * (d.gross - d.pension)));
      levelsSeen.add(d.gross);
    }
  }
  assert.equal(levelsSeen.size, 6, 'six distinct pay levels, one per factor');
  assert.ok(bracketsSeen.size >= 4, 'the levels exercise at least four different B.C. brackets');

  // The December to January boundary: the last 2026 payday keeps 2026's inputs
  // and the first 2027 payday takes 2027's, in one walk.
  for (const factor of [0.6, 1, 1.2]) {
    const rows = deposits(factor, '2026-12-01', '2027-01-31').filter(d => d.kind === 'regular');
    const dec = rows.filter(d => d.date.startsWith('2026-12'));
    const jan = rows.filter(d => d.date.startsWith('2027-01'));
    assert.ok(dec.length >= 1 && jan.length >= 1, 'the walk crosses the year boundary');
    for (const d of dec) assert.equal(d.tax, regularTax(2026, d), `${d.date} (level ${factor}): December 2026 keeps the 2026 credit`);
    for (const d of jan) assert.equal(d.tax, regularTax(2027, d), `${d.date} (level ${factor}): January 2027 takes the 2027 credit`);
  }

  // 2027 bonus: the extra-pay tax is the difference of two annual taxes that
  // carry the same credit, so it is unchanged by which year's maximums apply.
  const all = deposits(1, '2027-01-01', '2027-03-31');
  const bonus = all.find(d => d.kind === 'bonus');
  assert.ok(bonus, 'the 2027 bonus is estimated');
  const before = all.filter(d => d.kind === 'regular' && d.date < bonus.date).pop();
  assert.ok(before, 'a regular payday precedes the bonus');
  const a0 = 26 * (before.gross - before.pension);
  assert.equal(bonus.tax, cent(annualTax(2027, a0 + bonus.gross) - annualTax(2027, a0)),
    'the 2027 bonus tax matches the independent extra-pay calculation');
}

module.exports = { proveBcCreditUsesPayYearContributions };
if (require.main === module) {
  proveBcCreditUsesPayYearContributions();
  console.log('PASS the B.C. payroll credit uses the pay year contribution maximums (#2299)');
}
