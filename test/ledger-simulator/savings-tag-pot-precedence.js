'use strict';
// Invented savings pot assignment. Expected dollars and cents are written by
// hand from the inputs below. Nothing here reads a figure back from Forecast.
//
// World: reported Savings stock B = 1000, dated 2026-10-10. Held reserve 0.
// Earlier item amount 600, cash date 2026-11-20, category Trip.
// Later item amount 600, cash date 2026-12-10, category Gifts.
// Purchase 300 from the Savings account. A linked Savings purchase on or
// after the balance date is liability E = 300, so funds F = B - E = 700.
// Nearest due date is filled first. An unresolved protected need withholds
// every saved share; each row keeps its own need.
const assert = require('node:assert/strict');
const F = require('../../public/forecast');
const H = require('../acceptance/harness');

const WINDOW = { effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' };

function commitment(id, label, date) {
  return { id, label, date, amount: 600, confidence: 'confirmed', sinkingFund: true };
}

function categoryLink(categoryId, id, occurrenceDate) {
  return { categoryId, goalRef: { kind: 'commitment', id }, occurrenceDate, ...WINDOW };
}

function tagLink(tagId, id, occurrenceDate) {
  return { tagId, goalRef: { kind: 'commitment', id }, occurrenceDate, ...WINDOW };
}

function world(purchase) {
  const w = H.baseWorld();
  const reserve = w.accounts.find(account => account.id === 'savings');
  reserve.value = 1000;
  reserve.balanceDate = '2026-10-10';
  w.savingsPool = {};
  w.tags = [{ id: 201, name: 'Invented earlier tag' }, { id: 202, name: 'Invented later tag' }];
  w.commitments = [
    commitment('earlier', 'Invented earlier', '2026-11-20'),
    commitment('later', 'Invented later', '2026-12-10'),
  ];
  w.links = [
    categoryLink(106, 'earlier', '2026-11-20'),
    categoryLink(107, 'later', '2026-12-10'),
  ];
  if (purchase.earlierTag) w.links.push(tagLink(201, 'earlier', '2026-11-20'));
  if (purchase.laterTag) w.links.push(tagLink(202, 'later', '2026-12-10'));
  w.transactions = [
    H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    H.lm({ date: purchase.date, amount: 300, category: 'Gifts', account: 'savings', payee: 'Invented shop',
      tagIds: purchase.tagIds || [] }),
  ];
  if (purchase.anchor) {
    w.planPatch = plan => { plan.savingsEarmarks.history[0].confirmedAt = purchase.anchor; };
  }
  return w;
}

function read(w) {
  H.resetCaptures();
  const { data, packet, error } = H.dataOf(w);
  assert.equal(error, null);
  const asOf = F.budgetAsOf(data);
  const advice = F.recommend(data.plan, asOf, F.budgetRecommendInputs(data));
  const publication = F.savingsFundingPublication(advice.savingsFunding, { asOf, advice });
  const ledger = F.savingsItemLedger(data.plan, asOf, { currentPeriodActuals: packet });
  const row = key => {
    const found = (publication.rows || []).find(item => item.key === key);
    assert.ok(found, key);
    return { needed: found.needed, saved: found.saved };
  };
  const item = key => {
    const found = (ledger.items || []).find(entry => entry.occurrenceKey === key);
    assert.ok(found, key);
    return { paid: found.paid.cents, unpaid: found.unpaid.cents, reasons: found.reasons };
  };
  return {
    goal: publication && publication.goalAllocation && publication.goalAllocation.status,
    links: (packet.savingsLinks.links || []).map(link => link.type ? link.type : (Object.hasOwn(link, 'categoryId') ? 'category' : 'tag')),
    evidence: (packet.savingsLinks.evidence || []).map(entry => ({
      state: entry.state, reason: entry.reason, occurrenceKey: entry.occurrenceKey, linkRefs: entry.linkRefs,
    })),
    published: (ledger.unresolved && ledger.unresolved.evidence || []).map(entry => entry.reason),
    earlier: item('earlier@2026-11-20'),
    later: item('later@2026-12-10'),
    earlierRow: row('commitment:earlier'),
    laterRow: row('commitment:later'),
  };
}

function proveSavingsTagPotPrecedence() {
  // (a) The purchase carries the later item's category and the earlier item's tag.
  // Tag wins. Earlier unpaid 300 takes 300 of 700. Later unpaid 600 takes the remaining 400.
  assert.deepEqual(read(world({ date: '2026-10-12', tagIds: [201], earlierTag: true })), {
    goal: 'ready',
    links: ['category', 'category', 'tag'],
    evidence: [{ state: 'posted', reason: null, occurrenceKey: 'earlier@2026-11-20', linkRefs: ['link-2', 'link-3'] }],
    published: [],
    earlier: { paid: 30000, unpaid: 30000, reasons: [] },
    later: { paid: 0, unpaid: 60000, reasons: [] },
    earlierRow: { needed: 300, saved: 300 },
    laterRow: { needed: 600, saved: 400 },
  });

  // (b) Category only. The later category does not pick a pot. The later need is
  // unknown, so the pool is withheld. Earlier keeps need 600 and saved stays null.
  assert.deepEqual(read(world({ date: '2026-10-12', tagIds: [] })), {
    goal: 'unavailable',
    links: ['category', 'category'],
    evidence: [{ state: 'unresolved', reason: 'category-only-link', occurrenceKey: null, linkRefs: ['link-2'] }],
    published: ['category-only-link'],
    earlier: { paid: 0, unpaid: 60000, reasons: [] },
    later: { paid: null, unpaid: null, reasons: ['unresolved-evidence'] },
    earlierRow: { needed: 600, saved: null },
    laterRow: { needed: null, saved: null },
  });

  // (c) The later item's tag matches, and the purchase is inside the link window,
  // but the purchase date is before that item's anchorConfirmedAt. The category
  // on the same row must not fall through. Same withheld figures as (b).
  assert.deepEqual(read(world({ date: '2026-10-12', tagIds: [202], laterTag: true, anchor: '2026-10-13' })), {
    goal: 'unavailable',
    links: ['category', 'category', 'tag'],
    evidence: [{ state: 'unresolved', reason: 'before-item-life', occurrenceKey: null, linkRefs: ['link-2', 'link-3'] }],
    published: ['before-item-life'],
    earlier: { paid: 0, unpaid: 60000, reasons: [] },
    later: { paid: null, unpaid: null, reasons: ['unresolved-evidence'] },
    earlierRow: { needed: 600, saved: null },
    laterRow: { needed: null, saved: null },
  });

  // The life start is inclusive. A purchase dated on anchorConfirmedAt still charges the tagged item.
  // Earlier unpaid 600 takes 600 of 700. Later unpaid 300 takes the remaining 100.
  assert.deepEqual(read(world({ date: '2026-10-13', tagIds: [202], laterTag: true, anchor: '2026-10-13' })), {
    goal: 'ready',
    links: ['category', 'category', 'tag'],
    evidence: [{ state: 'posted', reason: null, occurrenceKey: 'later@2026-12-10', linkRefs: ['link-2', 'link-3'] }],
    published: [],
    earlier: { paid: 0, unpaid: 60000, reasons: [] },
    later: { paid: 30000, unpaid: 30000, reasons: [] },
    earlierRow: { needed: 600, saved: 600 },
    laterRow: { needed: 300, saved: 100 },
  });
}

module.exports = { proveSavingsTagPotPrecedence };

if (require.main === module) proveSavingsTagPotPrecedence();
