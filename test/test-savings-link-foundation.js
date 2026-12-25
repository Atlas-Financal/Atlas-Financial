'use strict';
const { stripUnconfirmedBills } = require('./lib/unconfirmed-bills-addition');
const { stripPaydaySchedule: stripPayday } = require('./lib/payday-schedule-addition');
const { stripBankCheck } = require('./lib/bank-check-addition');
const { stripUpcomingAnnualBills } = require('./lib/upcoming-annual-bills-addition');
const stripPaydaySchedule = advice => { const out = stripBankCheck(stripPayday(advice).advice); stripUpcomingAnnualBills(out.advice); return out; };
// FOUNDATION — NOT COMPLETION. All identities, dates and values are invented.
// This suite blocks attribution/privacy regressions; it grants no activation.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const F = require('../public/forecast');
const O = require('../scripts/provider-observe');
const fx = require('./fixtures/savings-daily-allocation-contract');
const root = path.resolve(__dirname, '..');
const clone = structuredClone;
// Owner ruling 2026-12-18 (TL-confirmed, 18.14a): a world with no information about one of the five cards
// Atlas always looks for is given invented zero-balance cards (test/lib/invented-card-evidence.js); its assertions stay as written.
// The pantry-fixture's as-of day dates the invented balances. Both engines (current and the frozen older one) receive the same debts.
const { withInventedCards } = require('./lib/invented-card-evidence');
const INVENTED_CARDS = withInventedCards(fx.fixture().asOf);
function fixture() {
  const x = fx.fixture();
  x.plan.savingsEarmarks.allocationPolicy = { order: 'due-date-first-combined-pool',
    effectiveFrom: '2026-10-05', source: 'Invented combined policy' };
  x.plan.savingsEarmarks.pools[0].goalRefs = [{ kind: 'commitment', id: 'near' }, { kind: 'commitment', id: 'far' }];
  x.plan.savingsEarmarks.history = [{ revision: 1, confirmedAt: '2026-10-02', source: 'Invented anchor confirmation',
    pools: [{ poolId: 'club-pool', allocations: [{ goalRef: { kind: 'commitment', id: 'near' }, amount: 40 }] }] }];
  x.data = { meta: { asOf: x.asOf }, plan: x.plan, debts: INVENTED_CARDS };
  x.map = { schema: 'atlas-provider-account-map/v1', provider: 'lunchmoney', scope: 'fixture', mappings: [
    { providerAccountId: 'invented-account-a', atlasRole: 'household-cash', canonical: { collection: 'cash', id: 'chequing-a' } },
    { providerAccountId: 'invented-account-b', atlasRole: 'household-cash', canonical: { collection: 'cash', id: 'chequing-b' } },
  ], savingsLinks: { version: 3, anchorRevision: 1, links: [link('category'), link('tag')] } };
  x.payload = { fetchedAt: '2026-10-05T12:00:00.000Z', accounts: [],
    transactionWindow: { startDate: '2026-10-02', endDate: x.asOf, complete: true, hasMore: false },
    pendingCoverage: { complete: true, basis: O.PENDING_COVERAGE_BASIS, hasMore: false, truncated: false },
    categories: [{ id: 'invented-category', name: 'Invented goal category' }],
    transactions: [raw()] };
  return x;
}
function link(kind, id = 'near', occurrenceDate = '2026-10-21') {
  return { [kind === 'category' ? 'categoryId' : 'tagId']: 'invented-' + kind,
    goalRef: { kind: 'commitment', id }, occurrenceDate,
    effectiveFrom: '2026-10-02', effectiveThrough: '2026-10-31' };
}
function raw(extra = {}) {
  return { id: 'invented-provider-tx', account_id: 'invented-account-a', date: '2026-10-03',
    amount: '12.34', currency: 'cad', status: 'reviewed', is_pending: false, category_id: 'invented-category',
    tag_ids: ['invented-tag'], payee: 'Invented merchant', ...extra };
}
function observe(x) {
  return O.observe({ provider: 'lunchmoney', payload: x.payload, accountMap: x.map, data: x.data,
    identity: { rules: [] }, fetchedAt: x.payload.fetchedAt }).currentPeriodActuals;
}
function evidence(x) { return observe(x).savingsLinks; }
function matches(x) { return evidence(x).evidence; }
function withoutLinks(value) {
  if (Array.isArray(value)) return value.map(withoutLinks);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([k]) => !['savingsLinks', 'savingsSpendReviewUncertain'].includes(k)).map(([k,v]) => [k, withoutLinks(v)]));
}
if (require.main === module) {
{
  const x = fixture(), before = JSON.stringify(x), p = observe(x);
  assert(p.savingsLinks, 'test-first: observer must carry canonical savings attribution');
  assert.equal(p.savingsLinks.mode, 'foundation');
  assert.equal(p.savingsLinks.version, 3);
  assert.equal(p.savingsLinks.anchorRevision, 1);
  assert.equal(p.savingsLinks.links.length, 2);
  assert.equal(p.savingsLinks.evidence.length, 1, 'one transaction, one attribution');
  assert.deepEqual(p.savingsLinks.evidence[0], { transactionRef: 'tx-1', date: '2026-10-03',
    linkRefs: ['link-1', 'link-2'], direction: 'charge', state: 'posted', reason: null,
    occurrenceKey: 'near@2026-10-21' });
  assert.equal(JSON.stringify(x), before, 'observation does not edit configuration, anchor or provider payload');
  assert(O.currentPeriodActualsLooksSanitized(p));
  assert.doesNotMatch(JSON.stringify(p.savingsLinks), /invented-(?:category|tag|account|provider|merchant)|categoryId|tagId|amount|payee/i);
  assert.doesNotMatch(JSON.stringify(p.transactions), /categoryId|tagIds|providerTransactionId/);
}
{
  const x = fixture(); x.map.savingsLinks.links[1] = link('tag', 'far', '2026-10-28');
  assert.equal(matches(x)[0].state, 'unresolved');
  assert.equal(matches(x)[0].reason, 'conflicting-links');
  assert.equal(matches(x)[0].occurrenceKey, null);
}
{
  // A2(4): an unresolved link keeps its published reason; attribution, figures and the publication stay untouched.
  // (The previous page's evidence display, which named the reason, was removed with that page, C1 S7.)
  for (const reason of ['native-target-unresolved', 'anchor-unconfirmed']) {
    const x = fixture();
    x.map.savingsLinks.links = [link('category', reason === 'native-target-unresolved' ? 'missing' : 'near')];
    if (reason === 'anchor-unconfirmed') {
      x.map.savingsLinks.anchorRevision = 2;
      delete x.plan.commitments[0].group;
    }
    const packet = observe(x);
    const advice = F.recommend(x.plan, x.asOf, { ...x.opts, currentPeriodActuals: packet, debts: INVENTED_CARDS });
    const pub = F.savingsFundingPublication(advice.savingsFunding, { asOf: x.asOf, advice });
    assert.equal(packet.savingsLinks.evidence[0].state, 'unresolved');
    assert.equal(packet.savingsLinks.evidence[0].reason, 'conflicting-links');
    assert.equal(packet.savingsLinks.evidence[0].occurrenceKey, null);
    assert.equal(F.classifyCurrentPeriodTransaction(packet.transactions[0], x.plan,
      { packet, currentPeriodActuals: packet }).kind, 'unclassified', 'no item attribution is earned');
  }
}
{
  const x = fixture(); x.map.savingsLinks.links[1].occurrenceDate = '2026-10-22';
  assert.equal(matches(x)[0].state, 'unresolved', 'a second occurrence cannot be silently chosen');
}
{
  const x = fixture(); x.map.savingsLinks.links.forEach(row => {
    row.goalRef = { kind: 'yearly-bill', id: 'home-cost' }; row.occurrenceDate = '2026-10-25';
  });
  x.map.savingsLinks.links[1].occurrenceDate = '2027-10-25';
  assert(evidence(x).links.every(row => row.status === 'linked'), 'both native annual occurrences exist');
  assert.equal(matches(x)[0].state, 'unresolved', 'two valid occurrences of one item are still a conflict');
}
{
  const x = fixture(); x.map.savingsLinks.version = 4;
  assert.equal(evidence(x).version, 4, 'the exact acquired mapping version is retained');
  x.plan.savingsEarmarks.history[0].confirmedAt = '2026-10-04';
  // A4a: no creation-date or anchor cutoff; covered history is evidence.
  assert.equal(matches(x)[0].state, 'posted', 'a purchase before the anchor confirmation is still item evidence');
  x.plan.savingsEarmarks.history[0].confirmedAt = '2026-10-06';
  assert.equal(matches(x)[0].state, 'unresolved', 'an anchor confirmed after the observation is not yet confirmed');
}
{
  // A4a: a later anchor does not erase a mapping that names a confirmed one.
  const x = fixture();
  x.plan.savingsEarmarks.history.push({ ...clone(x.plan.savingsEarmarks.history[0]), revision: 2, confirmedAt: '2026-10-04' });
  assert.equal(matches(x)[0].state, 'posted', 'the named confirmed anchor revision still resolves');
}
for (const mutate of [
  x => { x.map.savingsLinks.anchorRevision = 2; },
  x => { x.plan.savingsEarmarks.history.push({ ...clone(x.plan.savingsEarmarks.history[0]), revision: 1, confirmedAt: '2026-10-04' }); },
  x => { x.map.savingsLinks.links.forEach(l => { l.occurrenceDate = '2026-10-22'; }); },
  x => { x.map.savingsLinks.links.forEach(l => { l.goalRef.id = 'missing'; }); },
]) {
  const x = fixture(); mutate(x);
  assert.equal(matches(x)[0].state, 'unresolved', 'stale anchor or native target cannot qualify');
}
for (const extra of [ { is_pending: true }, { is_pending: undefined } ]) {
  const x = fixture(); x.payload.transactions = [raw(extra)];
  assert.equal(matches(x)[0].state, extra.is_pending === true ? 'pending' : 'unresolved');
}
for (const extra of [ { kind: 'transfer' }, { is_income: true }, { amount: '-12.34', is_income: true },
  { amount: '-12.34', kind: 'transfer' }, { amount: '0.00' },
  { exclude_from_totals: true }, { is_group: true }, { currency: 'usd' } ]) {
  const x = fixture(); x.payload.transactions = [raw(extra)];
  assert.equal(matches(x)[0].state, 'unresolved', 'nonconsumption, split parents and currency guards win');
}
{
  const x = fixture(); x.payload.transactions = [raw({ category_id: 'other-category', tag_ids: [],
    category_name: 'Invented goal category', payee: 'Invented near goal tournament' })];
  assert.deepEqual(matches(x), [], 'no category-name, merchant or broad category guessing');
  x.payload.transactions = [raw({ date: '2026-11-01' })];
  assert.deepEqual(matches(x), [], 'effective interval is exact');
  x.payload.transactions = [raw({ date: '2026-10-03T12:00:00Z' })];
  assert.deepEqual(matches(x), [], 'a non-calendar provider date cannot establish attribution');
}
{
  const x = fixture(); x.payload.transactions = [raw({ is_group: true }), raw({ id: 'invented-child', parent_id: 'invented-provider-tx' })];
  const p = matches(x);
  assert.equal(p.filter(e => e.state === 'posted').length, 1, 'split child survives, parent cannot consume');
}
{
  const x = fixture(); x.payload.transactions = [raw({ is_pending: true }), raw()];
  assert.equal(matches(x).length, 1, 'incumbent same-id pending replacement counts once');
  assert.equal(matches(x)[0].state, 'posted');
  // Dec 25, 2026: unlinked rows stay as evidence and withhold the item total. A proved link or cleared pending leaves 12.34 spent and 60 - 12.34 = 47.66 left.
  const pending = raw({ id: 'invented-pending', is_pending: true }), posted = raw();
  const readItem = () => {
    const packet = observe(x);
    const item = F.savingsItemLedger(x.plan, x.asOf, { ...x.opts, currentPeriodActuals: packet }).items
      .find(row => row.occurrenceKey === 'near@2026-10-21');
    return { evidence: packet.savingsLinks.evidence.map(e => [e.transactionRef, e.state]), item };
  };
  x.payload.transactions = [pending, posted];
  const unlinked = readItem();
  assert.deepEqual(unlinked.evidence, [['tx-1', 'pending'], ['tx-2', 'posted']]);
  assert.deepEqual([unlinked.item.spent.cents, unlinked.item.unpaid.cents, unlinked.item.reasons],
    [null, null, ['pending-twin-unresolved']], 'the unresolved item total is withheld');

  x.payload.transactions = [pending, { ...posted, pending_transaction_id: pending.id }];
  const linked = readItem();
  assert.deepEqual(linked.evidence, [['tx-1', 'posted']]);
  assert.deepEqual([linked.item.spent.cents, linked.item.unpaid.cents], [1234, 4766], 'a proved link counts 12.34 once');

  x.payload.transactions = [posted];
  const cleared = readItem();
  assert.deepEqual(cleared.evidence, [['tx-1', 'posted']]);
  assert.deepEqual([cleared.item.spent.cents, cleared.item.unpaid.cents], [1234, 4766], 'clearing pending leaves 12.34 spent and 47.66 left');
  // Two posted candidates for one pending is no pairing: the pending stays
  // pending evidence (its item reads Unknown), and no posted row stands in.
  x.payload.transactions = [raw({ id: 'invented-pending', is_pending: true }), raw(), raw({ id: 'invented-second' })];
  assert.deepEqual(matches(x).map(e => [e.transactionRef, e.state]), [['tx-1', 'pending'], ['tx-2', 'posted'], ['tx-3', 'posted']],
    'an unpaired pending is never replaced by a guess');
  x.payload.transactions = [raw({ id: 'invented-pending', is_pending: true,
    plaid_metadata: { transaction_id: 'invented-pending-plaid' } }),
  raw({ plaid_metadata: { transaction_id: 'invented-posted-plaid', pending_transaction_id: 'invented-pending-plaid' } })];
  assert.equal(matches(x).length, 1, 'incumbent directed provider replacement produces one surviving attribution');
  assert.equal(matches(x)[0].state, 'posted');
}
for (const mutate of [
  m => { m.savingsLinks.version = 0; },
  m => { m.savingsLinks.links[0].tagId = 'invented-tag'; },
  m => { m.savingsLinks.links[0].effectiveFrom = '2026-02-30'; },
  m => { m.savingsLinks.links[0].amount = 12; },
]) {
  const x = fixture(); mutate(x.map);
  assert.throws(() => observe(x), /savings-links-invalid/);
}
{
  // Load current-main independently. The no-link publication must stay
  // byte-identical; the linked one moves exactly by the item effects.
  const baseSource = execFileSync('git', ['show', 'ce9ab5193d3c173f8a74c969a08f38f3ce4d7af5:public/forecast.js'],
    { cwd: root, encoding: 'utf8', maxBuffer: 4000000 });
  const baseContext = { module: { exports: {} }, exports: {}, console };
  vm.runInNewContext(baseSource, baseContext);
  const base = baseContext.module.exports;
  const x = fixture(), p = observe(x), noLink = clone(x); delete noLink.map.savingsLinks;
  const plain = observe(noLink);
  assert.ok(p.transactions.every(tx => tx.savingsSpendReviewUncertain === false), 'reviewed linked fixture carries the one authorized bit');
  assert.ok(plain.transactions.every(tx => !Object.hasOwn(tx, 'savingsSpendReviewUncertain')), 'unlinked observations retain their prior shape');
  assert.deepEqual(withoutLinks(p), plain, 'outside the authorized leaves the observer fields are identical');
  const Module = require('node:module');
  const oldObserver = new Module(path.join(root, 'scripts/provider-observe.base.js'), module);
  oldObserver.filename = path.join(root, 'scripts/provider-observe.base.js');
  oldObserver.paths = Module._nodeModulePaths(path.join(root, 'scripts'));
  oldObserver._compile(execFileSync('git', ['show', 'ce9ab5193d3c173f8a74c969a08f38f3ce4d7af5:scripts/provider-observe.js'],
    { cwd: root, encoding: 'utf8', maxBuffer: 4000000 }), oldObserver.filename);
  const input = { provider: 'lunchmoney', payload: noLink.payload, accountMap: noLink.map,
    data: noLink.data, identity: { rules: [] }, fetchedAt: noLink.payload.fetchedAt };
  // One exact authorized addition (C1/N2): the packet now carries `syncEvidence`, a list of
  // field-name booleans per contributing account. Nothing else may differ from the old observer.
  const fresh = JSON.parse(JSON.stringify(O.observe(input)));
  assert.ok(Array.isArray(fresh.currentPeriodActuals.syncEvidence), 'the authorized syncEvidence leaf is present');
  delete fresh.currentPeriodActuals.syncEvidence;
  // Second exact authorized addition (dog food Lunch Money link): normalized rows carry
  // the v2 recurring_id. This fixture links no recurring item, so every value is null.
  for (const field of ['transactions', 'collapsedTransactions']) {
    for (const tx of fresh[field] || []) {
      assert.ok(Object.hasOwn(tx, 'recurringId') && tx.recurringId === null, 'the authorized recurringId leaf is null here');
      delete tx.recurringId;
    }
  }
  const historical = JSON.parse(JSON.stringify(oldObserver.exports.observe(input)));
  // Authorized addition (rank 18, unproven Transfer / Payment debits): the packet carries the
  // card-minimum owner export's status. This fixture has no durable card-minimum record, so the
  // status follows the derived minimum packet alone, read from the independently loaded
  // observer's own report: a calendar-dated packet is 'available', an undated one 'unavailable'.
  assert.ok(!(noLink.data.plan.obligations || []).some(row => row && row.sentPayments != null),
    'this fixture carries no durable card-minimum record');
  const derivedAsOf = historical.cardMinimumCategoryEvidence && historical.cardMinimumCategoryEvidence.asOf;
  const dated = typeof derivedAsOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(derivedAsOf);
  assert.equal(fresh.currentPeriodActuals.cardMinimumOwnership, dated ? 'available' : 'unavailable',
    'the authorized card-minimum ownership status matches the derived packet');
  assert.ok((fresh.currentPeriodActuals.transactions || []).every(tx => !Object.hasOwn(tx, 'cardMinimumOwned')),
    'no row is stamped owned without an owner record');
  delete fresh.currentPeriodActuals.cardMinimumOwnership;
  // Grok Bot (#1149 condition 3): the undated derived packet is named as unreadable.
  assert.deepEqual(fresh.currentPeriodActuals.cardMinimumUnreadable,
    dated ? undefined : [{ label: null, what: 'ledger minimum links' }], 'the authorized unreadable naming');
  delete fresh.currentPeriodActuals.cardMinimumUnreadable;
  // The derived packet's disagreements list comes from scripts/card-minimum-category.js, which the
  // historical observer also loads, so both reports carry it; no owner record, so it is empty.
  assert.deepEqual(fresh.cardMinimumCategoryEvidence.disagreements, [], 'no owner record, so no disagreement');
  // New Lunch Money categories (OD-091) add exactly two things that only name a category: the discovery block and a
  // reference on a row in a discovered category. Everything else is the pre-change shape.
  assert.ok(fresh.currentPeriodActuals.categoryDiscovery, 'control: the discovery block is published');
  delete fresh.currentPeriodActuals.categoryDiscovery;
  for (const tx of fresh.currentPeriodActuals.transactions || []) delete tx.categoryRef;
  assert.deepEqual(fresh, historical,
    'no-link entire observer report retains the independently loaded pre-change shape');
  const opts = { ...x.opts, currentPeriodActuals: p, debts: INVENTED_CARDS };
  const a = F.recommend(x.plan, x.asOf, opts);
  const baseline = base.recommend(x.plan, x.asOf, { ...opts, currentPeriodActuals: plain });
  // A4b enables the effects (this control was the A4a/#829 inactive guard).
  // Hand ledger: pool 95 + 24 = 119; the linked 12.34 posted charge makes
  // near 60 - 12.34 = 47.66; need-date order near 47.66, home-cost 24, far
  // 119 - 71.66 = 47.34 of 170. The purchase is the item's, not Household.
  assert.deepEqual(a.savingsFunding.backing.items.map(i => [i.key, i.needed, i.saved]),
    [['near@2026-10-21', 47.66, 47.66], ['home-cost@2026-10-25', 24, 24], ['far@2026-10-28', 170, 47.34]],
    'the linked charge relieves its item once and the pool follows need-date order');
  assert.deepEqual(JSON.parse(JSON.stringify(baseline.savingsFunding.backing.items.map(i => [i.key, i.needed, i.saved]))),
    [['near@2026-10-21', 60, 60], ['home-cost@2026-10-25', 24, 24], ['far@2026-10-28', 170, 35]],
    'independent main engine without links: the full 60 need');
  assert.equal(F.classifyCurrentPeriodTransaction(p.transactions.find(t => t.id === 'tx-1'), x.plan,
    { packet: p, currentPeriodActuals: p }).kind, 'savings-item', 'exclusive item membership');
  // Bills audit of 57cb421: full-load BAD proved, then restored exactly.
  const legacy = require('./bad-full-load-legacy');
  // Other Spending's named details (OD-091) carry no figure and the frozen engine predates them.
  const withoutOtherDetails = value => Array.isArray(value) ? value.map(withoutOtherDetails)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value)
      .filter(([key]) => !(key === 'details' && value.otherSpending === true)).map(([key, v]) => [key, withoutOtherDetails(v)])) : value;
  // Amendment 3.7: the Budget deduction is one pot, max(total budgeted, total spent).
  // The frozen older engine adds each row's own larger-of-planned-or-spent, so in this world (Household budget 80, one
  // posted 12.34 charge in a category with no budget row, nothing linked) it holds 80 + 12.34 = 92.34, and 2f holds
  // max(80, 12.34) = 80. The old byte-for-byte equality therefore cannot hold. It is replaced by an EXACT field-by-field proof:
  // the full list of every path where the two publications differ, with each number's difference in cents, is compared
  // for equality below. Any extra moved field, any missing one, and any amount other than 12.34 fails.
  // eventsToPay (the bills still to pay, read by scripts/assistant-packet.js) is newer than the frozen engine. Nothing is pending in
  // these worlds, so it must be exactly the walk's own events; only that one name is then set aside, and every other field is compared.
  const withoutEventsToPay = advice => {
    const { eventsToPay, ...rest } = advice;
    assert.ok(advice.sim.events.length > 0, 'control: the walk has events');
    assert.deepEqual(eventsToPay, advice.sim.events, 'with nothing pending, the events still to pay are the walk\'s events');
    return rest;
  };
  const publicationPair = packet => {
    const frozenIn = base.recommend(x.plan, x.asOf, { ...opts, currentPeriodActuals: packet });
    const cur = legacy(stripPaydaySchedule(stripUnconfirmedBills(withoutOtherDetails(withoutEventsToPay(JSON.parse(JSON.stringify(F.recommend(x.plan, x.asOf, { ...opts, currentPeriodActuals: packet })))))).advice).advice);
    // Home insurance is a savings item only, never a Bills row (owner direction, #2121).
    const exp = legacy.frozenWithoutSavingsOnlyBills(legacy.frozen(require('./projected-topup-legacy')(trueLensTrust(withheldHistoricalPools(JSON.parse(JSON.stringify(frozenIn)))))), cur, ['home-cost']);
    return { cur, exp };
  };
  const diffPaths = (a, b, at = '', out = []) => {
    if (a === b) return out;
    if (typeof a === 'number' && typeof b === 'number') { out.push(`${at} ${Math.round((a - b) * 100)}`); return out; }
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])]) diffPaths(a[k], b[k], `${at}/${k}`, out);
      return out;
    }
    out.push(`${at} ${JSON.stringify(a)} <- ${JSON.stringify(b)}`); return out;
  };
  const MOVES = require('./lib/savings-link-foundation-moves');
  const currentPub = publicationPair(plain).cur;
  // CONTROL (the same world, the 12.34 charge removed): only the card-evidence trust words differ from the frozen engine. The
  // invented zero-balance cards carry no ledger purchase coverage, so 2f states Balance After Deductions trust 'estimated' where the
  // older engine printed none. No figure moves.
  const noCharge = clone(noLink); noCharge.payload.transactions = [];
  const control = publicationPair(observe(noCharge));
  assert.deepEqual(diffPaths(control.cur, control.exp), MOVES.TRUST_ONLY, 'control: with no charge only the listed trust words differ');
  assert.ok(MOVES.TRUST_ONLY.every(row => !/ -?\d+$/.test(row)), 'control: no number moves without the charge');
  // WITH the 12.34 charge: the trust words above plus exactly the listed fields, each number by exactly +/-12.34 (1234 cents).
  const moved = diffPaths(currentPub, publicationPair(plain).exp);
  assert.deepEqual(moved, MOVES.WITH_CHARGE, 'every field that moves under 3.7, with its exact difference in cents');
  const numeric = moved.filter(row => / -?\d+$/.test(row));
  assert.ok(numeric.length > 40, 'control: the number moves are really compared');
  assert.ok(numeric.every(row => Math.abs(Number(row.split(' ').pop())) === 1234), 'every moved number moves by exactly 12.34');
  assert.ok(moved.filter(row => !/ -?\d+$/.test(row)).every(row => MOVES.TRUST_ONLY.includes(row) || MOVES.CHARGE_WORDS.includes(row)),
    'every moved word is a listed one');
  // Hand ledger (3.7): Household budget 80, spent 12.34 in total, so the held Budget deduction is max(80, 12.34) = 80 (frozen: 92.34).
  assert.equal(currentPub.defaultView.budgetHold ?? currentPub.defaultView.calendarPeriods[0].budgetHold, 80, '3.7: the Budget deduction is max(80, 12.34)');
  assert.equal(publicationPair(plain).exp.defaultView.calendarPeriods[0].budgetHold, 92.34, 'the frozen engine held 80 + 12.34');

  const publication = F.savingsFundingPublication(a.savingsFunding, { asOf: x.asOf, advice: a });
  assert(publication?.rows.some(row => row.savingsLinks), 'real Forecast goal rows must carry foundation evidence');
  const transfer = fixture(); transfer.payload.transactions = [raw({ kind: 'transfer' })];
  const transferPacket = observe(transfer);
  const transferView = F.recommend(transfer.plan, transfer.asOf,
    { ...transfer.opts, currentPeriodActuals: transferPacket, debts: INVENTED_CARDS });
  assert.equal(transferView.savingsFunding.rows.find(row => row.savingsLinks).savingsLinks.evidence[0].reason, 'nonconsumption',
    'the detail must preserve the reason a matched transfer remains unresolved');
  // Spending can follow one exact tag while unresolved settlement still
  // withholds the need and dependent share for each item it touches.
  const near = 'near@2026-10-21';
  const far = 'far@2026-10-28';
  for (const [mutate, kind, occurrenceKey, unknown] of [
    [x => { x.map.savingsLinks.links[1] = link('tag', 'far', '2026-10-28'); }, 'savings-item', far, [near, far]],
    [x => { x.payload.transactions = [raw({ kind: 'transfer' })]; }, 'transfer', null, [near]],
    [x => { x.map.savingsLinks.anchorRevision = 2; }, 'savings-item', near, [near]],
    [x => {
      x.map.savingsLinks.anchorRevision = 2;
      x.payload.transactions = [raw({ tag_ids: [] })];
    }, 'unclassified', null, [near]],
  ]) {
    const candidate = fixture(); mutate(candidate);
    const packet = observe(candidate);
    const view = F.recommend(candidate.plan, candidate.asOf, { ...candidate.opts, currentPeriodActuals: packet, debts: INVENTED_CARDS });
    const spending = F.classifyCurrentPeriodTransaction(packet.transactions.find(t => t.id === 'tx-1'), candidate.plan,
      { packet, currentPeriodActuals: packet });
    assert.deepEqual([spending.kind, spending.occurrenceKey ?? null], [kind, occurrenceKey],
      'Budget assigns one spending owner independently of settlement');
    assert.deepEqual(view.savingsFunding.unresolved.map(i => [i.key, i.needed]), unknown.map(key => [key, null]),
      'the touched items are Unknown: ' + unknown.join(', '));
    assert.equal(view.savingsFunding.backing.status, 'unavailable', 'no allocation is guessed around an Unknown need');
    assert.equal(view.savingsFunding.stock.amount, 119, 'the independently known pool stays visible');
  }
  {
    // OD-089: a sorted pending charge is paid evidence, not an Unknown need: the
    // item and every later item publish exactly as when it posts.
    const figures = pending => {
      const candidate = fixture(); candidate.payload.transactions = [raw({ is_pending: pending })];
      const packet = observe(candidate);
      const view = F.recommend(candidate.plan, candidate.asOf, { ...candidate.opts, currentPeriodActuals: packet, debts: INVENTED_CARDS });
      return { status: view.savingsFunding.backing.status, unresolved: view.savingsFunding.unresolved.length,
        items: view.savingsFunding.backing.items.map(i => [i.key, i.needed, i.saved]) };
    };
    assert.deepEqual(figures(true), figures(false), 'a pending sorted charge changes nothing against its posted form');
    assert.deepEqual([figures(true).status, figures(true).unresolved], ['ready', 0]);
  }

}
console.log('Savings link foundation: synthetic identity, conflict, privacy, detail, A4b effect and no-link parity proofs passed.');
}
module.exports = { fixture, observe, raw, link };

// #818 5.9 (PR #864): a completed period's savings packet withholds pool
// balances observed after its last day. The pinned engine predates that rule,
// so its publication gets exactly that one change before byte parity.
// Owner decision, 2026-11-08: a savings lens item publishes its backing trust
// verbatim. The base engine relabelled a calculated requirement 'confirmed';
// invert exactly that relabel on the base side and nothing else.
function trueLensTrust(advice) {
  const funding = advice?.savingsFunding;
  const trust = new Map((funding?.backing?.items || []).map(item => [item.key, item.trust]));
  for (const lens of funding?.lenses || []) for (const item of lens.items || [])
    if (item.confidence === 'confirmed' && trust.get(item.id) === 'calculated') item.confidence = 'calculated';
  return advice;
}
function withheldHistoricalPools(advice) {
  for (const view of advice?.savingsFunding?.periodViews || []) {
    const packet = view?.packet;
    if (packet?.period?.kind !== 'historical' || !Array.isArray(packet.backing?.pools)) continue;
    packet.backing.pools = packet.backing.pools.map(pool => typeof pool?.observedAsOf === 'string'
      && pool.observedAsOf <= packet.period.end ? pool : { ...pool, observedCash: null, observedAsOf: null });
  }
  return advice;
}
