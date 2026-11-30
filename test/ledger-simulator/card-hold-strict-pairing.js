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

const SEED = 73;
const DAY = 5;

function rows(list) {
  return list.map(([id, label, payee, original, cents, when, pending]) => ({ start: when,
    entries: pending ? [] : [{ id, key: 'card', cents, day: when }],
    rows: [{ id, key: 'card', label, payee, cents, when, sync: when, pending, raw: { original_name: original } }] }));
}

async function cardSpent(list) {
  const reading = await observation(SEED, DAY, rows(list));
  assert.equal(reading.exception, null, '#1711: the refresh itself succeeds');
  assert.ok(reading.qualified, '#1711: the reading is a full picture');
  const view = publish(reading).view;
  return { spent: view.amounts.cardSpent, superseded: F.pendingHoldReleases(reading.data.liveOverlay.currentPeriodActuals).superseded };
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

  // Control: a fuel hold is never paired by amount.
  const fuel = await cardSpent([[711021, 'Fuel', 'Invented fuel bar', 'INVENTED FUEL 7', 7500, 3, true],
    [711022, 'Fuel', 'Invented fuel bar', 'INVENTED FUEL 7', 6240, 4, false]]);
  assert.deepEqual(fuel.superseded, [], '#1711 control: the fuel hold is not paired');
  assert.equal(fuel.spent, control + 7500 + 6240, '#1711 control: both fuel rows count (control + 75.00 + 62.40)');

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
