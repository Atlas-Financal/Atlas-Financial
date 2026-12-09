'use strict';

// #2296. Dale's settled rule (2026-10-07): Savings is ONE combined pot filled in due-date order, so which physical pool's
// goalRefs or history names a goal decides nothing about whether the goal is funded. Before, a tagged goal that no pool named
// was refused as "native-target-unresolved": its Funded and Remaining were dashes while the same goal, named, showed them.
// Invented household only (the simulator's seed-37 terms, as savings-item-remaining.js): the earlier goal is planned at
// $251.85, loom carries tag 72102, its purchase is $28.99. The unnamed run must read exactly as the named run.
const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const { update, opened, ITEM } = require('./savings-item-remaining');
const { build } = require('./habits');

const SEED_EVENT = () => {
  const event = build(37, 'savings-covered', 1);
  const [purchase] = event.purchases;
  for (const row of event.rows) {
    if (purchase.ids.includes(row.id)) row.tags = [72102];
    if (row.key === 'pool') row.payee = 'QQ129 TFR-TO C/C';
  }
  event.onlyItemOnCard = true;
  return event;
};

// No physical pool names loom, in its goalRefs or in any confirmed allocation.
const unnamed = input => {
  const block = input.data.plan.savingsEarmarks;
  const names = ref => ref && ref.kind === 'commitment' && ref.id === 'loom';
  for (const pool of block.pools) if (Array.isArray(pool.goalRefs)) pool.goalRefs = pool.goalRefs.filter(ref => !names(ref));
  for (const anchor of block.history || []) for (const pool of anchor.pools) pool.allocations = pool.allocations.filter(a => !names(a.goalRef));
  assert.ok(!JSON.stringify(block).includes('"loom"'), 'the invented plan no longer names loom in any pool');
};

const terms = result => ['Funded', 'Spent', 'Remaining'].map(label => result.terms.get(label));

async function proveSavingsCombinedPotTarget() {
  for (const [name, cash, expected] of [
    // (a) the pot reaches loom: $290 funds the earlier goal's $251.85 and leaves $38.15, then the $28.99 purchase posts.
    ['pot reaches the item', 29000, ['$38.15', '$28.99', '$9.16']],
    // (b) the pot is exhausted before loom: a true zero share, shown as a figure and never as a dash.
    ['pot exhausted before the item', 10000, ['$0', '$28.99', '$0']],
  ]) {
    const run = async edit => {
      const memory = Memory.create(), event = SEED_EVENT();
      await update(memory, event, 0, cash, 120, edit);
      return opened(await update(memory, event, 1, cash, 120, edit));
    };
    const named = await run(undefined), bare = await run(unnamed);
    assert.equal(JSON.stringify(terms(named)), JSON.stringify(expected), name + ': the named baseline');
    assert.equal(JSON.stringify(terms(bare)), JSON.stringify(terms(named)), name + ': a goal no pool names reads exactly as the named goal');
    assert.equal(JSON.stringify(bare.card), JSON.stringify(named.card), name + ': the Stack row carries the same allocation');
    assert.equal(JSON.stringify(bare.funding.funded), JSON.stringify(named.funding.funded), name + ': Funded is the published figure, with its published trust');
    assert.notEqual(bare.terms.get('Funded'), '—', name + ': not a dash');
  }
  assert.equal(ITEM, 'commitment:loom');
}

module.exports = { proveSavingsCombinedPotTarget };
