'use strict';

// Owner decision (Dale, 2026-11-17): when Forecast's paydayAllocation reports an obligations or essentials shortfall,
// the Budget page flags it with a marker on the Today card's closed face ("Payday shortfall reported"), and when the
// card's own from-today funding is not ready it shows one neutral line instead ("Payday check unavailable"). Marker
// only: it prints no amount and computes nothing.
//
// C1 S7 deleted the old page and its Today card, which was the only place either marker was drawn. The Stack page
// draws neither marker (no "Payday shortfall reported" or "Payday check unavailable" text exists in public/stack-*.js);
// that gap is reported to the lead and is NOT asserted here either way. What remains of this suite is the Forecast side
// that the marker read, which still publishes the verdict, on an invented household with hand-computed expectations:
//
//   1. paydayAllocation reports the obligations shortfall and the essentials shortfall: always a finite number, never
//      negative, equal to the independently computed unmet need (bills 200 + 150 + 25, household needs 250) for every
//      cash level, and zero when cash covers the need;
//   2. the period's fromTodayFunding says whether that cash picture is ready: 'ready' with nothing short, 'funding-gap'
//      with the operating shortfall (required operating cash 725 less cash, when positive), or 'unavailable' with trust 'unavailable'
//      and no contribution when the evidence is not usable, while the allocation still reports its shortfalls
//      (the case the "Payday check unavailable" line existed for);
//   3. the Stack's from-today evidence (public/stack-saved-close.js calendarFromTodayEvidenceHtml) reads that verdict:
//      it prints the operating shortfall only for a known funding picture, and nothing about a shortfall amount for an
//      unavailable one;
//   4. publishing is read-only and repeatable: the inputs are not mutated and identical inputs publish identical output.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const F = require('../public/forecast');
const fixture = require('./fixtures/budget-funding-data');
const coverage = require('./fixtures/card-coverage-opening');
const { loadStackPage } = require('./lib/budget-page-harness');

const AS_OF = '2026-08-20';
let checks = 0;
const ok = (value, why) => { assert.ok(value, why); checks++; };
const eq = (a, b, why) => { assert.equal(a, b, why); checks++; };

// Invented household: bills still due this period 200 + 150, a required card payment of 25, household needs 250, a cash
// floor of 50 and 50 of card purchases kept in Bills: required operating cash 725. Only the opening cash changes.
const BILLS = 200 + 150 + 25, HOUSEHOLD = 250, REQUIRED_OPERATING = 725;
function state(cash) {
  const data = fixture();
  data.plan.cardPurchaseCoverage = coverage('2026-08-14');
  data.meta.asOf = data.plan.opening.asOf = AS_OF;
  data.plan.opening.priorAsOf = '2026-08-13';
  data.plan.startingCash.breakdown[0].value = cash;
  data.plan.defaults.targetBuffer = 50;
  data.plan.bills.push({ id: 'still-due', label: 'Still due', frequency: 'once',
    date: '2026-08-25', amount: 150, confidence: 'confirmed' });
  data.plan.obligations.push({ id: 'minimum', label: 'Required card payment',
    debtId: 'travelvisa', effect: 'payment', frequency: 'once', date: '2026-08-25',
    amount: 25, confidence: 'confirmed' });
  data.debts = [{ id: 'travelvisa', structure: 'Revolving', balance: 400,
    pending: 50, rate: 20, limit: 1000 }];
  const packet = { schema: 'atlas-current-period-actuals/v1', observationAsOf: AS_OF,
    coverageStart: '2026-08-14', coverageThrough: AS_OF,
    transactionCoverage: 'complete', pendingCoverage: 'complete', transactions: [
      { id: 'synthetic-groceries', date: '2026-08-19', amount: 50, account: 'travelvisa',
        accountRole: 'revolving-credit', categoryLabel: 'Groceries', displayedPayee: 'Synthetic grocer', pending: true },
      { id: 'synthetic-payroll', date: '2026-08-14', amount: -1000, account: 'chequing-a',
        accountRole: 'household-cash', categoryLabel: 'Income', kindHint: 'income', pending: false },
    ] };
  return { data, packet };
}
const run = s => F.recommend(s.data.plan, AS_OF,
  { debts: s.data.debts, currentPeriodActuals: coverage.packet(s.packet) });
const currentOf = advice => advice.payPeriodViews.find(p => p.timelineRole === 'current');

