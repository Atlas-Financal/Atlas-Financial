'use strict';
// CROSS-1: while one cash account is a day behind, the server compares two calculations of the same page (with and without the scoped
// card refresh). They must publish the same Surplus, its certainty included, or yesterday's page stays. Invented data only.
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const Live = require('../scripts/live-plan');
const { scopedCardAdmission } = require('../scripts/scoped-card-admission');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const { withSimulatorCardEvidence } = require('./lib/invented-card-evidence');

let checks = 0;
const eq = (actual, expected, label) => { assert.deepStrictEqual(actual, expected, label); checks++; console.log('  PASS  ' + label); };
// Pay 1,000; groceries 150; Travel Visa minimum 25 due: Surplus 850 less the 25.
function page(edit) {
  const x = world([['bills', 20, '2026-09-19', 'purchase']], { edit });
  const data = Live.fromObservation(x).data;
  withSimulatorCardEvidence(data, F);
  // One card with a feed; the manual cards have nothing due, which counts no uncertainty (Dale).
  data.debts = data.debts.filter(debt => !['cashback', 'tdcc'].includes(debt.id));
  const read = scoped => F.recommend(data.plan, x.asOf, F.budgetRecommendInputs(
    scoped ? { ...data, liveOverlay: { ...data.liveOverlay, scopedCardRefresh: true } } : data, { periods: [], settlementEvidence: null }));
  const advice = read(false), scoped = read(true);
  const active = result => result.payPeriodViews.find(view => view.role === 'active');
  return { issues: (advice.cardPurchaseCoverage.issues || []).map(issue => issue.code),
    surplus: active(advice).stackSummary.surplus, scoped: active(scoped).stackSummary.surplus,
    now: active(scoped).fromTodayFunding?.availableNow ?? null, admission: scopedCardAdmission(scoped, advice) };
}
const lag = index => w => { const a = w.payload.accounts[index]; a.updated_at = a.balance_last_update = '2026-09-19T17:00:00Z'; };

const good = page();
eq([good.issues, good.surplus.trust], [[], 'calculated'], 'control: every account read today, Surplus is certain');
const bills = page(lag(0));
eq(bills.issues, ['coverage-bills-backing-unconfirmed'], 'Bills one day behind: only its own cash cannot back the card');
eq([bills.surplus.amount, bills.surplus.trust], [good.surplus.amount, 'estimated'], 'the same Surplus, marked estimated');
eq(bills.scoped, bills.surplus, 'both calculations publish one Surplus');
eq(bills.admission, { admit: true, clause: null }, 'the server shows today\'s page');
eq(bills.now, null, 'available now stays withheld');
console.log(`\n${checks} checks passed`);
