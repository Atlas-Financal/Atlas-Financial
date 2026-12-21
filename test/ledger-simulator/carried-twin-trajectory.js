'use strict';

const assert = require('node:assert/strict');
const Live = require('../../scripts/live-plan');

// The boundary of the carried-twin card coverage exemption (the engine reads; the packet no longer carries a trajectory) (#1846; owner decision on #821). Card coverage that is
// unavailable withholds the assistant packet's trajectory. Under the TL "both count" ruling (lane A; amendment 3.3
// dispositions: unlinked look-alikes stay separate) an unlinked purchase twin on the invented Travel card is two known
// purchases: its pending is known, nothing is carried, and it is no coverage problem, with a second pair, a card credit
// of unconfirmed source, a moved posted balance, an unknown opening pending, a second card or a low Bills balance beside
// it (HANDA1 3b). The ambiguity that still withholds is the card PAYMENT-credit twin (Reproduction A) and the cross-card
// pair (Reproduction B), unchanged below. Invented world only.
const pending = { is_pending: true, status: 'pending' };
const aggregate = require.resolve('../fixtures/card-coverage-aggregate-world');

function loadInventedWorld() {
  const registry = require.resolve('../../docs/connectivity/transaction-identity.json');
  const modules = [registry, require.resolve('../fixtures/card-backfill-data'), aggregate];
  const previous = modules.map(id => [id, require.cache[id]]);
  require.cache[registry] = { id: registry, loaded: true, exports: { rules: [], billPaymentPayees: [] } };
  try {
    return require(aggregate).world;
  } finally {
    for (const [id, entry] of previous) {
      if (entry) require.cache[id] = entry;
      else delete require.cache[id];
    }
  }
}
const world = loadInventedWorld();

// rows: card rows; openingPendingUnknown: the dated opening itself did not know the card's pending; postedSum: their posted total; openingOffset: how far the opening's posted balance is from the live one.
// worldOpts and edit shape the other worlds (a second card, a grouped payment).
function read(rows, postedSum, openingOffset, openingPendingUnknown, worldOpts, edit) {
  const input = world(rows, { identity: { rules: [], billPaymentPayees: [] }, ...worldOpts, edit(c) {
    c.payload.accounts[3].balance = 400 + postedSum;
    for (const account of c.payload.accounts) account.last_fetch = c.asOf + 'T17:00:00Z';
    const opening = c.data.debts.find(d => d.id === 'travelvisa');
    opening.balance = 400 + postedSum + openingOffset;
    if (openingPendingUnknown) opening.pendingUnknown = true;
    if (edit) edit(c);
  } });
  const { data } = Live.fromObservation(input);
  assert.equal(data.liveOverlay.applied, true);
  const card = data.debts.find(d => d.id === 'travelvisa');
  return { card, data, issues: coverageIssues(data) };
}

function coverageIssues(data) {
  const Forecast = require('../../public/forecast');
  const advice = Forecast.recommend(data.plan, Forecast.budgetAsOf(data), Forecast.budgetRecommendInputs(data));
  return { status: advice.cardPurchaseCoverage.status, codes: (advice.cardPurchaseCoverage.issues || []).map(row => row.code) };
}

