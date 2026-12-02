'use strict';
/* An Unknown debt balance or asset value never becomes $0 inside a total.
 *
 * Before this change Forecast.publicationTotals summed `balance || 0` and
 * `value || 0`, and Forecast.compactSnapshot summed secured `balance || 0`.
 * With an invented line of credit whose balance is Unknown, Deep Dive printed
 * a precise "Total debt" under the note "Every consumer debt in the household
 * is now captured. Nothing outstanding.", Records printed a precise "Financial
 * accounts only", and the Plan's "Mortgage + HELOC" tile printed a precise sum
 * — while the Credit page showed the same balance as Unknown.
 *
 * All balances and expected totals below are invented. compactSnapshot owns
 * the secured debt and monthly interest figures consumed by the Plan tiles.
 */
const assert = require('node:assert/strict');
const F = require('../public/forecast.js');

let checks = 0;
const eq = (actual, expected, label) => { assert.deepEqual(actual, expected, label); checks++; console.log(`  PASS  ${label}`); };

function world({ locBalance, rrspValue, helocBalance }) {
  return {
    meta: { asOf: '2026-10-14', coverage: 'Invented coverage', transactions: 1, statements: 1, disclaimer: 'Invented.' },
    debts: [
      { id: 'mortgage', label: 'Invented mortgage', balance: 400000, secured: true, annualInterest: 12000 },
      { id: 'heloc', label: 'Invented HELOC', balance: helocBalance, secured: true, annualInterest: 600 },
      { id: 'loc', label: 'Invented line of credit', balance: locBalance, confidence: 'estimated', annualInterest: 0 },
      { id: 'card-a', label: 'Invented card', balance: 1000, annualInterest: 0 },
    ],
    assets: [
      { label: 'Invented chequing', value: 500 },
      { label: 'Invented RRSP', value: rrspValue },
    ],
    plan: { startingCash: { amount: 500, breakdown: [], heldElsewhere: [] }, commitments: [] },
  };
}

console.log('=== compact snapshot: a missing balance affects only its own total ===');
{
  const snapshot = (locBalance, helocBalance) =>
    F.compactSnapshot(world({ locBalance, rrspValue: 1500, helocBalance }).debts);
  eq(snapshot(2000, 20000).secured, 420000, 'both secured balances count');
  eq(snapshot(null, 20000).secured, 420000, 'an unknown unsecured balance leaves secured debt intact');
  eq(snapshot(2000, null).secured, null, 'an unknown HELOC withholds the whole secured total');
  eq(snapshot(2000, 0).secured, 400000, 'an observed zero HELOC leaves the mortgage balance');
}

console.log('\n=== Forecast.publicationTotals itself: Unknown stays Unknown ===');
{
  // The Deep Dive and Records pages that printed these totals were removed
  // under #822. positions-summary.js and figures-snapshot.js still read
  // them, so the same hand figures are now checked on the engine's answer.
  // Hand: debt 400,000 + 20,000 + 2,000 + 1,000 = 423,000; assets 500 + 1,500
  // = 2,000; financial 2,000 − 423,000 = −421,000; interest 12,000 + 600 =
  // 12,600 a year, 600 excluding the mortgage, 1,050 and 50 a month.
  const known = F.publicationTotals(world({ locBalance: 2000, rrspValue: 1500, helocBalance: 20000 }));
  eq([known.totalDebt, known.assets, known.financialAccountsOnly], [423000, 2000, -421000],
    'known: total debt 423,000, assets 2,000, financial accounts only −421,000');
  eq([known.annualInterest, known.annualInterestExMortgage, known.monthlyInterest, known.monthlyInterestExMortgage],
    [12600, 600, 1050, 50], 'known: interest 12,600 / 600 a year and 1,050 / 50 a month');
  const unknown = F.publicationTotals(world({ locBalance: null, rrspValue: null, helocBalance: 20000 }));
  eq([unknown.totalDebt, unknown.unknownDebtCount, unknown.assets, unknown.unknownAssetCount, unknown.financialAccountsOnly],
    [null, 1, null, 1, null], 'unknown line of credit and RRSP: every total is Unknown, with one unknown each, never a partial sum');
  for (const [label, v] of [['undefined', undefined], ['empty string', ''], ['text', 'n/a'], ['NaN', NaN], ['Infinity', Infinity]]) {
    const t = F.publicationTotals(world({ locBalance: v, rrspValue: v, helocBalance: v }));
    eq([t.totalDebt, t.unknownDebtCount, t.assets, t.unknownAssetCount], [null, 2, null, 1], `${label} is Unknown, never $0`);
  }
  // Hand: 400,000 + 0 + 0 + 1,000 = 401,000; assets 500 + 0 = 500.
  const zero = F.publicationTotals(world({ locBalance: 0, rrspValue: 0, helocBalance: 0 }));
  eq([zero.totalDebt, zero.assets, zero.unknownDebtCount, zero.unknownAssetCount], [401000, 500, 0, 0],
    'a recorded zero is a known $0, not Unknown');
  const u = world({ locBalance: 2000, rrspValue: 1500, helocBalance: 20000 });
  u.debts.find(x => x.id === 'loc').annualInterest = null;
  const ui = F.publicationTotals(u);
  eq([ui.annualInterest, ui.annualInterestExMortgage, ui.monthlyInterest, ui.unknownInterestCount], [null, null, null, 1],
    'unknown line-of-credit interest: every interest total is Unknown, no partial sum');
  const m = world({ locBalance: 2000, rrspValue: 1500, helocBalance: 20000 });
  m.debts.find(x => x.id === 'mortgage').annualInterest = undefined;
  const mi = F.publicationTotals(m);
  eq([mi.annualInterest, mi.annualInterestExMortgage], [null, 600],
    'unknown mortgage interest leaves the ex-mortgage 600 known');
  // A cash-linked asset whose cash row is missing is Unknown, not $0.
  const linked = world({ locBalance: 2000, rrspValue: 1500, helocBalance: 20000 });
  linked.assets.push({ label: 'Invented linked cash', cash: 'no-such-row' });
  const before = F.publicationTotals(linked);
  eq([before.assets, before.unknownAssetCount], [null, 1], 'a cash-linked asset with no cash row is Unknown');
  linked.plan.startingCash.breakdown.push({ id: 'no-such-row', value: 250 });
  const after = F.publicationTotals(linked);
  eq([after.assets, after.unknownAssetCount], [2250, 0], 'once the cash row exists its value counts (hand: 500 + 1,500 + 250)');
}

