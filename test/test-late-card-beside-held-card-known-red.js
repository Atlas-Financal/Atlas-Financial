'use strict';
// KNOWN RED, real fault, reads LOW: a card whose own reading is merely late keeps its last reliable figure on its own, but loses it (it prints
// $0 / $0) while any OTHER card is in doubt. public/forecast-page-publication.js uses the kept reading only in the branch without a hold.
// By hand: the independent card bought 8 on Sep 19. On Sep 20 its bank date is late. It reads $0 / $8 with or without a doubt elsewhere.
const assert = require('node:assert/strict');
const { onCardHoldWorld } = require('./ledger-simulator/card-hold-retained-picture');
const lineOf = (view, id) => view.stackSummary.credit.lines.find(line => line.id === id);
module.exports.prove = () => onCardHoldWorld(async ({ fixture, fetch, fromClear, nativeGroup, baseRows, active }) => {
  const late = input => { input.payload.accounts.find(account => account.id === 3007).balance_last_update = '2026-09-17T17:00:00Z'; };
  const read = async rows => { await fromClear(); return active(await fetch(fixture(rows, 610, late, '2026-09-20', true))); };
  const alone = await read(baseRows);
  assert.equal(lineOf(alone, 'triangle').creditRow.total, 8, 'late, and no card in doubt: the earlier 8 stands');
  const beside = await read([...nativeGroup('card', 7762000, 'twin-one', 71), ...baseRows]);
  assert.equal(lineOf(beside, 'travelvisa').cardActivityHold, true);
  assert.equal(lineOf(beside, 'triangle').cardActivityHold, undefined, 'the late card is not the one in doubt');
  assert.equal(lineOf(beside, 'triangle').creditRow.total, 8, 'a doubt on another card does not take it away');
});
if (require.main === module) module.exports.prove().then(() => console.log('PASS'), error => { console.error(error); process.exitCode = 1; });
