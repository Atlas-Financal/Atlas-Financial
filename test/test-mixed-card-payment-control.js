'use strict';

// #1982 batch 14: a noted posted payment remains assigned when another
// posted payment and its issuer receipt arrive on the same card.
const assert = require('node:assert/strict');
const { account, world } = require('./ledger-simulator/household');
const { observation } = require('./ledger-simulator/replay');
const { loadStackPage } = require('./lib/budget-page-harness');
const amount = 2731;
const noted = { id: 772901, key: 'bills', when: 2, sync: 2, cents: amount,
  label: 'Payment, Transfer', payee: 'AB123 TFR-TO C/C', notes: 'card payment: Travel Visa' };
const second = { id: 772902, key: 'bills', when: 5, sync: 5, cents: amount,
  label: 'Payment, Transfer', payee: 'CD456 TFR-TO C/C' };
const receipt = { id: 772903, key: 'card', when: 5, sync: 5, cents: -amount,
  label: 'Credit Card Payment', payee: 'CD456 TFR-FR C/C' };

async function read(rows) {
  const day = 5, seed = 73;
  const entries = rows.filter(row => !row.pending).map(({ id, key, cents, when }) => ({ id, key, cents, day: when }));
  const events = [{ start: 2, rows, entries }];
  const input = world(seed, day, events);
  input.data.plan.obligations.find(row => row.id === 'sim-card-minimum').amount = amount / 100;
  const { data, qualified } = await observation(seed, day, events, undefined, input);
  assert.ok(qualified, 'invented ledger qualifies');
  const page = await loadStackPage({ data, periods: { monthly: [] } });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(item => item.role === 'active');
  const bill = view.bills.find(item => item.id === 'sim-card-minimum');
  const card = view.stackSummary.credit.lines.find(item => item.id === account.card);
  return { paid: card.paidBack.amount, covered: card.minimumCovered.value, remaining: bill.remaining };
}

async function main() {
  const noteOnly = await read([noted]);
  const pairOnly = await read([second, receipt]);
  const both = await read([noted, second, receipt]);
  for (const [label, result] of [['noted payment', noteOnly], ['separate pair', pairOnly]]) {
    assert.equal(result.paid, amount / 100, label + ' counts once');
    assert.equal(result.covered, true, label + ' covers the minimum');
    assert.equal(result.remaining, 0, label + ' releases the Bills minimum');
  }
  assert.equal(both.paid, amount * 2 / 100, 'both independent payments count once in Credit');
  assert.equal(both.covered, true, 'Credit marks the minimum covered');
  assert.equal(both.remaining, 0, 'Bills must not restore the minimum when both payments exist');
  console.log('Mixed-payment Stack control passed');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
