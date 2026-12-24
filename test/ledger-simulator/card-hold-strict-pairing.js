'use strict';

// #1711: on the simulator's own invented household (seed 73, day 5), a pending card charge on day 3 beside a posted
// charge on day 4 at the same bakery, with the same bank description. The old hold rule (same merchant, up to 7 days,
// within the larger of 20% and $25) took a distinct 40.00 authorization for the hold of a 52.00 posting and hid it:
// card spent read 40.00 short of both. LEAD 15's B5 decision, within Grok Bot's rank-3 boundary, pairs only an exactly
// equal amount with the bank's identical description, posted 0 to 3 days later, one candidate each side, never fuel.
//
// The independent expectation is hand arithmetic on the simulator's own rows: the day-5 card spent without these rows
// (the control) plus every purchase that is not provably the same as another. Controls: a true 41.10 hold and its
// 41.10 posting count once; a fuel hold and a posting of another amount both count; a hold of the same amount posted
// four days later both count.
const assert = require('node:assert/strict');
const { observation, publish } = require('./replay');
const F = require('../../public/forecast');
const { loadStackPage, stripMarkup } = require('../../test/lib/budget-page-harness');

const SEED = 73;
const DAY = 5;

function rows(list) {
  return list.map(([id, label, payee, original, cents, when, pending, extra = {}]) => ({ start: when,
    entries: pending ? [] : [{ id, key: 'card', cents, day: when }],
    rows: [{ id, key: 'card', label, payee, cents, when, sync: when, pending,
      raw: { original_name: original, ...extra } }] }));
}

async function cardSpent(list) {
  const reading = await observation(SEED, DAY, rows(list));
  assert.equal(reading.exception, null, '#1711: the refresh itself succeeds');
  assert.ok(reading.qualified, '#1711: the reading is a full picture');
  const view = publish(reading).view;
  const { pairs, superseded } = F.pendingHoldReleases(reading.data.liveOverlay.currentPeriodActuals);
  return { spent: view.amounts.cardSpent, pairs, superseded };
}

// Exercise the observer packet after the same JSON boundary used for delivery, then read the Groceries spent the real
// Stack page publishes for its Budget card (to the cent, as Forecast hands it to the page) and check the page prints
// that same figure in whole dollars. The old page printed it to the cent; it was deleted with that page (C1 S7).
async function servedGroceries(list, mutate = () => {}) {
  const reading = await observation(SEED, DAY, rows(list));
  assert.equal(reading.exception, null, '#2058: refresh succeeds');
  assert.ok(reading.qualified, '#2058: the reading is a full picture');
  const data = JSON.parse(JSON.stringify(reading.data));
  mutate(data.liveOverlay.currentPeriodActuals.transactions);
  const page = await loadStackPage({ data, periods: {} });
  assert.equal(page.status(), 'rendered', '#2058: the Stack page renders');
  const active = page.context().recommendation.payPeriodViews.find(view => view.role === 'active');
  const groceries = (active.householdBudget || []).find(row => row.id === 'groceries');
  assert.ok(groceries && Number.isFinite(groceries.spent), '#2058: the Budget card publishes the Groceries spent amount');
  const printed = stripMarkup(page.blockHtml('cards')).match(/Groceries \$([\d,]+) \/ \$[\d,]+/);
  assert.ok(printed, '#2058: the Stack Budget card prints the Groceries spent amount');
  assert.equal(Number(printed[1].replace(/,/g, '')), Math.round(groceries.spent), '#2058: the page prints the published amount');
  return Math.round(groceries.spent * 100);
}

