'use strict';

const assert = require('node:assert/strict');
const { build } = require('./habits');
const { replay } = require('./replay');

const seed = 37;
const day = 5;
const goal = 'commitment:kite';

async function read(on, event, expected) {
  const { raw, view } = await replay(seed, on, [event]);
  assert.ok(view.qualified, event.habit);

  const refs = new Set(event.rows.map(row => row.id));
  const actual = view.buys.filter(row => refs.has(row.id))
    .map(({ id, owner, cents }) => [id, owner, cents])
    .sort(([left], [right]) => left - right);
  assert.deepEqual(actual, expected, event.habit);
  return { raw, view };
}

async function proveSavingsLedgerIdentity() {
  // #1710: the journal records one purchase in both duplicate fixtures.
  // A repeated ID is visible to Atlas. A second ID alone says nothing about
  // whether the bank journal contains one purchase or two.
  const sameId = build(seed, 'true-duplicate', day);
  const [single] = sameId.entries;
  assert.equal(sameId.entries.length, 1);
  assert.deepEqual(sameId.rows.map(row => row.id), [single.id, single.id]);
  await read(day, sameId, [[single.id, 'groceries', single.cents]]);

  const rekeyed = build(seed, 'rekeyed-duplicate', day);
  assert.equal(rekeyed.entries.length, 1);
  const [first, second] = rekeyed.rows;
  assert.notEqual(first.id, second.id);
  assert.deepEqual(second, { ...first, id: second.id });
  const lookalikes = [[first.id, 'groceries', first.cents], [second.id, 'groceries', first.cents]];
  const rekeyedDuplicate = await read(day, rekeyed, lookalikes);
  const twoPurchases = {
    ...rekeyed,
    habit: 'two independent purchases with the same visible transactions',
    entries: [...rekeyed.entries, { ...rekeyed.entries[0], id: second.id }],
    purchases: rekeyed.rows.map(({ id, key, label, cents, when, sync }) => ({
      key, label, ids: [id], versions: [{ id, day: sync, when, cents }],
    })),
  };
  const independent = await read(day, twoPurchases, lookalikes);
  assert.deepEqual(independent.raw.payload.transactions, rekeyedDuplicate.raw.payload.transactions,
    'a re-keyed copy and two buys can present the same transaction evidence');
  assert.equal(independent.view.amounts.groceries, rekeyedDuplicate.view.amounts.groceries);
  const ledgerDeduplicated = await read(day, { ...rekeyed, rows: [first] }, [lookalikes[0]]);
  assert.equal(rekeyedDuplicate.view.amounts.groceries - ledgerDeduplicated.view.amounts.groceries, first.cents);

  // The simulator journal knows that the authorization and the later debit
  // are one purchase. Atlas can act on the provider's replacement link and
  // reads the posted row's own tags for Savings attribution.
  const tagLost = build(seed, 'savings-tag-lost', day);
  const [pending, posted] = tagLost.rows;
  const [debit] = tagLost.entries;
  const pendingSavings = await read(day, tagLost, [[pending.id, goal, pending.cents]]);
  assert.equal(pendingSavings.view.amounts.goalKiteSpent, pending.cents);

  const posting = [posted.id, 'household', debit.cents];
  const lostWithoutLink = await read(posted.when, tagLost, [[pending.id, goal, pending.cents], posting]);
  assert.equal(lostWithoutLink.view.amounts.goalKiteSpent, pending.cents);

  const authorization = 'invented-savings-authorization';
  const nativeTagLost = {
    ...tagLost,
    rows: [
      { ...pending, raw: { plaid_metadata: { transaction_id: authorization } } },
      { ...posted, raw: { plaid_metadata: {
        transaction_id: 'invented-savings-posting', pending_transaction_id: authorization,
      } } },
    ],
  };
  const lostWithLink = await read(posted.when, nativeTagLost, [posting]);
  assert.equal(lostWithLink.view.amounts.goalKiteSpent, 0, 'a native replacement does not supply a missing tag');

  const tagCarriedByLedger = await read(posted.when, {
    ...tagLost, rows: [{ ...posted, tags: pending.tags }],
  }, [[posted.id, goal, debit.cents]]);
  assert.equal(tagCarriedByLedger.view.amounts.goalKiteSpent, debit.cents);
}

module.exports = { proveSavingsLedgerIdentity };
