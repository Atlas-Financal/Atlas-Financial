'use strict';

// #2214 (#1862 follow-up). One payment never settles two statement cycles'
// minimums. One invented card, two adjacent statement cycles (September 20
// and October 20), a $20.00 minimum each. One confirmed $20.00 payment for
// September, with the issuer's September receipt, settles September only:
// the October minimum stays due, and the October period still counts it.
// A second payment with no receipt of its own stays unconfirmed. A payment
// with no confirmation settles nothing. The same bank debit named for both
// cycles settles the first only and is a disagreement for the second.
// Invented card-coverage world, through Live.fromObservation and
// Forecast.recommend; every expected figure below is hand arithmetic on
// those inputs (opening 500.00, income 1,000.00, groceries hold 150.00):
//   surplus 1,000 - 20 - 150 = 830.00 while a cycle's minimum is still due.
// No product change: current main already satisfies this (VERIFY).
// No household data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const { spawnSync } = require('node:child_process');

const GUARD = '        if (used.has(record.debitId)) {';
// Child mode (below): patch the module before anything loads it.
if (process.argv[2] === '--mutated' && require.main === module) {
  const original = Module._extensions['.js'];
  Module._extensions['.js'] = (module, filename) => {
    if (!filename.endsWith('forecast.js')) return original(module, filename);
    const source = fs.readFileSync(filename, 'utf8');
    if (!source.includes(GUARD)) { console.log('GUARD NOT FOUND'); process.exit(2); }
    return module._compile(source.replace(GUARD, '        if (false) {'), filename);
  };
}

const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');

const MINIMUM = 20;
const INCOME = 1000;
const HOLD = 150;
const SURPLUS_WITH_MINIMUM_DUE = INCOME - MINIMUM - HOLD;
const STATEMENTS = [
  { scheduledDate: '2026-09-20', dueDate: '2026-09-21', minimum: MINIMUM, currency: 'cad', confidence: 'confirmed' },
  { scheduledDate: '2026-10-20', dueDate: '2026-10-21', minimum: MINIMUM, currency: 'cad', confidence: 'confirmed' },
];
const payment = (scheduledDate, debitId, postedOn) => ({
  scheduledDate, confirmed: true, intent: 'minimum', debitId,
  postedOn, amount: MINIMUM, currency: 'cad', fundingAccountId: 'chequing-a', pending: false,
  cashIncludedAsOf: postedOn,
});
const SEP = payment('2026-09-20', 'invented-sep-debit', '2026-09-19');
const OCT = payment('2026-10-20', 'invented-oct-debit', '2026-10-19');
const SEP_RECEIPT = [{ id: 'travel', date: '2026-09-21', effectiveAsOf: '2026-09-19' }];

function loadWorld() {
  const registry = require.resolve('../../docs/connectivity/transaction-identity.json');
  const aggregate = require.resolve('../fixtures/card-coverage-aggregate-world');
  const modules = [registry, require.resolve('../fixtures/card-backfill-data'), aggregate];
  const previous = modules.map(id => [id, require.cache[id]]);
  require.cache[registry] = { id: registry, loaded: true, exports: { rules: [], billPaymentPayees: [] } };
  try { return require(aggregate).world; }
  finally {
    for (const [id, entry] of previous) {
      if (entry) require.cache[id] = entry;
      else delete require.cache[id];
    }
  }
}

function read(world, { sent, represented, asOf }) {
  const input = world([], { asOf, identity: { rules: [], billPaymentPayees: [] }, edit(candidate) {
    const ob = candidate.data.plan.obligations[0];
    ob.frequency = 'monthly'; ob.day = 20; ob.firstDue = '2026-09-20'; ob.amount = MINIMUM;
    ob.statementOccurrences = STATEMENTS;
    if (sent) ob.sentPayments = sent;
    if (represented) candidate.data.plan.opening.representedEvents = represented;
    for (const account of candidate.payload.accounts) {
      account.last_fetch = candidate.asOf + 'T17:00:00Z';
      account.plaid_last_successful_update = candidate.asOf + 'T17:00:00Z';
    }
  } });
  const { data } = Live.fromObservation(input);
  const advice = Forecast.recommend(data.plan, input.asOf, Forecast.budgetRecommendInputs(data));
  const active = advice.payPeriodViews.find(row => row.role === 'active');
  const october = advice.payPeriodViews.find(row => row.start === '2026-10-16');
  return {
    payments: advice.cardMinimumPayments,
    sepBill: (active.bills || []).find(row => row.id === 'travel'),
    octBill: (october.bills || []).find(row => row.id === 'travel'),
    octSurplus: october.balanceAfterDeductions,
  };
}

