'use strict';

const assert = require('node:assert/strict');
const Live = require('../../scripts/live-plan');
const Assistant = require('../../scripts/assistant-packet');

// The boundary of the trajectory hold on card coverage (#1846; owner decision on #821). Card coverage that is
// unavailable withholds the assistant packet's trajectory. The one exemption is the carried single twin of #1727:
// the invented Travel card has one unresolved pending/posted twin (the pending row may already be the posted
// purchase, with no provider link) and its posted balance is the dated opening's own, so its last known pending is
// carried. There the trajectory keeps showing, as before. Anything else beside that twin (a second ambiguous pair,
// a card credit whose source is unconfirmed) is another coverage problem, and the trajectory is withheld.
// A twin whose posted balance moved carries nothing and is not exempt. Invented world only.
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
  const periods = { asOf: input.asOf, periods: { ytd: { label: 'Invented', months: 6, spending: [] } } };
  const packet = Assistant.buildPacket({ data, periods, questionsMarkdown: '', env: {}, now: input.payload.fetchedAt });
  return { card, data, trajectory: packet.planning.trajectory, issues: coverageIssues(data) };
}

function coverageIssues(data) {
  const Forecast = require('../../public/forecast');
  const advice = Forecast.recommend(data.plan, Forecast.budgetAsOf(data), Forecast.budgetRecommendInputs(data));
  return { status: advice.cardPurchaseCoverage.status, codes: (advice.cardPurchaseCoverage.issues || []).map(row => row.code) };
}

function proveCarriedTwinTrajectory() {
  const purchase = (amount, extra) => ['card', amount, null, 'purchase', extra];
  const twin = [purchase(60), purchase(60, pending)];

  // Carried single twin: the trajectory keeps its months.
  const carried = read(twin, 60, 0);
  assert.equal(carried.card.pendingUnknown, true);
  assert.ok(carried.card.pendingCarriedAsOf, 'the last known pending is carried');
  assert.deepEqual(carried.issues, { status: 'unavailable', codes: ['coverage-replacement-ambiguous', 'coverage-replacement-ambiguous'] },
    'the one twin keeps the card coverage withheld');
  assert.equal(carried.trajectory.status, 'ready', 'the carried single twin does not withhold the trajectory');
  assert.ok(Array.isArray(carried.trajectory.months) && carried.trajectory.months.length > 0, 'and it publishes its months');

  // Carried twin plus a second ambiguous pair: withheld.
  const second = read([...twin, purchase(45), purchase(45, pending)], 105, 0);
  assert.ok(second.card.pendingCarriedAsOf, 'the first twin is still carried');
  assert.equal(second.issues.status, 'unavailable');
  assert.equal(second.issues.codes.length, 4, 'two pairs, four withheld rows');
  assert.equal(second.trajectory.status, 'unavailable', 'a second ambiguous pair withholds the trajectory');
  assert.equal(second.trajectory.months, undefined);

  // Carried twin plus a card credit whose payment source is unconfirmed: withheld.
  const credit = read([...twin, ['card', -25, null, 'credit']], 35, 0);
  assert.ok(credit.card.pendingCarriedAsOf, 'the twin is still carried');
  assert.equal(credit.issues.status, 'unavailable');
  assert.ok(credit.issues.codes.length > 2 && credit.issues.codes.includes('coverage-payment-source-unconfirmed'),
    'the card credit adds its own coverage problem');
  assert.equal(credit.trajectory.status, 'unavailable', 'another coverage problem beside the twin withholds the trajectory');
  assert.equal(credit.trajectory.months, undefined);

  // The same twin with the posted balance moved since the opening carries nothing and is not exempt.
  const moved = read(twin, 60, -60);
  assert.equal(moved.card.pendingUnknown, true);
  assert.equal(moved.card.pendingCarriedAsOf, undefined, 'posted moved: nothing carries');
  assert.equal(moved.trajectory.status, 'unavailable', 'the uncarried twin keeps the trajectory withheld');
  assert.equal(moved.trajectory.months, undefined);

  // The same twin whose dated opening did not know the pending has no last known pending to carry: not exempt.
  const unknownOpening = read(twin, 60, 0, true);
  assert.equal(unknownOpening.card.pendingUnknown, true);
  assert.equal(unknownOpening.card.pendingCarriedAsOf, undefined, 'an unknown opening pending carries nothing');
  assert.equal(unknownOpening.issues.status, 'unavailable');
  assert.equal(unknownOpening.trajectory.status, 'unavailable', 'with nothing carried the withheld coverage withholds the trajectory');
  assert.equal(unknownOpening.trajectory.months, undefined);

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
  assert.equal(paymentTwin.trajectory.status, 'unavailable', 'a payment credit twin is not a purchase twin');
  assert.equal(paymentTwin.trajectory.months, undefined);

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
  assert.equal(cross.trajectory.status, 'unavailable', 'a cross-card conflict with a moved balance stays withheld');
  assert.equal(cross.trajectory.months, undefined);

  // The carried purchase twin on one card, and a second card whose posted balance moved since its opening
  // (an unrelated posted purchase on it): the live overlay moved a card balance, so nothing is exempt.
  const movedOther = read([...twin, ['card2', 30, null, 'purchase']], 60, 0, false,
    { twoCards: true, windowStart: '2026-09-04' });
  assert.ok(movedOther.card.pendingCarriedAsOf, 'the twin card is still carried');
  assert.equal(movedOther.data.debts.find(d => d.id === 'mbna').balance, 30, 'the second card moved (0 to 30)');
  assert.deepEqual(movedOther.issues, { status: 'unavailable', codes: ['coverage-replacement-ambiguous', 'coverage-replacement-ambiguous'] });
  assert.equal(movedOther.trajectory.status, 'unavailable', 'a moved second card balance withholds the trajectory');
  assert.equal(movedOther.trajectory.months, undefined);

  // The carried twin, and the Bills balance verified but below the reserve the twin holds: the coverage has a
  // third withheld problem, so it is not the lone twin.
  const lowBills = read([...twin, ['bills', 450, null, 'purchase']], 60, 0);
  assert.ok(lowBills.card.pendingCarriedAsOf, 'the twin card is still carried');
  assert.equal(lowBills.issues.status, 'unavailable');
  assert.ok(lowBills.issues.codes.includes('coverage-bills-backing-unconfirmed'), 'the Bills backing is a third problem');
  assert.equal(lowBills.trajectory.status, 'unavailable', 'a twin plus another withheld coverage problem stays withheld');
  assert.equal(lowBills.trajectory.months, undefined);
}

module.exports = { proveCarriedTwinTrajectory };
if (require.main === module) {
  try { proveCarriedTwinTrajectory(); } catch (error) { console.error(error); process.exitCode = 1; }
}
