'use strict';

// Shared invented observation fixture. Keep page and browser entry points in the consuming tests.
const assert = require('node:assert/strict');
const F = require('../../public/forecast');
const Memory = require('../../scripts/server-observation-memory');
const { nativeRefundGroup } = require('./savings-refund-posting');
const { build } = require('./habits');
const { date, world, providerId } = require('./household');
const { observation } = require('./replay');

const SEED = 37;
const CHARGE = 2899;
const context = 'invented-savings-household';
const ITEM = 'commitment:loom';

function cardPurchase() {
  const event = build(SEED, 'savings-covered', 1);
  const [purchase] = event.purchases;
  assert.equal(purchase.versions[0].cents, CHARGE);
  for (const row of event.rows) {
    if (purchase.ids.includes(row.id)) row.tags = [72102];
    if (row.key === 'pool') row.payee = 'QQ129 TFR-TO C/C';
  }
  event.onlyItemOnCard = true;
  return event;
}

async function update(memory, event, day, openingCents, historyDays = 120, editInput) {
  const input = world(SEED, day, [event]);
  for (const goal of input.data.plan.commitments) goal.sinkingFund = true;
  input.accountMap.savingsLinks.links.find(link => link.goalRef.id === 'loom').effectiveFrom = date(-40);
  input.historyDays = historyDays;
  if (event.onlyItemOnCard) {
    // Control: the qualified Savings payment covers only the item purchase,
    // not the simulator's earlier ordinary purchase on the same card.
    const id = providerId('card');
    input.payload.transactions = input.payload.transactions.filter(row => row.id !== 415000 || row.plaid_account_id !== id);
    const card = input.payload.plaid_accounts.find(row => row.id === id);
    card.balance = (Number(card.balance) - 2.11).toFixed(2);
  }
  if (event.refundGroup) {
    const members = event.refundGroup.map(id => input.payload.transactions.find(row => row.id === id));
    if (members.every(Boolean)) input.payload.transactions.push(nativeRefundGroup(members));
  }
  const withdrawn = event.entries.filter(entry => entry.key === 'pool' && entry.day <= day)
    .reduce((sum, entry) => sum + entry.cents, 0);
  const stock = (openingCents - withdrawn) / 100;
  input.payload.plaid_accounts.find(row => row.id === providerId('pool')).balance = stock.toFixed(2);
  input.payload.plaid_accounts.find(row => row.id === providerId('reserve')).balance = '0.00';
  for (const row of input.data.plan.savingsPoolObservation.accounts) row.value = row.accountId === 'savings' ? stock : 0;
  input.data.plan.startingCash.breakdown.find(row => row.id === 'savings').value = openingCents / 100;
  if (editInput) editInput(input);
  const { data, qualified, payload } = await observation(SEED, day, [event], undefined, input);
  assert.ok(qualified, 'the invented reading qualifies');
  const advice = F.recommend(data.plan, F.budgetAsOf(data), F.budgetRecommendInputs(data));
  const display = F.savingsLinkTarget.taggedDisplay(data, advice);
  const checkedAt = payload.fetchedAt;
  memory.observeBudget(context);
  memory.publish(context, { schema: Memory.SCHEMA, payload }, {
    context, householdAccountId: context, lastBudgetAccountId: context, credentialSource: 'env', checkedAt, data,
  }, undefined, F.cardActivityForDisplay(data, advice), display);
  return memory.withLastKnownSavingsDisplay(context, context, checkedAt, data, display);
}

module.exports = { update, cardPurchase, SEED, CHARGE, ITEM };
