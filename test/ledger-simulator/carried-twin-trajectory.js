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
function read(rows, postedSum, openingOffset, openingPendingUnknown) {
  const input = world(rows, { identity: { rules: [], billPaymentPayees: [] }, edit(c) {
    c.payload.accounts[3].balance = 400 + postedSum;
    for (const account of c.payload.accounts) account.last_fetch = c.asOf + 'T17:00:00Z';
    const opening = c.data.debts.find(d => d.id === 'travelvisa');
    opening.balance = 400 + postedSum + openingOffset;
    if (openingPendingUnknown) opening.pendingUnknown = true;
  } });
  const { data } = Live.fromObservation(input);
  assert.equal(data.liveOverlay.applied, true);
  const card = data.debts.find(d => d.id === 'travelvisa');
  const periods = { asOf: input.asOf, periods: { ytd: { label: 'Invented', months: 6, spending: [] } } };
  const packet = Assistant.buildPacket({ data, periods, questionsMarkdown: '', env: {}, now: input.payload.fetchedAt });
  return { card, trajectory: packet.planning.trajectory, issues: coverageIssues(data) };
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
}

module.exports = { proveCarriedTwinTrajectory };
if (require.main === module) {
  try { proveCarriedTwinTrajectory(); } catch (error) { console.error(error); process.exitCode = 1; }
}
