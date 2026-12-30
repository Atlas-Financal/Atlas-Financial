'use strict';

// #2296. Dale's settled rule (2026-10-07): Savings is ONE combined pot filled in due-date order, so which physical pool's
// goalRefs or history names a goal decides nothing about the share it is allocated. A tagged goal no pool names, whose Spent is
// held (an unreviewed row in its dates), showed dashes for Funded, Spent and Remaining although Forecast publishes its share.
// Now Funded reads that published share (a positive share, or a true zero when the pot is spent before it) and nothing else
// moves: Spent stays held, Remaining stays unknown (the share is no proven pre-purchase opening), no new text, and the
// confirmed-anchor rule, refund netting and HELOC behaviour are untouched.
// Invented household only. Part 1: the served page of the simulator's seed-37 world. Part 2: the empty-history shape.
const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const F = require('../../public/forecast');
const { update, opened } = require('./savings-item-remaining');
const { build } = require('./habits');
const { fixture, observe, raw, link } = require('../test-savings-link-foundation');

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

// No physical pool names loom, in its goalRefs or in any confirmed allocation; the tagged purchase has two identical pending copies (an ambiguous twin).
const unnamedAndHeld = input => {
  const block = input.data.plan.savingsEarmarks;
  const names = ref => ref && ref.kind === 'commitment' && ref.id === 'loom';
  for (const pool of block.pools) if (Array.isArray(pool.goalRefs)) pool.goalRefs = pool.goalRefs.filter(ref => !names(ref));
  for (const anchor of block.history || []) for (const pool of anchor.pools) pool.allocations = pool.allocations.filter(a => !names(a.goalRef));
  assert.ok(!JSON.stringify(block).includes('"loom"'), 'the invented plan no longer names loom in any pool');
  // The independent Spent hold: two identical pending copies of the tagged purchase make its pending twin ambiguous. An
  // unreviewed untagged debit no longer holds Spent (#1877 S3: the tag is the trigger), so it cannot supply the hold.
  const transactions = input.payload.transactions;
  const purchase = transactions.find(tx => Number(tx.amount) === 28.99);
  if (purchase) transactions.push({ ...purchase, id: 1108130, is_pending: true }, { ...purchase, id: 1108131, is_pending: true });
};

async function proveSavingsCombinedPotTarget() {
  for (const [name, cash, funded, card] of [
    ['the pot reaches the item', 29000, '$38.15', [38.15, 251.85]],
    ['the pot is spent before the item', 10000, '$0', [0, 251.85]],
  ]) {
    const memory = Memory.create(), event = SEED_EVENT();
    await update(memory, event, 0, cash, 120, unnamedAndHeld);
    const sheet = await opened(await update(memory, event, 1, cash, 120, unnamedAndHeld));
    assert.equal(sheet.spend.status, 'withheld', name + ': the Spent hold is unchanged');
    assert.equal(JSON.stringify(sheet.card), JSON.stringify(card), name + ': the Stack row carries the published share');
    assert.equal(sheet.terms.get('Funded'), funded, name + ': the sheet reads the published share, a true zero and never a dash');
    assert.equal(sheet.terms.get('Spent'), '—', name + ': Spent stays held');
    assert.equal(sheet.terms.get('Remaining'), '—', name + ': Remaining stays unknown, the share is no proven opening');
    assert.equal(sheet.rowText, 'Invented loom | Due Dec 11, 2026 | ' + funded + ' | of —', name + ': the row says what the sheet says');
    assert.equal(sheet.fundingBasis, undefined, name + ': no funded badge is established from it');
  }

  // Part 2: the empty-history shape (no confirmed allocation anywhere) on the published Stack detail.
  for (const [name, balance, share] of [['positive share', undefined, 60], ['exhausted pot', 0, 0]]) {
    const x = fixture();
    x.plan.commitments.forEach(c => { if (c.id === 'near') { c.sinkingFund = true; delete c.group; } });
    x.plan.savingsEarmarks.pools[0].goalRefs = [{ kind: 'commitment', id: 'far' }];
    x.plan.savingsEarmarks.history = [];
    x.map.savingsLinks.links = [link('tag')];
    x.data.plan = x.plan;
    x.payload.transactions = [raw(), raw({ id: 'invented-2', is_pending: true }), raw({ id: 'invented-3', is_pending: true })];
    if (balance !== undefined) for (const account of x.plan.savingsPoolObservation.accounts) account.value = balance;
    const packet = observe(x);
    const advice = F.recommend(x.plan, x.asOf, { ...x.opts, currentPeriodActuals: packet, debts: [] });
    const view = advice.payPeriodViews.find(v => v.timelineRole === 'current');
    const item = view.stackSummary.savings.items.find(row => row.id === 'commitment:near');
    const detail = view.stackSummary.savings.details.find(row => row.key === 'commitment:near');
    assert.equal(detail.commitmentCost.taggedSpend.status, 'withheld', name + ': Spent is held');
    assert.equal(item.saved, share, name + ': Forecast publishes the share');
    assert.equal(detail.itemFunding.funded.amount, share, name + ': Funded is that published share');
    assert.equal(detail.itemFunding.funded.trust, item.trust, name + ': with the trust Forecast published, no stronger');
    assert.equal(detail.itemFunding.remaining.amount, null, name + ': Remaining stays unknown');
  }
}

module.exports = { proveSavingsCombinedPotTarget };
