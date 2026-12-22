'use strict';
// A consumed pending hold (Forecast.pendingHoldReleases) leaves the whole plan as if it had never been in the ledger:
// card coverage, the household budget, period actuals and available cash all read the same as the same world without
// the consumed rows. Regression of the #1571 live incident (lead, 2026-11-23): coverage read the consumed legs as
// purchases and credits of unconfirmed purpose (coverage-purchase-purpose-unconfirmed,
// coverage-payment-or-credit-purpose-unconfirmed) and withheld the plan.
// `node test/test-pending-hold-release-plan.js`
//
// Failure it detects: any plan reader (reconcileCardPurchases, sumCategoryActuals, the household budget, available
// cash) that counts or withholds on a consumed leg. Release decision: any failure blocks.
//
// World: test/fixtures/card-coverage-aggregate-world.js (invented numbers only). Bills 500, a 25 card minimum due on
// the as-of, a posted 80 grocery purchase covered by the ruled 105 TFR-TO C/C -> PAYMENT - THANK YOU pair, groceries
// allowance 150. Hand-derived for the control with one real pending 38 grocery charge: the 105 covers the 25 minimum
// and the 80 purchase; the 38 is an uncovered card purchase, so reserve 38; groceries spent 80 + 38 = 118, left 32;
// Bills observed 500 - 105 = 395; available now = 395 - 38 - 32 = 325.
const assert = require('node:assert/strict');
const { world, run } = require('./fixtures/card-coverage-aggregate-world');
const F = require('../public/forecast');

