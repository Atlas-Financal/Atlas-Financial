'use strict';
// Authorized change (agent/cra-2027-statutory-limits, lead dispatch
// 2026-11-16): Dale's 2027 estimated payroll uses CRA's published 2027
// contribution limits and, per #2212, federal inputs. Per #2299 the B.C.
// CPP/EI credit follows the pay year's maximums too; the rest of B.C. is unchanged.
//
// Frozen-engine parity suites compare today's engine with an older merged
// engine loaded from git. This applies exactly that change to the frozen
// engine's source text, taking each piece verbatim from today's
// public/forecast.js: the 2027 tables, date selector, federal calculation,
// split tax inputs and the trajectory provenance label. All unrelated frozen
// lines stay untouched, so
// every other field is still compared. Each splice point must occur exactly
// once in both sources, or this throws (no silent pass on a moved engine).
const { readForecastWithTrajectory, readForecastTrajectoryFunction } = require('./engine-source');
const CURRENT = readForecastWithTrajectory();

function once(text, needle, where) {
  const at = text.indexOf(needle);
  if (at < 0 || text.indexOf(needle, at + needle.length) >= 0) {
    throw new Error(`cra-2027-contributions: expected exactly one "${needle.slice(0, 60)}" in ${where}`);
  }
  return at;
}
function slice(text, startNeedle, endNeedle, where) {
  const start = once(text, startNeedle, where);
  const end = text.indexOf(endNeedle, start);
  if (end < 0) throw new Error(`cra-2027-contributions: no end marker after "${startNeedle}" in ${where}`);
  return text.slice(start, end);
}

const TABLE_START = '  // CRA 2027 contribution limits, published';
const BC_H1 = '  const BC_BRACKETS_2026_H1 = [';
const SELECTOR_START = '  function payrollStatutoryForDate(date) {';
const SELECTOR_END = '  function taxBracket(table, amount) {';
const TAX_HEADS = [
  'function t4127AnnualTax(A, statutory, cppExhausted, eiExhausted) {\n    const p = statutory.params;',
  'function t4127RegularTax(gross, pension, statutory) {\n    const p = statutory.params;',
  'function t4127BonusTax(regularGross, regularPension, bonusGross, statutory) {\n    const p = statutory.params;',
];

const NEW_LABEL = "statutory2027: regimeReady ? 'cra-2027-published-contributions;tax-cra-2027-published' : null,";
once(CURRENT, NEW_LABEL, 'today\'s forecast.js');
const table = slice(CURRENT, TABLE_START, BC_H1, 'today\'s forecast.js')
  + slice(CURRENT, '  const CRA_2027_FEDERAL = {', '  function t4127FederalAnnualTax(', 'today');
const selector = slice(CURRENT, SELECTOR_START, SELECTOR_END, 'today\'s forecast.js');

const ANNUAL_START = '  function t4127AnnualTax(';
const PROVINCIAL_START = '    const pb = taxBracket(statutory.bc.brackets, A);';
const federal = readForecastTrajectoryFunction('t4127FederalAnnualTax') + '\n';
const newBlock = slice(CURRENT, '    const credit = statutory.federalTaxParams || p;', PROVINCIAL_START, 'today');
const OLD_BC_CREDIT = '      - statutory.bc.low * (k2cpp + k2ei));';
const NEW_BC_CREDIT = '      - statutory.bc.low * (credit.cppBaseMax + credit.eiMax));';
once(CURRENT, NEW_BC_CREDIT, 'today');

function withCra2027Contributions(frozenSource) {
  let s = frozenSource;
  if (s.includes('CRA_2027_CONTRIBUTIONS')) return s;
  const bc = once(s, BC_H1, 'the frozen engine');
  s = s.slice(0, bc) + table + s.slice(bc);
  const oldSelector = slice(s, SELECTOR_START, SELECTOR_END, 'the frozen engine');
  s = s.replace(oldSelector, selector);
  const OLD_LABEL = "statutory2027: regimeReady ? 'cra-2026-last-published-planning-assumption' : null,";
  once(s, OLD_LABEL, 'the frozen engine');
  s = s.replace(OLD_LABEL, NEW_LABEL);
  for (const head of TAX_HEADS) {
    once(s, head, 'the frozen engine');
    s = s.replace(head, head.replace('statutory.params;', 'statutory.taxParams || statutory.params;'));
  }
  const annual = once(s, ANNUAL_START, 'the frozen engine');
  s = s.slice(0, annual) + federal + s.slice(annual);
  const oldBlockStart = s.indexOf('    const federal = Math.max(0, fb.rate * A - fb.k', annual + federal.length);
  if (oldBlockStart < 0) throw new Error('missing frozen federal tax calculation');
  const oldBlockEnd = s.indexOf(PROVINCIAL_START, oldBlockStart);
  if (oldBlockEnd < 0) throw new Error('missing frozen provincial start');
  s = s.slice(0, oldBlockStart) + newBlock + s.slice(oldBlockEnd);
  once(s, OLD_BC_CREDIT, 'the frozen engine');
  return s.replace(OLD_BC_CREDIT, NEW_BC_CREDIT);
}

module.exports = { withCra2027Contributions };
