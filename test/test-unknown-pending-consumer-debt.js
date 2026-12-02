'use strict';
// A card whose current pending is unknown has an unknown consumer exposure:
// posted plus an unknown amount. Forecast publishes the consumer-debt total
// as unknown on every mark (day zero included) and in every trajectory month,
// never $0 and never posted + the retained dated pending. The debt walk itself is
// unchanged. (The old Budget page's tile and scoreboard readers retired with that page.)
//
// Independent invented ledger: card posted 600, retained pending 40, limit
// 1500; HELOC 5000 secured. Expected values are written by hand.
const assert = require('node:assert/strict');
const path = require('node:path');
const root = process.env.ATLAS_TEST_APP_ROOT || path.join(__dirname, '..');
const F = require(path.join(root, 'public/forecast'));

let checks = 0;
function eq(a, b, why) { assert.deepEqual(a, b, why); checks++; }
function yes(v, why) { assert.ok(v, why); checks++; }

const START = '2026-06-15';
function fixture(unknown, helocBalance = 5000) {
  const plan = {
    windowDays: 91,
    startingCash: { amount: 2500 },
    defaults: { targetBuffer: 200, extraDebtMonthly: 0, scenario: 'expected' },
    opening: { asOf: START },
    budget: { basis: 'ytd', categories: [{ id: 'groceries', label: 'Groceries', class: 'essential',
      from: ['Groceries'], plannedWeekly: 140 }] },
    income: [{ id: 'payroll', label: 'Synthetic payroll', frequency: 'biweekly', anchor: '2026-06-12',
      amount: 2000, confidence: 'estimated' }],
    obligations: [{ id: 'card-min', debtId: 'card', effect: 'payment', label: 'Card minimum',
      frequency: 'monthly', day: 20, amount: 80, confidence: 'confirmed' }],
    bills: [], commitments: [],
  };
  const debts = [
    { id: 'card', label: 'Synthetic card', balance: 600, pending: 40, rate: 19.99, rateConvention: 'card',
      structure: 'Revolving — synthetic', secured: false, limit: 1500,
      ...(unknown ? { pendingUnknown: true } : {}) },
    { id: 'heloc', label: 'Synthetic HELOC', balance: helocBalance, pending: 0, rate: 7, structure: 'HELOC',
      secured: true, limit: 10000 },
  ];
  return { plan, debts };
}
const periods = { periods: { ytd: { label: 'YTD fixture', months: 1,
  spending: [{ label: 'Groceries', total: 50000 }] } } };

const known = fixture(false);
const unknown = fixture(true);
const knownProj = F.projectDebts(known.plan, known.debts, START);
const unknownProj = F.projectDebts(unknown.plan, unknown.debts, START);

// ── Projection: consumer debt is unknown on every mark, day zero included. ──
eq(knownProj.marks[0].consumer, 640, 'known: day-zero consumer debt is posted 600 + pending 40');
eq(unknownProj.marks.length > 1, true, 'the walk publishes more than the day-zero mark');
eq(unknownProj.marks.every(m => m.consumer === null), true, 'unknown: consumer debt is null on every mark');

// ── The walk is unchanged by the unknown: schedule, payments, interest,
// secured and HELOC are identical to the known walk, mark by mark. ──
const walk = proj => proj.marks.map(m => ({ day: m.day, date: m.date, secured: m.secured, heloc: m.heloc,
  interestToDate: m.interestToDate,
  debts: m.debts.map(d => ({ id: d.id, balance: d.balance, paid: d.paid, interest: d.interest })) }));
// The card whose pending is unknown publishes its own balance as unknown on
// every mark (posted + an unknown amount); its paid and interest, and every
// other debt's walk, are unchanged.
const pendingIds = new Set(unknown.debts.filter(d => d.pendingUnknown).map(d => d.id));
const knownWalkMasked = walk(knownProj).map(m => ({ ...m, debts: m.debts.map(d => pendingIds.has(d.id) ? { ...d, balance: null } : d) }));
eq(pendingIds.size, 1, 'the fixture has one card with unknown pending');
eq(walk(unknownProj), knownWalkMasked, 'unknown: every walk field is unchanged except consumer debt and that card\'s own balance (null)');

// ── Trajectory: each month's consumer debt is null, never 0; secured is
// unchanged; no consumer-debt direction is claimed. ──
const knownTraj = F.baselineTrajectory(known.plan, known.debts, START, { periods });
const unknownTraj = F.baselineTrajectory(unknown.plan, unknown.debts, START, { periods });
eq(knownTraj.status, 'ready', 'known trajectory is ready');
yes(knownTraj.months.some(m => m.debt && m.debt.consumer > 0), 'known trajectory publishes consumer debt');
eq(unknownTraj.months.every(m => m.debt && m.debt.status === 'calculated' && m.debt.consumer === null), true,
  'unknown trajectory: every month publishes consumer debt as null');
eq(unknownTraj.months.map(m => m.debt.secured), knownTraj.months.map(m => m.debt.secured),
  'unknown trajectory: secured debt is unchanged');

console.log('PASS a card with unknown pending makes consumer debt unknown in every Forecast publication: '
  + checks + ' independent checks');