let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };
const purchase = ['card', 80, null, 'purchase'];
const cashLeg = a => ['bills', a, null, 'cash', { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer' }];
const pay = a => ['card', -a, null, 'credit', { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer' }];
const pend = { is_pending: true, status: 'pending', payee: 'Invented warehouse' };
const base = [purchase, cashLeg(105), pay(105)];
const real = ['card', 38, '2026-09-20', 'purchase', pend];
const hold = ['card', 40, '2026-09-19', 'purchase', pend];
const release = ['card', -40, '2026-09-20', 'purchase', pend];
const issues = s => (s.coverage.issues || []).map(i => i.code);
// The plan's readings that matter, compared as one value. Row references differ between worlds (the fixture numbers
// rows in order), so payments compare by their figures, not their references.
const reading = s => JSON.stringify({ status: s.coverage.status, trust: s.coverage.trust, issues: issues(s),
  reservedCash: s.coverage.reservedCash,
  payments: s.coverage.payments.map(p => ({ status: p.status, amount: p.amount, backfill: p.backfill, cardPayment: p.cardPayment,
    minimumPayment: p.minimumPayment, satisfiesMinimum: p.satisfiesMinimum })),
  budget: s.period.householdBudget.map(r => ({ id: r.id, spent: r.spent })),
  availableNow: s.period.fromTodayFunding.availableNow, spendable: s.advice.spendableHouseholdCash,
  action: s.advice.currentPeriodAction && s.advice.currentPeriodAction.status,
  // sumCategoryActuals feeds the current-period action's categories and its shortfall call.
  shortfall: s.advice.currentPeriodAction && s.advice.currentPeriodAction.currentShortfall,
  categories: (s.advice.currentPeriodAction && s.advice.currentPeriodAction.categories || [])
    .map(c => ({ id: c.id, posted: c.posted, pending: c.pending, spent: c.spent, remaining: c.remaining })) });

console.log('1. Control: the real pending charge alone');
const control = run(world([...base, real]));
ok(control.coverage.status === 'ready' && issues(control).length === 0, 'control: coverage ready, no issues', JSON.stringify(issues(control)));
ok(control.coverage.reservedCash === 38, 'control: the uncovered 38 is reserved (hand-figured)', String(control.coverage.reservedCash));
ok(control.period.householdBudget[0].spent === 118, 'control: groceries spent 80 + 38 = 118', String(control.period.householdBudget[0].spent));
ok(control.period.fromTodayFunding.availableNow === 325, 'control: available now 395 - 38 - 32 = 325', String(control.period.fromTodayFunding.availableNow));

console.log('2. (A) A hold and its same-category release beside the real charge: the plan reads as the control');
const paired = run(world([...base, hold, release, real]));
ok(paired.coverage.status === 'ready' && !issues(paired).some(c => /purpose-unconfirmed/.test(c)),
  'coverage is ready: neither leg is an unconfirmed purchase or credit (the live incident)', JSON.stringify(issues(paired)));
ok(reading(paired) === reading(control), 'coverage, budget, available cash and the action equal the control exactly',
  reading(paired) + ' vs ' + reading(control));

// The whole recommendation, not only the readings above: with row ids pinned across the two worlds, every field of
// Forecast.recommend's output is identical except the input transaction list it echoes (planOptions / simOptions).
{
  const pin = (row, id) => [row[0], row[1], row[2], row[3], { ...(row[4] || {}), id }];
  const pinnedBase = base.map((row, i) => pin(row, 910001 + i));
  const pinnedReal = pin(real, 910010), pinnedHold = pin(hold, 910011), pinnedRelease = pin(release, 910012);
  const omit = new Set(['id', 'ref', 'refs', 'coverageRef']);
  const canon = v => Array.isArray(v) ? v.map(canon).sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).filter(k => !omit.has(k)).sort().map(k => [k, canon(v[k])])) : v;
  const advice = rows => { const a = JSON.parse(JSON.stringify(run(world(rows)).advice));
    for (const key of ['planOptions', 'simOptions']) if (a[key] && a[key].currentPeriodActuals) delete a[key].currentPeriodActuals.transactions;
    return JSON.stringify(canon(a)); };
  ok(advice([...pinnedBase, pinnedHold, pinnedRelease, pinnedReal]) === advice([...pinnedBase, pinnedReal]),
    'the whole recommendation with a consumed pair equals the recommendation without it (every reader, not a chosen few)');
}

console.log('3. (B) A hold superseded by its posted final: the plan reads as the posted final alone');
// #1711: (B) pairs only the bank's identical original description and an exactly equal amount, posted 0-3 days later.
const described = { payee: 'Invented warehouse', original_name: 'INVENTED WAREHOUSE 4' };
const exactHold = ['card', 38, '2026-09-19', 'purchase', { ...pend, ...described }];
const finalPosted = ['card', 38, '2026-09-20', 'purchase', described];
const superseded = run(world([...base, exactHold, finalPosted]));
const finalOnly = run(world([...base, finalPosted]));
{
  // #1711, the hidden distinct authorization: a 40 hold beside a posted 38 of the same description was taken as the
  // same purchase (within the larger of 20% and $25). It is not provably the same purchase: both count, as the
  // unconsumed hold does in section 4 (80 + 38 + 40 = 158 spent).
  // Amendment 3.8 (one card, one hold): the 105 payment pays back posted purchases and the
  // card's minimum is the same money, not a second claim on it. Posted 80 + 38 = 118 less 105 = 13 still to pay back, plus
  // the pending 40 (a payment never covers a pending purchase) = 53 reserved, and 53 >= the 25 minimum so nothing more
  // is held. Before 3.8 the payment was read as 25 minimum + 80 purchase, leaving 38 + 40 = 78. Hand-figured.
  const distinct = run(world([...base, ['card', 40, '2026-09-19', 'purchase', { ...pend, ...described }], finalPosted]));
  ok(F.pendingHoldReleases(distinct.packet).superseded.length === 0, '#1711: a 40 hold is not superseded by a posted 38');
  ok(distinct.coverage.reservedCash === 53 && distinct.period.householdBudget[0].spent === 158,
    '#1711: both count: 118 posted + 40 pending - 105 paid = 53 reserved, 80 + 38 + 40 = 158 spent',
    JSON.stringify({ reserve: distinct.coverage.reservedCash, spent: distinct.period.householdBudget[0].spent }));
}
ok(superseded.coverage.status === 'ready' && !issues(superseded).some(c => /purpose-unconfirmed/.test(c)), 'coverage is ready',
  JSON.stringify(issues(superseded)));
ok(superseded.advice.currentPeriodAction.currentShortfall === false, 'no current shortfall from a superseded hold');
// The card's provider pending balance still carries the hold until the issuer drops it, so debt-side figures (extra
// debt absorbable) follow that balance, as Dale decided (no change to debt or utilisation). Everything spending-side
// reads as the posted final alone.
ok(reading(superseded) === reading(finalOnly), 'coverage, budget, period actuals, available cash and the action equal the posted final alone',
  reading(superseded) + ' vs ' + reading(finalOnly));

console.log('4. Controls: what is not consumed still counts or withholds as before');
const lone = run(world([...base, hold, real]));
ok(lone.coverage.reservedCash === 78 && lone.period.householdBudget[0].spent === 158,
  'a pending hold with no release still counts and is reserved: 38 + 40 = 78 reserved, 80 + 38 + 40 = 158 spent',
  JSON.stringify({ reserve: lone.coverage.reservedCash, spent: lone.period.householdBudget[0].spent }));
// The unmatched pending credit is neither a hold release nor a ledger-linked refund (#1607).
const unmatchedCredit = ['card', -25, '2026-09-20', 'purchase', { ...pend, category_name: null }];
const unmatched = run(world([...base, hold, real, unmatchedCredit]));
ok(F.pendingHoldReleases(unmatched.packet).legs.size === 0, 'a credit of another amount consumes nothing');
ok(unmatched.period.householdBudget[0].spent === 158, 'the unmatched credit does not remove the pending hold');
ok(unmatched.coverage.reservedCash === null && unmatched.coverage.status === 'unavailable'
  && unmatched.coverage.issues.some(i => i.code === 'coverage-payment-or-credit-purpose-unconfirmed')
  && unmatched.period.fromTodayFunding.availableNow === null,
  'the unresolved pending credit withholds coverage and available cash');
console.log('5. End to end: the served assistant packet on the invented figures input is not fail-closed');
{
  // test/fixtures/figures-inputs/card-hold-release.json is this world (Live.fromObservation(...).data), so the figures
  // review exercises the same path. On b1fbb6c5 (before this fix) all three read unavailable with the live incident's
  // card-coverage reason.
  const Assistant = require('../scripts/assistant-packet');
  const input = require('./fixtures/figures-inputs/card-hold-release.json');
  ok(input.invented === true && input.data.liveOverlay.applied === true
    && F.pendingHoldReleases(input.data.liveOverlay.currentPeriodActuals).pairs.length === 1,
    'the figures input is invented, live-shaped, and holds one consumed hold/release pair');
  const packet = Assistant.buildPacket({ data: input.data, env: {}, now: '2026-09-20T18:00:00Z',
    sourceCheck: { check: null, attemptedAt: '2026-09-20T18:00:00Z' } });
  for (const [label, value] of [['spendable household cash', packet.current.spendableHouseholdCash],
    ['the current-period action', packet.forecast.currentPeriodAction], ['the payday allocation', packet.forecast.paydayAllocation]]) {
    ok(value && value.status === 'ok' && !/card-coverage/.test(String(value.reason || '')), label + ' is available, not withheld on card coverage',
      JSON.stringify(value && { status: value.status, reason: value.reason }));
  }
}

console.log(`pending hold and release across the plan: ${checks} checks passed`);
