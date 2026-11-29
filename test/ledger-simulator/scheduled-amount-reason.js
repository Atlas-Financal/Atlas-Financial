'use strict';

const assert = require('node:assert/strict');
const { world } = require('./household');
const { observation } = require('./replay');
const Assistant = require('../../scripts/assistant-packet');

// #1727 item 2 (Forecast withholding map, part 2 gate 6). On the invented simulator household, one bill amount
// the plan cannot read withholds the dependent Forecast figures. The assistant packet's forecast block keeps
// `ok` (figures the unknown does not touch stay ready) and now says why the others are blank, with Forecast's
// own reason and the bill it names. A readable plan has no block reason.
const SEED = 73, DAY = 5;
const MISSING = 'A scheduled amount or date is missing or invalid, so its dependent totals and spending claims are unknown.';

async function readBlock(mutate) {
  const reading = await observation(SEED, DAY, [], null, world(SEED, DAY, []));
  assert.ok(reading.qualified, 'the simulator reading must qualify');
  if (mutate) mutate(reading.data.plan);
  const packet = Assistant.buildPacket({ data: reading.data, periods: null, questionsMarkdown: '', env: {} });
  assert.equal(Assistant.looksSanitized(packet), true);
  return packet.forecast;
}

async function proveScheduledAmountReason() {
  const clean = await readBlock();
  assert.equal(clean.status, 'ok');
  assert.equal(Object.hasOwn(clean, 'reason'), false, 'a readable plan has no block reason');
  assert.equal(typeof clean.recommendation.weekly, 'number', 'control: the weekly figure publishes');

  const held = await readBlock(plan => {
    const bill = plan.bills.find(row => row.id === 'kiln');
    assert.ok(bill, 'the simulator plan must have the kiln bill');
    bill.amount = '1,900';
  });
  assert.equal(held.status, 'ok', 'the block status is unchanged');
  assert.equal(held.recommendation.weekly, null, 'the dependent weekly figure stays withheld');
  assert.equal(held.reason, MISSING, '#1727: the block says why its figures are blank');
  assert.equal(held.scheduledAmounts.status, 'unavailable');
  assert.deepEqual([held.scheduledAmounts.unknowns[0].carrier, held.scheduledAmounts.unknowns[0].id], ['bill', 'kiln'],
    '#1727: the block names the bill');
}

module.exports = { proveScheduledAmountReason };
