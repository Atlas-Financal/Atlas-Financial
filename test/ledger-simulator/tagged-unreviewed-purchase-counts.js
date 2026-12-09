'use strict';

// #1877 lane S3 (Dale: "the transaction would only show up once money tags them"). The Savings tag is the trigger: a
// purchase tagged to a Savings item counts toward its Spent whether or not Lunch Money marks it reviewed, and an untagged
// row neither counts nor withholds on review status alone. A tagged row with an ambiguous pending twin still withholds.
// Read through the observer, Forecast and the served Stack sheet; invented data only. Expected values are hand-written:
// the tagged purchase is 28.99, the unrelated untagged debit is 1.51.
const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const { update, opened, cardPurchase } = (m => ({ ...m, ...require('./savings-item-remaining-fixture') }))(require('./savings-item-remaining'));

const PURCHASE = 1108129, UNRELATED = 410000;
const unreview = (...ids) => input => {
  for (const id of ids) {
    const row = input.payload.transactions.find(tx => tx.id === id);
    assert.ok(row, 'invented row ' + id + ' lies in the watched window');
    row.status = 'unreviewed';
  }
};

async function proveTaggedUnreviewedPurchaseCounts() {
  const event = cardPurchase();
  const read = async (edit, day = 1) => (await opened(await update(Memory.create(), event, day, 50370, 120, edit))).spend;
  // The identical unrelated untagged row, unreviewed and uncategorised (so it also needs confirmation), on an empty tally.
  const stray = input => {
    unreview(UNRELATED)(input);
    const row = input.payload.transactions.find(tx => tx.id === UNRELATED);
    row.category_id = null;
    row.category_name = null;
  };
  const empty = await read(stray, 0);
  assert.deepEqual([empty.status, empty.amount], ['known', 0], 'an empty tally stays a qualified zero beside an unrelated untagged row');
  const positive = await read(stray);
  assert.deepEqual([positive.status, positive.amount], ['known', 28.99], 'a positive tally is the purchase beside the same unrelated row');

  const control = await read();
  assert.deepEqual([control.status, control.amount], ['known', 28.99], 'control: the tagged reviewed purchase is the Spent');

  const unrelated = await read(unreview(UNRELATED));
  assert.deepEqual([unrelated.status, unrelated.amount], ['known', 28.99],
    'one unrelated untagged unreviewed row in the window leaves Spent at the purchase');

  const both = await read(unreview(PURCHASE, UNRELATED));
  assert.deepEqual([both.status, both.amount], ['known', 28.99],
    'the tagged purchase counts while unreviewed, and the unrelated unreviewed row neither counts nor withholds');

  // The observer's own pending-twin ambiguity mark, set on the tagged row of the served packet.
  const packetAmbiguous = await (async () => {
    const data = await update(Memory.create(), event, 1, 50370, 120, unreview(PURCHASE));
    data.liveOverlay.currentPeriodActuals.transactions.find(tx => tx.amount === 28.99).pendingPostedAmbiguous = true;
    return (await opened(data)).spend;
  })();
  assert.equal(packetAmbiguous.status, 'withheld', 'a tagged row with an ambiguous pending twin still withholds');
  assert.equal(packetAmbiguous.amount, null);
}

module.exports = { proveTaggedUnreviewedPurchaseCounts };
if (require.main === module) proveTaggedUnreviewedPurchaseCounts().then(() => console.log('PASS a tagged unreviewed purchase counts toward Spent (#1877 S3)'), error => {
  console.error(error);
  process.exitCode = 1;
});