(async () => {
  // 1 and 2. Every cash level, against the hand-computed expectation.
  const published = new Map();
  for (const cash of [1500, 1000, 800, 725, 500, 375, 300, 100, 0]) {
    const s = state(cash), before = JSON.stringify(s);
    const advice = run(s), alloc = advice.paydayAllocation, funding = currentOf(advice).fromTodayFunding;
    published.set(cash, { advice, funding });
    const why = 'cash ' + cash + ': ';
    eq(alloc.obligations.wanted, BILLS, why + 'bills and required minimums wanted are the hand-added 375');
    eq(alloc.essentials.wanted, HOUSEHOLD, why + 'household needs wanted are 250');
    const expectedBills = Math.max(0, BILLS - cash);
    const expectedHousehold = HOUSEHOLD - Math.min(HOUSEHOLD, Math.max(0, cash - BILLS));
    eq(alloc.obligations.shortfall, expectedBills, why + 'obligations shortfall is the unmet bills');
    eq(alloc.essentials.shortfall, expectedHousehold, why + 'essentials shortfall is the unmet household needs');
    for (const key of ['obligations', 'essentials']) {
      ok(Number.isFinite(alloc[key].shortfall) && alloc[key].shortfall >= 0, why + key + ' shortfall is a finite number, never negative');
    }
    eq(funding.basis, 'Budget-from-today', why + 'the from-today funding row is the Budget-from-today basis');
    if (cash === 0) {
      // Evidence not usable: not ready, no contribution, and the allocation still reports its shortfalls.
      eq(funding.status, 'unavailable', why + 'funding is unavailable');
      eq(funding.trust, 'unavailable', why + 'with trust unavailable');
      eq(funding.contribution, null, why + 'and no contribution');
      ok(alloc.obligations.shortfall > 0 && alloc.essentials.shortfall > 0,
        why + 'a shortfall is still reported on a card that is not ready (the neutral-line case)');
    } else if (cash >= 1000) {
      // Cash covers the operating need and the invented savings requirement: nothing is short.
      eq(funding.status, 'ready', why + 'funding is ready');
      eq(funding.operatingShortfall, 0, why + 'with no operating shortfall');
      ok(['calculated', 'estimated'].includes(funding.trust) && Number.isFinite(funding.contribution), why + 'trusted, with a numeric contribution');
      eq(alloc.obligations.shortfall + alloc.essentials.shortfall, 0, why + 'no shortfall is reported when cash covers the need');
    } else {
      eq(funding.status, 'funding-gap', why + 'funding is a gap');
      eq(funding.operatingShortfall, Math.max(0, REQUIRED_OPERATING - cash),
        why + 'the operating shortfall is required operating cash less cash, never negative');
      ok(['calculated', 'estimated'].includes(funding.trust) && Number.isFinite(funding.contribution), why + 'trusted, with a numeric contribution');
    }
    eq(JSON.stringify(s), before, why + 'publishing does not mutate its inputs');
    assert.deepEqual(run(s), advice, why + 'identical inputs publish identical output'); checks++;
  }
  // Both buckets short at once is one published verdict with two numbers: 100 cash leaves 275 of bills and 250 of needs.
  const both = published.get(100).advice.paydayAllocation;
  ok(both.obligations.shortfall > 0 && both.essentials.shortfall > 0, 'both buckets can be short at once');

  // 3. The Stack's from-today evidence reads that verdict.
  const page = await loadStackPage({ data: { meta: { asOf: AS_OF }, plan: state(300).data.plan, debts: [] } });
  const evidence = vm.runInContext('calendarFromTodayEvidenceHtml', page.sandbox);
  const text = (cash) => {
    const s = state(cash);
    return evidence(currentOf(run(s)), s.data.plan).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  };
  const short = /Current cash is \$([\d,]+\.\d\d) short of remaining operating needs\./;
  const shortMatch = text(300).match(short);
  ok(shortMatch && shortMatch[1] === '425.00', 'a funding gap prints Forecast\'s operating shortfall (725 less 300 cash)');
  ok(!short.test(text(1000)), 'a ready picture with nothing short prints no shortfall statement');
  const unavailable = text(0);
  ok(!short.test(unavailable) && /Proposal unavailable/.test(unavailable) && !/\$\d/.test(unavailable),
    'an unavailable picture prints no shortfall statement and no amount');

  console.log('PASS Forecast publishes the payday shortfall verdict (obligations and essentials shortfalls, funding ready / gap / unavailable) and the Stack evidence reads it: ' + checks + ' checks');
})().catch(error => { console.error(error); process.exit(1); });