console.log('\n=== positions.csv generator refuses a partial asset total ===');
{
  const { regenerateComputedRows } = require('../scripts/positions-summary.js');
  if (typeof regenerateComputedRows === 'function') {
    const d = world({ locBalance: 2000, rrspValue: null, helocBalance: 20000 });
    assert.throws(() => regenerateComputedRows(d, '', { periods: null }), /asset value\(s\) unknown/);
    checks++; console.log('  PASS  positions-summary throws instead of writing a partial total');
  }
}

console.log('\n=== interest: an Unknown annual-interest figure is never $0 ===');
{
  // Hand control: annual 12,000 + 600 + 0 + 0 = 12,600; ex-mortgage 600;
  // monthly 12,600 / 12 = 1,050; ex-mortgage 600 / 12 = 50.
  const d = world({ locBalance: 2000, rrspValue: 1500, helocBalance: 20000 });
  eq(F.compactSnapshot(d.debts).monthlyInterest, 1050, 'monthly interest includes every debt');

  d.debts.find(x => x.id === 'loc').annualInterest = null;
  eq(F.compactSnapshot(d.debts).monthlyInterest, null, 'unknown interest withholds the monthly total');
}

console.log('\n=== the assistant packet ChatGPT answers from ===');
{
  // Invented served packet from the shared Budget fixture, with an invented
  // mortgage and HELOC added. Hand: secured 300,000 + 20,000 = 320,000;
  // monthly interest (600 + 9,000 + 1,200) / 12 = 900.
  const fx = require('./fixtures/budget-surface-data.js');
  const Assistant = require('../scripts/assistant-packet.js');
  const build = ({ heloc, helocInterest }) => {
    const data = fx.served();
    data.debts[0].annualInterest = 600;
    data.debts.push(
      { id: 'mortgage', label: 'Invented mortgage', secured: true, balance: 300000, annualInterest: 9000 },
      { id: 'heloc', label: 'Invented HELOC', secured: true, balance: heloc, annualInterest: helocInterest, limit: 50000 });
    return Assistant.buildPacket({ data, periods: null, questionsMarkdown: '', now: '2026-08-20T18:00:00.000Z', env: {} })
      .current.debts;
  };
  const known = build({ heloc: 20000, helocInterest: 1200 });
  eq([known.securedDebt, known.monthlyInterest], [320000, 900], 'known: packet securedDebt 320,000 and monthlyInterest 900');
  const unknownBalance = build({ heloc: null, helocInterest: 1200 });
  eq(unknownBalance.securedDebt, null, 'unknown HELOC balance: packet securedDebt is null, not 300,000');
  eq(unknownBalance.monthlyInterest, 900, 'and monthly interest is unaffected by a balance');
  const unknownInterest = build({ heloc: 20000, helocInterest: null });
  eq(unknownInterest.monthlyInterest, null, 'unknown HELOC interest: packet monthlyInterest is null, not 800');
  eq(unknownInterest.securedDebt, 320000, 'and secured debt is unaffected by an interest figure');
}

console.log(`\n${checks} checks passed`);