function proveCarriedTwinTrajectory() {
  const purchase = (amount, extra) => ['card', amount, null, 'purchase', extra];
  const twin = [purchase(60), purchase(60, pending)];

  // TL ruling "both count": an unlinked purchase twin is two known purchases. No coverage problem, nothing carried.
  const carried = read(twin, 60, 0);
  assert.equal(carried.card.pendingUnknown, false, 'both count: the unlinked purchase twin is known');
  assert.equal(carried.card.pendingCarriedAsOf, undefined, 'nothing is carried');
  assert.deepEqual(carried.issues, { status: 'ready', codes: [] }, 'the twin no longer withholds card coverage');

  const second = read([...twin, purchase(45), purchase(45, pending)], 105, 0);
  assert.equal(second.card.pendingUnknown, false);
  assert.deepEqual(second.issues, { status: 'ready', codes: [] }, 'two unlinked pairs: four known purchases');

  // A card credit whose payment source is unconfirmed stays an estimate basis; it releases nothing.
  const credit = read([...twin, ['card', -25, null, 'credit']], 35, 0);
  assert.equal(credit.card.pendingUnknown, false);
  assert.deepEqual(credit.issues, { status: 'ready', codes: [] });

  const moved = read(twin, 60, -60);
  assert.equal(moved.card.pendingUnknown, false);
  assert.equal(moved.card.pendingCarriedAsOf, undefined, 'posted moved: nothing carries');

  const unknownOpening = read(twin, 60, 0, true);
  assert.equal(unknownOpening.card.pendingUnknown, false);
  assert.equal(unknownOpening.card.pendingCarriedAsOf, undefined, 'an unknown opening pending carries nothing');
  assert.equal(unknownOpening.issues.status, 'ready');

  // Reproduction A (Carbon, #1846): the ambiguity is a grouped card PAYMENT credit beside an unlinked pending
  // payment credit, not a purchase. Both withheld rows are card credits. Exempting it would count the 25
  // minimum twice, so the trajectory stays withheld.
  const payment = { parent_id: 777 };
  const paymentTwin = read([['bills', 25, null, 'cash', payment], ['card', -25, null, 'credit', payment],
    ['card', -25, null, 'credit', pending]], 0, 0, false, undefined, c => {
    c.payload.accounts[3].balance = 375;
    c.data.debts.find(d => d.id === 'travelvisa').balance = 375;
  });
  assert.equal(paymentTwin.card.pendingUnknown, true);
  assert.ok(paymentTwin.card.pendingCarriedAsOf, 'the card pending is carried, so only the structure can tell it apart');
  assert.deepEqual(paymentTwin.issues, { status: 'unavailable', codes: ['coverage-replacement-ambiguous', 'coverage-replacement-ambiguous'] },
    'two ambiguous rows, both card payment credits');

  // Reproduction B (Carbon, #1846): the pending purchase on one card is settled by a posted purchase on a second
  // card, so the ambiguity crosses cards, and that second card's posted balance moved since the opening.
  const cross = read([['card', 200, null, 'purchase', { is_pending: true, status: 'pending', plaid_metadata: '{"transaction_id":"plaid-p1"}' }],
    ['card2', 200, null, 'purchase', { pending_transaction_id: 'plaid-p1' }]], 0, 0, false,
  { twoCards: true, windowStart: '2026-09-04' }, c => {
    c.payload.accounts[3].balance = 400;
    c.data.debts.find(d => d.id === 'travelvisa').balance = 400;
  });
  assert.equal(cross.card.pendingUnknown, true);
  assert.ok(cross.card.pendingCarriedAsOf, 'the first card pending is carried');
  const secondCard = cross.data.debts.find(d => d.id === 'mbna');
  assert.notEqual(secondCard.pendingUnknown, true, 'the second card pending is known');
  assert.equal(secondCard.balance, 200, 'the second card posted balance moved since the opening (0 to 200)');
  assert.ok(cross.data.liveOverlay.overlays.some(row => row.locator === 'debts:mbna' && row.field === 'balance'));
  assert.equal(cross.issues.status, 'unavailable');
  assert.deepEqual(cross.issues.codes, ['coverage-replacement-ambiguous', 'coverage-replacement-ambiguous']);

  const movedOther = read([...twin, ['card2', 30, null, 'purchase']], 60, 0, false,
    { twoCards: true, windowStart: '2026-09-04' });
  assert.equal(movedOther.card.pendingCarriedAsOf, undefined, 'the twin card carries nothing');
  assert.equal(movedOther.data.debts.find(d => d.id === 'mbna').balance, 30, 'the second card moved (0 to 30)');
  assert.deepEqual(movedOther.issues, { status: 'ready', codes: [] });

  // Bills verified but below the card reserve: a cash shortfall changes cash status, not plan figures (3.1-2).
  const lowBills = read([...twin, ['bills', 450, null, 'purchase']], 60, 0);
  assert.equal(lowBills.card.pendingCarriedAsOf, undefined);
  assert.deepEqual(lowBills.issues, { status: 'ready', codes: [] }, 'the Bills shortfall is an estimate basis, not a hold');
}

module.exports = { proveCarriedTwinTrajectory };
if (require.main === module) {
  try { proveCarriedTwinTrajectory(); } catch (error) { console.error(error); process.exitCode = 1; }
}
