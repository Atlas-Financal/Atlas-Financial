'use strict';
const { grouped, nativeRefundGroup } = require('./ledger-simulator/savings-refund-posting');

// Tagged-spend tally on a savings item's bar (invented data only).
// The ledger's Paid (P = N + C - X) keeps its coverage/pending holds; the
// plain tally (spent, no stronger than calculated) sums resolved tagged
// purchases in the packet — posted and pending, a pending row counted once
// with its posted twin by the observer — minus posted tagged refunds,
// through two weeks after the item's own date, and reaches the bar as
// commitmentCost.taggedSpend even while Paid is withheld. It counts TAG
// evidence only, labels pending purchases as pending, is withheld (never a
// partial amount or zero) when the link's history is not complete in the
// packet. It never relieves need, backing or Still to fund.
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const { fixture, observe, raw, link } = require('./test-savings-link-foundation');
const NEAR = 'near@2026-10-21';
const cents = fact => fact.cents;

function tagged(txs, links) {
  const x = fixture();
  x.map.savingsLinks.links = links || [link('tag')];
  x.payload.transactions = txs;
  return x;
}
const ledgerOf = x => {
  const packet = observe(x);
  return { packet, ledger: F.savingsItemLedger(x.plan, x.asOf, { ...x.opts, currentPeriodActuals: packet }) };
};
const item = ledger => ledger.items.find(row => row.occurrenceKey === NEAR);
const costOf = (x, packet = observe(x)) => {
  const advice = F.recommend(x.plan, x.asOf, { ...x.opts, currentPeriodActuals: packet, debts: [] });
  const pub = F.savingsFundingPublication(advice.savingsFunding, { asOf: x.asOf, advice });
  const items = [...(advice.savingsFunding.backing.items || []), ...(advice.savingsFunding.unresolved || [])];
  return { packet, advice, pub, item: items.find(row => row.key === NEAR) };
};
const bothLinked = txs => tagged(txs, [link('tag'), { ...link('tag', 'far', '2026-10-28'), tagId: 'invented-tag-far' }]);

{ // #2249: one explicitly resolved sibling cannot affect this item's zero.
  const other = raw({ status: 'unreviewed', tag_ids: ['invented-tag-far'] });
  const { item: near, pub } = costOf(bothLinked([other]));
  assert.deepEqual([near.commitmentCost.taggedSpend.status, near.commitmentCost.taggedSpend.amount], ['known', 0]);
  assert.equal(pub.rows.find(row => row.key === 'group:club').commitmentCost.taggedSpend.status, 'withheld');

  const partial = costOf(tagged([])).pub.rows.find(row => row.key === 'group:club');
  assert.equal(partial.commitmentCost.taggedSpend.status, 'withheld', 'one zero cannot stand for a partly tagged group');
  const complete = costOf(bothLinked([])).pub.rows.find(row => row.key === 'group:club');
  assert.equal(complete.commitmentCost.taggedSpend.amount, 0);
  const stale = tagged([]);
  stale.asOf = '2026-10-06';
  assert.equal(costOf(stale).item.commitmentCost.taggedSpend.status, 'withheld', 'an older clean packet is not a current zero');
}