async function proveOnePaymentTwoCycles() {
  const world = loadWorld();

  // 0. Baseline: nothing paid, both cycles due, each period still counts its minimum.
  const base = read(world, { asOf: '2026-09-25' });
  assert.deepEqual([base.sepBill.status, base.sepBill.remaining, base.sepBill.planned],
    ['still due', MINIMUM, MINIMUM], 'baseline: the September minimum is due');
  assert.deepEqual([base.octBill.status, base.octBill.remaining, base.octBill.planned],
    ['still due', MINIMUM, MINIMUM], 'baseline: the October minimum is due');
  assert.equal(base.octSurplus, SURPLUS_WITH_MINIMUM_DUE,
    'baseline: October surplus is 1,000 - 20 - 150 = 830');

  // 1. Adjacent-cycle: one confirmed September payment with the September
  // receipt settles September only.
  const paid = read(world, { asOf: '2026-09-25', sent: [SEP], represented: SEP_RECEIPT });
  assert.equal(paid.payments.status, 'ready');
  assert.equal(paid.payments.payments.length, 1, 'one payment settles exactly one cycle');
  assert.deepEqual(
    [paid.payments.payments[0].occurrenceKey, paid.payments.payments[0].issuerMinimumStatus,
      paid.payments.payments[0].cashPaid, paid.payments.payments[0].additionalCashRequired],
    ['travel@2026-09-20', 'satisfied', MINIMUM, 0],
    'the September payment satisfies the September occurrence only');
  assert.deepEqual([paid.sepBill.status, paid.sepBill.remaining],
    ['PAID', 0], 'September is paid');
  assert.deepEqual([paid.octBill.status, paid.octBill.remaining, paid.octBill.planned],
    ['still due', MINIMUM, MINIMUM], 'the same payment does not settle October');
  assert.equal(paid.octSurplus, SURPLUS_WITH_MINIMUM_DUE,
    'October still counts its minimum: surplus 830, not 850');

  // 2. One receipt, two payments: the October payment has no receipt of its
  // own, so it stays unconfirmed even though September is satisfied.
  const two = read(world, {
    asOf: '2026-10-25', sent: [SEP, OCT], represented: SEP_RECEIPT,
  });
  assert.deepEqual(two.payments.payments.map(row => [row.occurrenceKey, row.issuerMinimumStatus]),
    [['travel@2026-09-20', 'satisfied'], ['travel@2026-10-20', 'unconfirmed']],
    'one issuer receipt satisfies one occurrence; the other payment stays unconfirmed');
  assert.equal(two.payments.issues.includes('issuer-minimum-satisfaction-unconfirmed'), true);
  assert.equal(two.octBill.issuerMinimumStatus, 'unconfirmed',
    'the October bill is not satisfied by the September receipt');
  assert.equal(two.octBill.remaining, null,
    'no remaining figure is published for an unconfirmed October payment');

  // 3. Missing-confirmation: the same September payment with no confirmation
  // settles nothing; both cycles stay due and no surplus is published.
  const unconfirmed = read(world, {
    asOf: '2026-09-25', sent: [{ ...SEP, confirmed: false }],
  });
  assert.deepEqual(unconfirmed.payments.payments, [],
    'an unconfirmed payment settles no cycle');
  assert.equal(unconfirmed.payments.issues.includes('sent-payment-evidence-unconfirmed'), true);
  assert.deepEqual([unconfirmed.sepBill.status, unconfirmed.sepBill.remaining],
    ['still due', MINIMUM], 'September stays due without confirmation');
  assert.deepEqual([unconfirmed.octBill.status, unconfirmed.octBill.remaining],
    ['still due', MINIMUM], 'October stays due without confirmation');
  assert.equal(unconfirmed.octSurplus, null,
    'unknown cash withholds the surplus instead of publishing a figure');

  // 4. The same bank debit named for both cycles settles the first only:
  // the second allocation is a disagreement, October stays due.
  const reused = read(world, {
    asOf: '2026-09-25',
    sent: [SEP, { ...SEP, scheduledDate: '2026-10-20' }],
    represented: SEP_RECEIPT,
  });
  assert.equal(reused.payments.payments.length, 1,
    'one debit is one payment, however many cycles name it');
  assert.equal(reused.payments.payments[0].occurrenceKey, 'travel@2026-09-20');
  assert.equal(reused.payments.issues.includes('sent-payment-allocated-more-than-once'), true);
  assert.deepEqual([reused.octBill.status, reused.octBill.remaining],
    ['still due', MINIMUM], 'the reused debit does not settle October');
  assert.equal(reused.octSurplus, null,
    'the disagreement withholds the surplus instead of publishing a figure');
}

module.exports = { proveOnePaymentTwoCycles };

// Mutation check: with the one-debit-one-allocation guard removed, the same
// debit named for both cycles must settle October too, so this proof fails.
// Run in a child process so the mutated module never reaches this one.
async function proveOnePaymentTwoCyclesMutationCaught() {
  const child = spawnSync(process.execPath, [__filename, '--mutated'], { encoding: 'utf8', timeout: 120000 });
  assert.equal(child.status, 0, 'the mutant must be caught: ' + child.stdout + child.stderr);
  assert.match(child.stdout, /MUTANT CAUGHT/);
}

if (process.argv[2] === '--mutated' && require.main === module) {
  proveOnePaymentTwoCycles().then(
    () => { console.log('MUTANT SURVIVED'); process.exit(1); },
    error => { console.log('MUTANT CAUGHT: ' + String(error.message).split('\n')[0]); process.exit(0); });
}

if (require.main === module && process.argv[2] !== '--mutated') {
  proveOnePaymentTwoCycles()
    .then(() => proveOnePaymentTwoCyclesMutationCaught())
    .then(
      () => console.log('PASS #2214 one payment never settles two statement cycles\' minimums'),
      error => { console.error(error); process.exit(1); });
}
