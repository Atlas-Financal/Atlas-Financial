'use strict';

const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');
const { withInventedCards } = require('../lib/invented-card-evidence');

const AS_OF = '2026-09-22';
const DUE = '2026-09-23';
const identity = { rules: [], billPaymentPayees: [] };

// The legacy world imports an identity file before taking its injected identity.
// Substitute the invented identity for that import and restore the module cache.
function loadWorld() {
  const key = require.resolve('../../docs/connectivity/transaction-identity.json');
  const aggregate = require.resolve('./card-coverage-aggregate-world');
  const cached = [key, aggregate, require.resolve('./card-backfill-data')].map(id => [id, require.cache[id]]);
  require.cache[key] = { id: key, filename: key, loaded: true, exports: identity };
  try {
    return require(aggregate).world;
  } finally {
    for (const [id, value] of cached) {
      if (value) require.cache[id] = value;
      else delete require.cache[id];
    }
  }
}
const world = loadWorld();

function transfer(account, label, date, amount) {
  const descriptor = 'AB123 TFR-TO C/C';
  return [
    ['bills', amount, date, 'cash', { payee: descriptor, original_name: descriptor, notes: 'card payment: ' + label }],
    [account, -amount, date, 'credit', { original_name: 'PAYMENT - THANK YOU' }]
  ];
}

function observeStatement(cutoff, extraRows = [], edit) {
  const input = world([
    ...transfer('card', 'Travel Visa', '2026-09-19', 17),
    ...transfer('card', 'Travel Visa', '2026-09-21', 16),
    ...transfer('card2', 'TD Cash Back Visa', '2026-09-20', 9),
    ...extraRows
  ], { identity, twoCards: true, asOf: AS_OF, minimumDate: DUE, edit(example) {
    const { plan } = example.data;
    const first = plan.obligations[0];
    first.amount = 24;
    plan.obligations.push({ ...first, id: 'control', debtId: 'cashback', amount: 19 });
    first.statementOccurrences = [{ scheduledDate: DUE, dueDate: DUE, minimum: 24,
      currency: 'cad', confidence: 'confirmed', ...(cutoff ? { paymentsReflectedThrough: cutoff } : {}) }];
    example.data.debts[1].id = 'cashback';
    example.data.debts[1].balance = 100;
    example.data.debts = withInventedCards(AS_OF, example.data.debts);
    example.accountMap.mappings.find(row => row.providerAccountId === '3005').canonical.id = 'cashback';
    example.payload.accounts[4].balance = 91;
    for (const account of example.payload.accounts) account.last_fetch = AS_OF + 'T17:00:00Z';
    if (edit) edit(example);
  } });
  const { data } = Live.fromObservation(input);
  if (data?.liveOverlay?.applied !== true) throw Error('Invented ledger did not reach Forecast');
  return data;
}

function activeView(data) {
  return Forecast.recommend(data.plan, AS_OF, Forecast.budgetRecommendInputs(data)).payPeriodViews.find(view => view.role === 'active');
}

module.exports = { observeStatement, activeView };
