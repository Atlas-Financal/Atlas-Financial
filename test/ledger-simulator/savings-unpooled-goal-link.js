'use strict';

// #2296 (Dale, 2026-10-07): Savings is ONE combined pot, so which physical pool's goalRefs or confirmed allocation names a goal decides
// nothing about whether a tagged purchase belongs to it. savingsLinkTarget used to return native-target-unresolved for any goal no pool
// names, so such a goal's tag link never resolved and its reviewed, posted, tagged purchase never reached the tally.
// Invented household only: goal "near" is named by no pool and no confirmed allocation (the pool names "far"); one reviewed posted purchase
// carries its tag. Expected, worked by hand: the link resolves, the purchase is posted evidence for near@2026-10-21, and the tally is that
// 12.34 purchase. Controls: a goal the combined policy does not cover stays unresolved (no policy), and an unconfirmed anchor revision still
// holds the link (the anchor check is untouched).
const assert = require('node:assert/strict');
const F = require('../../public/forecast');
const { fixture, observe, raw, link } = require('../test-savings-link-foundation');

function read({ policy = true, anchorRevision } = {}) {
  const x = fixture();
  x.plan.commitments.forEach(c => { if (c.id === 'near') { c.sinkingFund = true; delete c.group; } });
  x.plan.savingsEarmarks.pools[0].goalRefs = [{ kind: 'commitment', id: 'far' }];
  x.plan.savingsEarmarks.history = [{ revision: 1, confirmedAt: '2026-10-02', source: 'Invented anchor confirmation',
    pools: [{ poolId: 'club-pool', allocations: [{ goalRef: { kind: 'commitment', id: 'far' }, amount: 40 }] }] }];
  if (!policy) delete x.plan.savingsEarmarks.allocationPolicy;
  x.map.savingsLinks.links = [link('tag')];
  if (anchorRevision) x.map.savingsLinks.anchorRevision = anchorRevision;
  x.data.plan = x.plan;
  x.payload.transactions = [raw({ category_id: undefined })];
  const packet = observe(x);
  const advice = F.recommend(x.plan, x.asOf, { ...x.opts, currentPeriodActuals: packet, debts: [] });
  const view = advice.payPeriodViews.find(v => v.timelineRole === 'current');
  const detail = (view.stackSummary.savings?.details || []).find(row => row.key === 'commitment:near');
  return { links: packet.savingsLinks.links.map(l => [l.status, l.reason]), evidence: packet.savingsLinks.evidence.map(e => [e.state, e.reason, e.occurrenceKey]),
    spend: detail?.commitmentCost?.taggedSpend };
}

async function proveSavingsUnpooledGoalLink() {
  const got = read();
  assert.deepEqual(got.links, [['linked', null]], 'a goal no pool names resolves its tag link under the combined policy ' + JSON.stringify(got));
  assert.deepEqual(got.evidence, [['posted', null, 'near@2026-10-21']], 'the reviewed posted tagged purchase is evidence for that occurrence');
  assert.equal(got.spend.status, 'known');
  assert.equal(got.spend.amount, 12.34, 'the tally is the purchase');
  assert.deepEqual(got.spend.recon.map(r => r.amount), [12.34]);
  assert.deepEqual(read({ policy: false }).links, [['unresolved', 'native-target-unresolved']], 'without the combined policy an unnamed goal stays unresolved');
  assert.deepEqual(read({ anchorRevision: 2 }).links, [['unresolved', 'anchor-unconfirmed']], 'an unconfirmed anchor revision still holds the link');
}

module.exports = { proveSavingsUnpooledGoalLink };

if (require.main === module) {
  proveSavingsUnpooledGoalLink().then(() => console.log('PASS simulator savings unpooled goal link'), error => { console.error(error); process.exitCode = 1; });
}