async function proveCardHoldStrictPairing() {
  const control = (await cardSpent([])).spent;
  assert.ok(Number.isInteger(control), '#1711 control: the day\'s card spent is published');

  // The hidden distinct authorization: 40.00 pending, 52.00 posted a day later, same bakery and description.
  const distinct = await cardSpent([[711001, 'Groceries', 'Invented bakery', 'INVENTED BAKERY 12', 4000, 3, true],
    [711002, 'Groceries', 'Invented bakery', 'INVENTED BAKERY 12', 5200, 4, false]]);
  assert.deepEqual(distinct.superseded, [], '#1711: a 40.00 authorization is not taken as the hold of a 52.00 posting');
  assert.equal(distinct.spent, control + 4000 + 5200, '#1711: card spent counts both purchases (control + 40.00 + 52.00)');

  // Control: a true hold and its equal posting a day later count once.
  const pair = await cardSpent([[711011, 'Groceries', 'Invented bakery', 'INVENTED BAKERY 12', 4110, 3, true],
    [711012, 'Groceries', 'Invented bakery', 'INVENTED BAKERY 12', 4110, 4, false]]);
  assert.equal(pair.superseded.length, 1, '#1711 control: the 41.10 hold is the 41.10 posting\'s');
  assert.equal(pair.spent, control + 4110, '#1711 control: card spent counts that purchase once (control + 41.10)');

  // Independent served-page witness: removing both delivered references must
  // break the same one-purchase assertion used for the unmodified packet.
  const pageControl = await servedGroceries([]);
  const equalRows = [[711011, 'Groceries', 'Invented bakery', 'INVENTED BAKERY 12', 4110, 3, true],
    [711012, 'Groceries', 'Invented bakery', 'INVENTED BAKERY 12', 4110, 4, false]];
  const expectOnce = spent => assert.equal(spent, pageControl + 4110,
    '#2058: the served Budget sheet counts the equal hold and posting once');
  expectOnce(await servedGroceries(equalRows));
  const withoutPair = await servedGroceries(equalRows, transactions => {
    for (const tx of transactions) {
      delete tx.supersededByPostedId;
      delete tx.supersedesPendingId;
    }
  });
  assert.throws(() => expectOnce(withoutPair), assert.AssertionError,
    '#2058 mutant: losing the delivered pair makes the simulator assertion fail');
  assert.equal(withoutPair, pageControl + 8220, '#2058 mutant: the page counts both rows');

  const ambiguousRows = [...equalRows,
    [711013, 'Groceries', 'Invented bakery', 'INVENTED BAKERY 12', 4110, 3, true]];
  assert.equal(await servedGroceries(ambiguousRows), pageControl + 12330,
    '#2058 control: two candidate holds and one posting remain three purchases');
  assert.equal(await servedGroceries([[711001, 'Groceries', 'Invented bakery', 'INVENTED BAKERY 12', 4000, 3, true],
    [711002, 'Groceries', 'Invented bakery', 'INVENTED BAKERY 12', 5200, 4, false]]), pageControl + 9200,
    '#2058 control: different amounts remain two purchases on the served page');

  // Native link control: different descriptions rule out the strict fallback.
  assert.equal(await servedGroceries([[711041, 'Groceries', 'Invented bakery', 'INVENTED HELD 1', 4110, 3, true,
      { plaid_metadata: { transaction_id: 'invented-authorization' } }],
    [711042, 'Groceries', 'Invented bakery', 'INVENTED POSTED 2', 4110, 4, false,
      { plaid_metadata: { transaction_id: 'invented-posting', pending_transaction_id: 'invented-authorization' } }]]),
    pageControl + 4110, '#2058 control: a native pending link pairs without matching descriptions');

  // Control: a fuel hold is never paired by amount.
  const fuel = await cardSpent([[711021, 'Fuel', 'Invented fuel bar', 'INVENTED FUEL 7', 7500, 3, true],
    [711022, 'Fuel', 'Invented fuel bar', 'INVENTED FUEL 7', 6240, 4, false]]);
  assert.deepEqual(fuel.superseded, [], '#1711 control: the fuel hold is not paired');
  assert.equal(fuel.spent, control + 7500 + 6240, '#1711 control: both fuel rows count (control + 75.00 + 62.40)');

  const fuelRelease = await cardSpent([[711041, 'Fuel', 'Invented pump', 'INVENTED PUMP', 7500, 3, true],
    [711042, null, 'Invented credit', 'INVENTED CREDIT', -7500, 4, true]]);
  assert.deepEqual(fuelRelease.pairs, [], 'an unlinked pending credit never releases the fuel hold');
  // 3.3(2): a card credit of unknown purpose is ignored until identified. The unlinked pending credit
  // erases nothing and withholds nothing: the 75.00 hold still counts as a purchase (control + 75.00). The old test expected a dash.
  assert.equal(fuelRelease.spent, control + 7500, 'the unresolved credit is ignored: the 75.00 hold still counts (control + 75.00)');

  // Control: the window is 0 to 3 days. The same amount posted 4 days after the hold is not provably the same.
  const late = await cardSpent([[711031, 'Groceries', 'Invented bakery', 'INVENTED BAKERY 12', 4110, 0, true],
    [711032, 'Groceries', 'Invented bakery', 'INVENTED BAKERY 12', 4110, 4, false]]);
  assert.deepEqual(late.superseded, [], '#1711 control: a posting 4 days after the hold is outside the window');
  assert.equal(late.spent, control + 4110 + 4110, '#1711 control: both count (control + 41.10 + 41.10)');
}

module.exports = { proveCardHoldStrictPairing };

if (require.main === module) {
  proveCardHoldStrictPairing().then(() => console.log('PASS card-hold-strict-pairing'), (error) => {
    console.error(error);
    process.exit(1);
  });
}
