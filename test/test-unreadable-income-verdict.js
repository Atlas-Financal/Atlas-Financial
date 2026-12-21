'use strict';
// #1724, the unreadable-income path. When Forecast cannot read an income
// amount (the stream's own amount, or a household override that is not a real
// number), the cash walk is unknown and Forecast says the plan verdicts that
// depend on it are unknown. Before this fix the plan still published
// mode "infeasible", an infeasible record named "protected principal" with no
// amount, and the page printed INFEASIBLE. Now the mode and the infeasible
// record are unknown and weeklyReason carries the published reason, as #1787
// does for the pending twin. Readable income keeps its verdict, and a real
// shortage on readable income stays infeasible with its amount.
// Engine path: the invented observation -> the real live plan -> Forecast.recommend.
// The simulator case unreadable-income-verdict covers the page and the packet.
// Invented household only.
// `node test/test-unreadable-income-verdict.js`
const { recommendWithInventedCards } = require('./lib/invented-card-evidence');
const assert = require('node:assert/strict');
const Forecast = require('../public/forecast');
const Live = require('../scripts/live-plan');

function loadInventedWorld() {
  const registry = require.resolve('../docs/connectivity/transaction-identity.json');
  const aggregate = require.resolve('./fixtures/card-coverage-aggregate-world');
  const modules = [registry, require.resolve('./fixtures/card-backfill-data'), aggregate];
  const previous = modules.map(id => [id, require.cache[id]]);
  require.cache[registry] = { id: registry, loaded: true, exports: { rules: [], billPaymentPayees: [] } };
  try { return require(aggregate).world; } finally {
    for (const [id, entry] of previous) {
      if (entry) require.cache[id] = entry;
      else delete require.cache[id];
    }
  }
}
const world = loadInventedWorld();

let checks = 0;
const eq = (actual, expected, label) => { assert.deepStrictEqual(actual, expected, label); checks++; console.log('  PASS  ' + label); };

function advise({ income, override, lateCost = false, billsBalance = 500 } = {}) {
  const identity = { rules: [], billPaymentPayees: [] };
  const input = world([], { identity, edit(c) {
    c.payload.accounts[0].balance = billsBalance;
    for (const account of c.payload.accounts) account.last_fetch = c.asOf + 'T17:00:00Z';
    if (income !== undefined) for (const stream of c.data.plan.income) stream.amount = income;
    if (lateCost) {
      c.data.plan.defaults.targetBuffer = 20;
      c.data.plan.bills = [{ id: 'invented-cost', label: 'Invented cost', amount: 5000,
        frequency: 'once', date: '2026-11-15', confidence: 'confirmed', payingAccount: 'chequing-a' }];
    }
  } });
  const { data } = Live.fromObservation(input);
  const opts = Forecast.budgetRecommendInputs(data, { periods: [], settlementEvidence: null });
  if (override !== undefined) opts.incomeOverrides = { [data.plan.income[0].id]: override };
  return recommendWithInventedCards(Forecast, data.plan, input.asOf, opts);
}
const verdict = a => [a.mode, a.holds, a.infeasible, a.weekly];

console.log('1. Controls: readable income');
const readable = advise();
eq([readable.mode, readable.holds, readable.infeasible], ['normal', true, null], 'readable income: the plan holds');
const short = advise({ lateCost: true, billsBalance: 100 });
eq([short.mode, short.holds, short.weekly], ['infeasible', false, 0], 'a real shortage is still infeasible');
eq(short.infeasible.shortfall > 0, true, 'and keeps its amount');

console.log('2. The stream\'s own amount is unreadable');
const amount = advise({ income: 'invented-unreadable' });
eq(amount.scheduledAmounts.status, 'unavailable', 'Forecast cannot read the amount');
eq(verdict(amount), [null, null, null, null], 'no mode, holds, infeasible record or weekly figure');
eq(amount.weeklyReason, amount.scheduledAmounts.reason, 'the reason says why');
eq(JSON.stringify(amount).includes('protected principal'), false, 'nothing names "protected principal"');

console.log('3. A household income override is not a real number, beside a large later cost');
// On main this published "infeasible" with a shortfall walked as if the income were zero.
const overridden = advise({ override: 'invented-unreadable', lateCost: true, billsBalance: 100 });
eq(overridden.scheduledAmounts.reason.startsWith('An income override is not a real number'), true, 'the override reason is published');
eq(verdict(overridden), [null, null, null, null], 'no infeasible verdict or zero-income shortfall');
eq(overridden.weeklyReason, overridden.scheduledAmounts.reason, 'and the same reason');

console.log('4. The stream\'s own amount is unreadable, beside a large later cost');
const both = advise({ income: 'invented-unreadable', lateCost: true, billsBalance: 100 });
eq(verdict(both), [null, null, null, null], 'the shortage depends on the unknown income, so it is unknown too');

console.log(`\n${checks} checks passed`);