{ // (a) complete coverage: a posted purchase already showed as Paid and tally.
  const { ledger } = ledgerOf(tagged([raw()]));
  assert.deepEqual([cents(item(ledger).paid), cents(item(ledger).spent), item(ledger).spent.trust], [1234, 1234, 'calculated']);
  const { item: costItem, pub } = costOf(bothLinked([raw()]));
  assert.equal(costItem.commitmentCost.taggedSpend.amount, 12.34);
  assert.equal(costItem.commitmentCost.confirmedLinkedPaid.amount, 12.34);
  assert.equal(pub.rows.find(row => row.key === 'group:club').commitmentCost.taggedSpend.amount, 12.34,
    'with one tag per item, the group bar aggregates each item tally once');
}
{ // (b) across a pay-period boundary within the window: the tally is not
  // reset by the period. When the window rolls past the link start, rows
  // before it are gone from the packet: the tally is WITHHELD (unknown, not a
  // partial amount and not zero), whether or not a stale row is still in the
  // input; Paid is withheld the same way.
  const x = tagged([raw()]);
  x.asOf = '2026-11-05';
  x.payload.transactionWindow = { startDate: '2026-10-02', endDate: '2026-11-05', complete: true, hasMore: false };
  assert.equal(cents(item(ledgerOf(x).ledger).spent), 1234, 'complete window keeps the earlier purchase');
  for (const txs of [[raw()], []]) {
    const rolled = tagged(txs);
    rolled.asOf = '2026-11-05';
    rolled.payload.transactionWindow = { startDate: '2026-10-30', endDate: '2026-11-05', complete: true, hasMore: false };
    const held = item(ledgerOf(rolled).ledger);
    assert.deepEqual([cents(held.paid), cents(held.spent), held.spent.trust], [null, null, 'unknown'],
      'a rolled window withholds the tally: never a partial amount, never zero');
  }
  // The same tag link with a complete window and genuinely no tagged rows is a known zero.
  const none = tagged([]);
  assert.equal(cents(item(ledgerOf(none).ledger).spent), 0);
  const { item: rolledCost } = costOf((() => { const r = tagged([]); r.asOf = '2026-11-05';
    r.payload.transactionWindow = { startDate: '2026-10-30', endDate: '2026-11-05', complete: true, hasMore: false }; return r; })());
  assert.deepEqual(rolledCost.commitmentCost.taggedSpend,
    { status: 'withheld', amount: null, range: null, reason: 'tag-tally-withheld' },
    'a withheld tally reaches the bar as its own state: no amount, never zero');
}
{ // (c) pending with a posted twin counts once; pending alone counts as tally.
  const twin = tagged([raw({ id: 'invented-pending', is_pending: true }), raw()]);
  const twinLedger = ledgerOf(twin);
  assert.equal(twinLedger.packet.savingsLinks.evidence.length, 1, 'the observer counts the twin once');
  assert.deepEqual([cents(item(twinLedger.ledger).paid), cents(item(twinLedger.ledger).spent)], [1234, 1234]);
  assert.equal(item(twinLedger.ledger).spent.pendingCents, 0, 'the posted twin is not also counted as pending');
  const pending = tagged([raw({ is_pending: true })]);
  const held = item(ledgerOf(pending).ledger);
  assert.equal(cents(held.paid), 1234, 'OD-089: a sorted pending charge counts as paid');
  assert.equal(cents(held.spent), 1234, 'the tally counts the pending purchase');
  assert.equal(held.spent.pendingCents, 1234, 'and labels it pending');
  const { item: costItem } = costOf(pending);
  assert.equal(costItem.commitmentCost.confirmedLinkedPaid.amount, 12.34, 'the row Paid fact counts the pending charge');
  const { recon, ...fact } = costItem.commitmentCost.taggedSpend;
  assert.deepEqual(fact, { status: 'known', amount: 12.34, range: null, pendingAmount: 12.34, hasPurchases: true });
  assert.deepEqual(recon.map(row => [row.date, row.amount, row.pending]), [['2026-10-03', 12.34, true]]);
}
{ // Unusable tagged amounts in the packet cannot publish a subtotal or a zero row.
  for (const [amount, pending] of [[-5.001, false], [-5.001, true], [null, false], ['-5.00', true]]) {
    const x = tagged([raw({ amount: '20.00' }),
      raw({ id: 'invented-invalid-refund', date: '2026-10-04', amount: '-5.00', is_pending: pending })]);
    const packet = observe(x);
    const refund = packet.savingsLinks.evidence.find(row => row.direction === 'refund');
    packet.transactions.find(row => row.id === refund.transactionRef).amount = amount;
    const { pub, item: costItem } = costOf(x, packet);
    assert.equal(F.savingsLinkTarget.taggedEvidence(x.plan, x.asOf, packet), null);
    assert.equal(costItem.commitmentCost.taggedSpend, undefined);
    assert.equal(pub.rows.find(row => row.key === 'group:club').commitmentCost.taggedSpend, undefined);
  }
}
{ // The same tag can qualify display while the legacy anchor/pool gate holds.
  const x = tagged([...grouped([raw({ amount: '105.00' }),
    raw({ id: 'made-up-resolved-refund', date: '2026-10-04', amount: '-25.00' })]),
    raw({ id: 'made-up-pending-refund', date: '2026-10-04', amount: '-5.00', is_pending: true }),
    raw({ id: 'made-up-unmatched', date: '2026-10-04', amount: '10.00', tag_ids: ['invented-tag-other'] })]);
  x.map.savingsLinks.anchorRevision = 99;
  x.plan.savingsEarmarks.history = [];
  x.plan.savingsEarmarks.pools[0].goalRefs = [];
  const { packet, item: costItem, pub } = costOf(x);
  const shared = F.savingsLinkTarget.taggedEvidence(x.plan, x.asOf, packet);
  assert.equal(F.savingsLinkTarget.taggedEvidence(x.plan, undefined, packet), null);
  assert.deepEqual(shared.links.map(link => [link.occurrenceKey, link.status, link.history]), [[NEAR, 'linked', 'complete']]);
  assert.deepEqual(shared.evidence.map(row => [row.occurrenceKey, row.direction, row.state]), [
    [NEAR, 'charge', 'posted'], [NEAR, 'refund', 'posted'], [NEAR, 'refund', 'pending'],
  ]);
  assert.ok(packet.savingsLinks.evidence.every(row => row.state === 'unresolved'));
  assert.deepEqual(packet.transactions
    .filter(tx => F.classifyCurrentPeriodTransaction(tx, x.plan, { packet }).kind === 'savings-item')
    .map(tx => tx.id), shared.evidence.map(row => row.transactionRef));
  const spend = costItem.commitmentCost.taggedSpend;
  assert.deepEqual([spend.amount, spend.pendingAmount, spend.pendingRefundAmount], [80, undefined, 5]);
  assert.deepEqual(spend.recon.map(tx => [tx.amount, tx.pending]), [[105, false], [-25, false], [-5, true]]);
  assert.doesNotMatch(JSON.stringify(spend.recon), /invented-tag|made-up-(?:twin|resolved-refund|pending-refund)|providerTransactionId/);
  assert.equal(costItem.commitmentCost.confirmedLinkedPaid.status, 'unconfigured');
  assert.equal(costItem.commitmentCost.unpaidCost.status, 'unconfigured');
  assert.equal(pub.rows.find(row => row.key === 'group:club').commitmentCost.taggedSpend.amount, 80,
    'a visible group includes the member with a tag');
  const oldPacket = structuredClone(packet);
  for (const row of oldPacket.savingsLinks.evidence) delete row.tagPostingState;
  const oldAdvice = F.recommend(x.plan, x.asOf, { ...x.opts, currentPeriodActuals: oldPacket, debts: [] });
  const old = oldAdvice.savingsFunding.rows.find(row => row.key === 'group:club');
  const newRow = pub.rows.find(row => row.key === 'group:club');
  for (const field of ['saved', 'needed', 'stillToFund', 'thisPeriod']) assert.deepEqual(newRow[field], old[field], field);
}
{ // A tagged unresolved transfer is scoped to its own exact item.
  const x = bothLinked([raw(), raw({ id: 'made-up-transfer', kind: 'transfer', tag_ids: ['invented-tag-far'] })]);
  const { ledger } = ledgerOf(x);
  assert.deepEqual(item(ledger).spent.recon.map(row => row.amount), [12.34]);
  assert.equal(ledger.items.find(row => row.occurrenceKey === 'far@2026-10-28').spent.withheld, true);
}
{ // The Savings list carries only the allowed display fields from Budget's projection.
  const read = notes => costOf(tagged([raw({ notes }),
    raw({ id: 'invented-unmarked-note', date: '2026-10-04', amount: '2.00', notes: 'Invented unmarked text' })]))
    .item.commitmentCost.taggedSpend;
  const withNote = read('item: Invented exhibit\nInvented second line');
  const withoutNote = read(undefined);
  const [marked, unmarked] = withNote.recon;
  const keys = ['amount', 'date', 'displayedPayee', 'id', 'originalMerchant', 'pending'];
  assert.deepEqual(Object.keys(marked).sort(), [...keys, 'displayedNote'].sort());
  assert.deepEqual(Object.keys(unmarked).sort(), keys);
  assert.equal(marked.displayedNote, 'Invented exhibit');
  const { displayedNote, ...markedWithoutNote } = marked;
  assert.deepEqual({ ...withNote, recon: [markedWithoutNote, unmarked] }, withoutNote);
}
{ // A configured group tag selects its unique native occurrence by date.
  const x = tagged([raw()], [{ ...link('tag'), goalRef: { kind: 'group', id: 'club' } }]);
  const { packet, pub } = costOf(x);
  assert.equal(F.savingsLinkTarget.taggedEvidence(x.plan, x.asOf, packet).links[0].occurrenceKey, NEAR);
  assert.equal(pub.rows.find(row => row.key === 'group:club').commitmentCost.taggedSpend.amount, 12.34);
  x.plan.commitments.find(row => row.id === 'far').date = '2026-10-21';
  const ambiguous = observe(x);
  assert.equal(F.savingsLinkTarget.taggedEvidence(x.plan, x.asOf, ambiguous).evidence[0].state, 'unresolved');
}
{ // (d) tagged refunds: a posted refund nets; a pending refund does not yet.
  const posted = tagged(grouped([raw({ id: 'c1', amount: '100.00' }), raw({ id: 'r1', amount: '-30.00', date: '2026-10-04' })]));
  assert.deepEqual([cents(item(ledgerOf(posted).ledger).paid), cents(item(ledgerOf(posted).ledger).spent)], [7000, 7000]);
  const returned = tagged(grouped([raw(), raw({ id: 'made-up-full-refund', amount: '-12.34', date: '2026-10-04' })]));
  const returnedSpend = costOf(returned).item.commitmentCost.taggedSpend;
  assert.deepEqual([returnedSpend.amount, returnedSpend.hasPurchases, returnedSpend.recon.length],
    [0, true, 2], 'a returned purchase still opens the signed rows at a net of zero');
  const pendingRefund = tagged([raw({ id: 'c1', amount: '100.00' }), raw({ id: 'r1', amount: '-30.00', date: '2026-10-04', is_pending: true })]);
  const held = item(ledgerOf(pendingRefund).ledger);
  assert.deepEqual([cents(held.paid), cents(held.spent)], [10000, 10000], 'a pending refund is never credited: Paid and the tally stay at the posted charge');
  assert.equal(held.spent.pendingRefundCents, 3000, 'the un-netted pending refund is labelled');
}
{ // The tally stops two weeks after the item's own date (2026-10-21 + 14d),
  // even when the link interval runs longer; an unresolved row hides it.
  const links = [{ ...link('tag'), effectiveThrough: '2026-12-31' }];
  const late = tagged([raw({ id: 'late', date: '2026-11-02', amount: '20.00' })], links);
  late.asOf = late.data.meta.asOf = '2026-11-04'; late.payload.fetchedAt = '2026-11-04T12:00:00.000Z';
  late.payload.transactionWindow = { startDate: '2026-10-02', endDate: '2026-11-04', complete: true, hasMore: false };
  assert.equal(cents(item(ledgerOf(late).ledger).spent), 2000, '2026-11-02 is within two weeks of 2026-10-21');
  const beyond = tagged([raw({ id: 'late', date: '2026-11-05', amount: '20.00' })], links);
  beyond.asOf = beyond.data.meta.asOf = '2026-11-05'; beyond.payload.fetchedAt = '2026-11-05T12:00:00.000Z';
  beyond.payload.transactionWindow = { startDate: '2026-10-02', endDate: '2026-11-05', complete: true, hasMore: false };
  assert.equal(cents(item(ledgerOf(beyond).ledger).spent), 0, '2026-11-05 is past the two-week tally window');
  beyond.payload.transactions.push(raw({ id: 'made-up-cutoff', date: '2026-11-04', amount: '9.00' }),
    raw({ id: 'made-up-late-transfer', date: '2026-11-05', kind: 'transfer' }));
  const boundary = item(ledgerOf(beyond).ledger).spent;
  assert.deepEqual([boundary.cents, boundary.recon.map(row => row.date)], [900, ['2026-11-04']],
    'the cutoff is inclusive and later unresolved rows stay outside it');
  const unresolved = tagged([raw({ kind: 'transfer' })]);
  assert.equal(cents(item(ledgerOf(unresolved).ledger).spent), null, 'unresolved evidence never earns a tally');
}
{ // Two configured tags for one occurrence make the exact target ambiguous.
  const x = tagged([raw()], [link('tag'), { ...link('tag'), tagId: 'invented-second-tag' }]);
  const { packet, ledger } = ledgerOf(x);
  assert.equal(item(ledger).spent.withheld, true);
  assert.equal(F.savingsLinkTarget.taggedEvidence(x.plan, x.asOf, packet).evidence[0].state, 'unresolved');
}
{ // A tag's display cutoff cannot resolve a conflict between two exact tag hits.
  const x = tagged([
    raw(),
    raw({ id: 'invented-two-tags', date: '2026-11-06', amount: '19.00', tag_ids: ['invented-tag', 'invented-far-tag'] }),
  ], [
    { ...link('tag'), effectiveThrough: '2026-12-31' },
    { ...link('tag', 'far', '2026-11-10'), tagId: 'invented-far-tag', effectiveThrough: '2026-12-31' },
  ]);
  x.plan.commitments.find(row => row.id === 'far').date = '2026-11-10';
  x.asOf = x.data.meta.asOf = '2026-11-06';
  x.payload.fetchedAt = '2026-11-06T12:00:00.000Z';
  x.payload.transactionWindow = { startDate: '2026-10-02', endDate: x.asOf, complete: true, hasMore: false };
  const { packet, advice } = costOf(x);
  const shared = F.savingsLinkTarget.taggedEvidence(x.plan, x.asOf, packet);
  const conflict = shared.evidence.find(row => row.date === x.asOf);
  assert.deepEqual([conflict.state, conflict.reason, conflict.occurrenceKey, conflict.linkRefs],
    ['unresolved', 'conflicting-links', null, ['link-1', 'link-2']]);
  const items = [...advice.savingsFunding.backing.items, ...advice.savingsFunding.unresolved];
  assert.equal(items.find(row => row.key === NEAR).commitmentCost.taggedSpend.amount, 12.34,
    'a later conflict cannot remove a finished tally');
  assert.equal(items.find(row => row.key === 'far@2026-11-10').commitmentCost.taggedSpend.status, 'withheld');
  x.payload.transactions[1].tag_ids = ['invented-far-tag'];
  const single = observe(x);
  const qualified = F.savingsLinkTarget.taggedEvidence(x.plan, x.asOf, single).evidence.find(row => row.date === x.asOf);
  assert.deepEqual([qualified.state, qualified.occurrenceKey], ['posted', 'far@2026-11-10']);
}
{ // OD-061/062 explicitly close this one native occurrence on Jan 10.
  const seasonal = (id, through = '2027-01-10') => {
    const x = tagged([
      raw({ date: '2026-12-26', amount: '20.00' }),
      raw({ id: 'invented-jan-10-refund', date: '2027-01-10', amount: '-5.00' }),
      raw({ id: 'invented-jan-11-charge', date: '2027-01-11', amount: '9.00' }),
    ], [{ ...link('tag', id, '2026-12-25'), effectiveFrom: '2026-12-20', effectiveThrough: through }]);
    if (through >= '2027-01-10') x.payload.transactions.push(nativeRefundGroup(x.payload.transactions.slice(0, 2)));
    x.asOf = x.data.meta.asOf = '2027-01-11';
    x.payload.fetchedAt = '2027-01-11T12:00:00.000Z';
    x.payload.transactionWindow = { startDate: '2026-12-20', endDate: x.asOf, complete: true, hasMore: false };
    Object.assign(x.plan.commitments[0], { id, date: '2026-12-25', label: 'Invented winter item' });
    x.plan.savingsEarmarks.pools[0].goalRefs[0].id = id;
    x.plan.savingsEarmarks.history[0].pools[0].allocations[0].goalRef.id = id;
    const { packet, advice } = costOf(x);
    const row = [...advice.savingsFunding.backing.items, ...advice.savingsFunding.unresolved]
      .find(item => item.key === id + '@2026-12-25');
    const evidence = F.savingsLinkTarget.taggedEvidence(x.plan, x.asOf, packet);
    return { row, evidence, packet };
  };
  const special = seasonal('christmas-2026');
  const spend = special.row.commitmentCost.taggedSpend;
  assert.equal(special.evidence.links[0].effectiveThrough, '2027-01-10');
  assert.deepEqual([spend.amount, spend.recon.map(row => row.date)], [15, ['2026-12-26', '2027-01-10']]);
  assert.equal(special.row.commitmentCost.confirmedLinkedPaid.amount, 15, 'the incumbent still reads its own link interval');
  const ordinary = seasonal('near');
  assert.equal(ordinary.evidence.links[0].effectiveThrough, '2027-01-08');
  assert.deepEqual([ordinary.row.commitmentCost.taggedSpend.amount, ordinary.row.commitmentCost.confirmedLinkedPaid.amount], [20, 15]);
  const shorter = seasonal('christmas-2026', '2027-01-06');
  assert.equal(shorter.evidence.links[0].effectiveThrough, '2027-01-06');
  for (const configuredEnd of ['2027-01-11', '2027-01-31']) {
    const broader = seasonal('christmas-2026', configuredEnd);
    assert.equal(broader.evidence.links[0].effectiveThrough, '2027-01-10');
    assert.deepEqual(broader.row.commitmentCost.taggedSpend, spend);
  }
}
{ // Tagged rows leave Household Budget and Other Spending in every state.
  for (const txs of [[raw()], [raw({ is_pending: true })],
    grouped([raw({ id: 'c1', amount: '100.00' }), raw({ id: 'r1', amount: '-30.00', date: '2026-10-04' })])]) {
    const x = tagged(txs), packet = observe(x);
    for (const tx of packet.transactions.filter(row => !row.isGroup)) {
      const cls = F.classifyCurrentPeriodTransaction(tx, x.plan, { packet, currentPeriodActuals: packet });
      assert.equal(cls.kind, 'savings-item');
      assert.equal(cls.householdSpending, false);
    }
  }
}
async function provePreviousDayAbsenceProof() {
  const { world, acquire, observe, pending, posted } = require('./ledger-simulator/savings-dated-purchase');
  const acquiredAt = '2026-10-15T18:00:00.000Z';
  const w = world([pending, posted]);
  const spent = p => {
    const { data, cost } = observe(w, p);
    assert.equal(data.meta.asOf, '2026-10-14', 'the opening follows the previous bank day');
    return cost.taggedSpend.recon.map(row => [row.amount, row.pending]);
  };
  const { payload } = await acquire(w, [], false, acquiredAt);
  assert.deepEqual(spent(payload), [[100, false]],
    'the original acquisition proves the pending copy was absent, leaving one posted purchase');

  const twoRows = [[100, true], [100, false]];
  for (const wrongStamp of ['2026-10-14T18:00:00.000Z', '2026-10-15T18:00:01.000Z']) {
    const mismatched = { ...payload, transactions: payload.transactions.map(row =>
      row.is_pending ? { ...row, atlasPendingAbsentAt: wrongStamp } : row) };
    assert.deepEqual(spent(mismatched), twoRows, 'a stamp from another read cannot erase a pending purchase');
  }
  const forged = { ...pending, atlasPendingAbsentAt: acquiredAt };
  const stillOpen = await acquire(world([forged, posted]), [forged], false, acquiredAt);
  assert.deepEqual(spent(stillOpen.payload), twoRows,
    'a provider row asserting its own absence stays pending when the open query includes it');
}

// The previous-day proof reuses the simulator scenario helpers, which reach the
// browser harness, so it runs only where Playwright is installed (the hosted
// npm test runner has none; the simulator gate covers the same scenarios there).
const hasPlaywright = (() => { try { require.resolve('playwright'); return true; } catch { return false; } })();
if (!hasPlaywright) {
  console.log('Savings tagged-spend tally passed (previous-day authorization evidence: skipped, Playwright not installed).');
} else {
  provePreviousDayAbsenceProof().then(() => {
    console.log('Savings tagged-spend tally and previous-day authorization evidence passed.');
  }).catch(error => { console.error(error); process.exitCode = 1; });
}

{ // #2296: a withheld Spent says why (unreviewed rows in the item's dates, with the count) and an item no Savings pool names
  // says so for Funded. Wording only: the hold, every figure and every trust tag are unchanged.
  const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
  const sandbox = { console, URLSearchParams, Intl, Map, WeakMap, Number, String, Object, Array, JSON, Math, Date, location: { search: '' },
    module: { exports: {} }, document: { addEventListener() {}, createElement: () => ({ style: {}, classList: { add() {}, remove() {} }, setAttribute() {}, appendChild() {}, addEventListener() {} }), head: { appendChild() {} }, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
      documentElement: { classList: { add() {}, remove() {}, toggle() {} }, style: {} }, body: { classList: { add() {}, remove() {}, toggle() {} }, style: {}, appendChild() {} } } };
  sandbox.window = sandbox; sandbox.globalThis = sandbox; vm.createContext(sandbox);
  for (const f of ['shell', 'waterfall', 'credit', 'sheet', 'cards']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', `public/stack-${f}.js`), 'utf8'), sandbox);
  const world = (extra, unnamed, key = ':near', mutate) => {
    const x = tagged([raw(), ...extra]);
    if (unnamed) {
      x.plan.commitments.forEach(c => { if (c.id === 'near') { c.sinkingFund = true; delete c.group; } });
      x.plan.savingsEarmarks.pools[0].goalRefs = [{ kind: 'commitment', id: 'far' }];
      x.plan.savingsEarmarks.history = [];
      x.data.plan = x.plan;
    }
    const packet = observe(x);
    if (mutate) mutate(packet);
    const advice = F.recommend(x.plan, x.asOf, { ...x.opts, currentPeriodActuals: packet, debts: [] });
    const view = advice.payPeriodViews.find(v => v.timelineRole === 'current');
    const detail = view.stackSummary.savings.details.find(d => d.key.endsWith(key));
    const html = sandbox.StackSheet.html({ recommendation: advice, selectedPeriodKey: view.start,
      data: { meta: { asOf: x.asOf }, plan: x.plan, liveOverlay: { currentPeriodActuals: packet } }, Forecast: F }, 'savings:' + detail.key);
    return { detail, html };
  };
  const two = [raw({ id: 'invented-2', status: 'unreviewed', tag_ids: [], amount: '20.00', date: '2026-10-04' }),
    raw({ id: 'invented-3', status: 'unreviewed', tag_ids: [], amount: '-5.00', date: '2026-10-05' })];
  const held = world(two, true);
  const spend = held.detail.commitmentCost.taggedSpend;
  assert.deepEqual([spend.status, spend.amount, spend.reason, spend.unreviewedCount], ['withheld', null, 'unreviewed-in-window', 2],
    'the hold names its cause and counts the rows');
  assert.match(held.html, /Spending can.t be confirmed yet: 2 transactions in this item.s dates are still unreviewed in Lunch Money\./);
  assert.match(held.html, /This item isn.t assigned to a Savings pool yet\./);
  assert.equal(held.detail.poolAssigned, false);
  assert.doesNotMatch(held.html, /Spending could not be confirmed|Funding could not be confirmed/);
  const one = world(two.slice(0, 1), true);
  assert.match(one.html, /1 transaction in this item.s dates is still unreviewed/);
  // A reviewed row the observer flags as an ambiguous pending/posted twin holds the tally too, but it is not "unreviewed in Lunch
  // Money": generic reason, no count; an unreviewed row beside it does not turn the count back on (it would misdescribe the twin).
  const twin = raw({ id: 'invented-twin', amount: '9.00', date: '2026-10-04' });
  for (const rows of [[twin], [two[0], twin]]) {
    const vague = world(rows, true, ':near', packet => { packet.transactions.find(tx => tx.amount === 9).pendingPostedAmbiguous = true; });
    const vagueSpend = vague.detail.commitmentCost.taggedSpend;
    assert.deepEqual([vagueSpend.status, vagueSpend.amount, vagueSpend.reason, vagueSpend.unreviewedCount], ['withheld', null, 'tag-tally-withheld', undefined],
      'a hold not proved to be unreviewed rows in the dates keeps the generic reason');
    assert.match(vague.html, /Spending could not be confirmed for this item\./);
    assert.doesNotMatch(vague.html, /still unreviewed/);
  }
  // Nothing else moved: a reviewed world still shows the known Spent and no pool wording for a named item.
  const clean = world([], false, 'group:club');
  assert.equal(clean.detail.commitmentCost.taggedSpend.status, 'known');
  assert.equal(clean.detail.poolAssigned, undefined);
  assert.doesNotMatch(clean.html, /Savings pool yet|unreviewed/);
}
