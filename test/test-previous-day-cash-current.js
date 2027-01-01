'use strict';
const workerFree = require('./lib/worker-free');
// OD-068 (Dale, direct, 2026-11-28; #821 7244263113): Lunch Money gives one bank
// update a day, so a complete, coherent required-cash cohort dated TODAY or the
// PREVIOUS household day (America/Vancouver) is current. Anything older, future,
// unknown or conflicting, or with unreadable required coverage, still fails
// closed. #1714: one account exactly one day behind while another read today no
// longer refuses the whole reading — the period advances with the lagging
// account's dated value, and the trust packet reads partially-current. An older
// balance is not proof that a debit seen after it was reflected, so such a debit
// is counted once from the schedule or the cohort is not called current.
//
// Invented household only (test/fixtures/budget-surface-data.js). No data.json,
// credential, provider write or network beyond the repository's loopback fake.
// Every expected figure below is calculated by hand from the invented inputs,
// not read back from the function under test.
//
// Invented world: bills account 1,215, spending account 160, savings 0 (balances
// dated Aug 19 unless stated). A monthly Rent bill of 500 is due Aug 20 from the
// bills account. No other scheduled cash event falls on Aug 19-21 (the hydro
// bill is removed from the invented plan; the card minimum is Aug 22).
//   cash on hand            1,215 + 160                = 1,375
//   rent still due Aug 20   1,375 - 500                =   875   (counted ONCE)
//   rent wrongly treated as already in the balance     = 1,375   (a missing obligation)
//   rent counted again after it posted                 =   375   (a duplicate)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const Fixture = require('./fixtures/budget-surface-data');

// The repository identity file carries household payee patterns. The live path
// reads it by path; substitute invented rules in memory only (nothing is written).
const IDENTITY = path.join(root, 'docs', 'connectivity', 'transaction-identity.json');
const realRead = fs.readFileSync;
const identity = { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [], rules: [
  { eventId: 'payroll', payeePattern: 'Synthetic payroll', atlasAccountId: 'chequing-a', direction: 'credit' },
  { eventId: 'mortgage', payeePattern: 'Synthetic mortgage', atlasAccountId: 'chequing-a', direction: 'debit' },
  { eventId: 'rent', payeePattern: 'Synthetic landlord', atlasAccountId: 'chequing-a', direction: 'debit' },
  { eventId: 'water', payeePattern: 'Synthetic water', atlasAccountId: 'chequing-a', direction: 'debit' },
  { eventId: 'lamp', payeePattern: 'Invented utility', atlasAccountId: 'chequing-a', direction: 'debit' },
  { eventId: 'side', payeePattern: 'Synthetic side cost', atlasAccountId: 'chequing-a', direction: 'debit' },
] };
fs.readFileSync = function(file, ...args) {
  if (typeof file === 'string' && path.resolve(file) === IDENTITY) return JSON.stringify(identity);
  return realRead.call(this, file, ...args);
};
const threads = require('node:worker_threads');
const RealWorker = threads.Worker, exits = [];
let providerReadAt;
threads.Worker = class extends RealWorker {
  constructor(file, options) {
    super(file, providerReadAt ? { ...options, env: { ...options.env, ATLAS_LIVE_OVERLAY_NOW: providerReadAt } } : options);
    exits.push(workerFree(this));
  }
};
const helpers = require('./test-server-observation-memory');
const Live = require('../scripts/live-plan');
const Memory = require('../scripts/server-observation-memory');
const F = require('../public/forecast');

const originalLog = console.log, originalError = console.error;
let checks = 0;
const eq = (actual, expected, label) => { assert.deepStrictEqual(actual, expected, label); checks++; };
// One required account (chequing-b) a day behind: the others read today.
const ONE_LAG = p => { for (const i of [0, 2]) p.accounts[i].balance_last_update = '2026-08-20T17:55:00.000Z'; };
const quiet = async fn => { console.error = console.log = () => {};
  try { return await fn(); } finally { console.error = originalError; console.log = originalLog; } };

const env = { ATLAS_LIVE_OVERLAY: 'live', LUNCHMONEY_ACCESS_TOKEN: 'SYNTHETIC-CREDENTIAL-CANARY',
  ATLAS_LUNCHMONEY_API_BASE: 'http://127.0.0.1:9/v2',
  ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...Fixture.map, scope: 'live' }) };
const canonical = () => {
  const data = Fixture.canonical();
  // Keep the invented walk to the one payment under test (no other unpaid scheduled bill).
  data.plan.bills = data.plan.bills.filter(row => row.id !== 'hydro');
  data.plan.bills.push({ id: 'rent', label: 'Rent', frequency: 'monthly', day: 20, amount: 500,
    confidence: 'confirmed', payingAccount: 'chequing-a' });
  return data;
};
const REQUEST = '2026-08-20T18:00:00.000Z';            // Aug 20, 11:00 a.m. Pacific
const SYNC = '2026-08-19T17:55:00.000Z';               // Aug 19, 10:55 a.m. Pacific
const tx = (id, account, date, amount, payee, extra = {}) => ({ id, account_id: account, date, amount, currency: 'cad',
  payee, category_id: 16, is_pending: false, status: 'cleared', ...extra });
function payload({ at = REQUEST, sync = SYNC, balances, mutate } = {}) {
  const p = { ...Fixture.payload(), tags: [], fetchedAt: at };
  p.accounts = p.accounts.map(a => ({ ...a, balance_last_update: sync, updated_at: sync }));
  if (balances) balances.forEach((value, i) => { p.accounts[i] = { ...p.accounts[i], ...(typeof value === 'object' ? value : { balance: value }) }; });
  if (mutate) mutate(p);
  return p;
}
// Production shape of Savings: a configured purpose-reserve pool mapped with the household-reserve role,
// plus a separate optional reserve account (same shape as test/fixtures/card-coverage-aggregate-world.js).
function reserveMap() {
  const mappings = Fixture.map.mappings.map(m => (m.canonical.id === 'savings' ? { ...m, atlasRole: 'household-reserve' } : m));
  mappings.push({ providerAccountId: '3006', canonical: { collection: 'cash', id: 'savings-dont-touch' }, atlasRole: 'household-reserve' });
  return { ...Fixture.map, scope: 'live', mappings };
}
function reserveWorld() {
  const data = canonical();
  data.plan.startingCash.heldElsewhere = [{ id: 'savings-dont-touch', value: 0, class: 'purpose-reserve' }];
  data.plan.savingsEarmarks = { version: 1, currency: 'CAD',
    history: [{ revision: 1, confirmedAt: '2026-08-01', source: 'Invented anchor confirmation',
      pools: [{ poolId: 'pool', allocations: [] }, { poolId: 'reserve', allocations: [] }] }],
    allocationPolicy: { order: 'due-date-first-combined-pool', effectiveFrom: '2026-08-01', source: 'Invented owner policy' },
    pools: [{ id: 'pool', accountId: 'savings', label: 'Invented pool', role: 'purpose-reserve', purpose: 'Invented items', goalRefs: [] },
      { id: 'reserve', accountId: 'savings-dont-touch', label: 'Invented reserve', role: 'purpose-reserve',
        purpose: 'Invented reserve', reconciledOn: '2026-08-19', goalRefs: [] }] };
  return data;
}
// Reserve payload: Savings (1003) and the optional reserve (3006), each dated as given.
function reservePayload({ savingsAt = SYNC, reserveAt = SYNC } = {}) {
  return payload({ mutate: p => {
    p.accounts[2] = { ...p.accounts[2], balance: 25, balance_last_update: savingsAt, updated_at: savingsAt };
    p.accounts.push({ ...p.accounts[2], id: 3006, name: 'Invented reserve', balance: 0, balance_last_update: reserveAt, updated_at: reserveAt });
  } });
}
// One evaluation through the real server entry, from source inputs (a cold read).
async function evaluate(p, data = canonical(), extra = {}) {
  let check = null;
  const useEnv = extra.mapping ? { ...env, ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...Fixture.map, scope: 'live',
    mappings: [...Fixture.map.mappings, ...extra.mapping] }) } : extra.reserve ? { ...env, ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify(reserveMap()) } : env;
  const served = await quiet(() => Live.applyForServer(data, useEnv, { evidence: { schema: Memory.SCHEMA, payload: p,
    ...(extra.postedBillReceipts ? { postedBillReceipts: extra.postedBillReceipts } : {}) },
    onObservation: value => { check = value; } }));
  check = check || { qualified: false }; // a refused read reports no observation
  return { data: served, check, current: check.qualified === true && Memory.completeTransactionCohort(served) };
}
const cash = r => r.data.plan.startingCash.breakdown.filter(row => row.id === 'chequing-a' || row.id === 'chequing-b')
  .reduce((sum, row) => sum + row.value, 0);
// Cash at the end of Aug 21 as Forecast walks it from the served opening: the
// independent check against the hand figures above (no variable spending).
const endCash = r => F.simulate(r.data.plan, r.data.meta.asOf, { horizonDays: r.data.meta.asOf === '2026-08-19' ? 3 : 2, weeklyVariable: 0 }).ending;
const rentOccurrences = r => F.expandEvents(r.data.plan, '2026-08-19', '2026-08-21', {}).filter(e => e.id === 'rent').length;
const rentRepresented = r => (r.data.liveOverlay.representedEvents || []).filter(e => e.id === 'rent').length;

(async () => {
  // 1. A coherent previous-day cohort is current; evidence dates stay actual.
  const base = await evaluate(payload());
  eq([base.current, base.data.liveOverlay.applied, base.data.meta.asOf, base.data.liveOverlay.retainedRefresh],
    [true, true, '2026-08-19', undefined], 'a coherent previous-day cohort is a current check, dated on its actual day');
  eq([base.data.liveOverlay.effectiveAsOf, base.data.liveOverlay.observedAsOf], ['2026-08-19', '2026-08-19'],
    'the evidence date is the bank date, never promoted to today');
  eq(base.data.refreshTrust.observedAsOf, '2026-08-19', 'the refresh-trust packet keeps the actual date');
  const own = await evaluate(payload({ sync: '2026-08-20T17:55:00.000Z' }));
  eq([own.current, own.data.meta.asOf], [true, '2026-08-20'], 'control: a cohort dated today is current on today');
  eq(cash(base), 1375, 'cash on hand is the provider balances 1,215 + 160 (hand)');

  // 2. Midnight / time-zone boundary: the HOUSEHOLD date decides, never the UTC date.
  //    Aug 19 23:59:59 Pacific is 06:59:59Z on Aug 20 (the request's own UTC date).
  const boundary = [
    ['one second before Pacific midnight, request Aug 20 (UTC dates equal)', '2026-08-20T06:59:59.000Z', REQUEST, true, '2026-08-19'],
    ['Pacific midnight itself is today', '2026-08-20T07:00:00.000Z', REQUEST, true, '2026-08-20'],
    ['one second before the previous Pacific midnight is two days old', '2026-08-19T06:59:59.000Z', REQUEST, false, '2026-08-18'],
    ['yesterday at request time Aug 20 23:59:59 Pacific', SYNC, '2026-08-21T06:59:59.000Z', true, '2026-08-19'],
    ['the same balance when the request crosses Pacific midnight (day rollover)', SYNC, '2026-08-21T07:00:00.000Z', false, '2026-08-19'],
  ];
  for (const [label, sync, at, expectCurrent, expectAsOf] of boundary) {
    const r = await evaluate(payload({ at, sync }));
    eq([r.current, r.data.meta.asOf], [expectCurrent, expectAsOf], label);
    if (!expectCurrent) eq([r.check.qualified, r.data.liveOverlay.retainedRefresh?.attempt?.reason],
      [false, 'stale-live-cash-evidence'], label + ': the incumbent dated, never-current view');
  }

  // 3. Mixed siblings, older, future, unknown and conflicting cohorts stay refused,
  // except one account exactly one day behind while another read today (#1714):
  // that account keeps its dated value and the period still advances.
  const refused = {
    'a sibling dated yesterday while another is the day before': payload({ mutate: p => { p.accounts[1].balance_last_update = '2026-08-18T17:55:00.000Z'; } }),
    'required savings older than yesterday': payload({ mutate: p => { p.accounts[2].balance_last_update = '2026-08-18T17:55:00.000Z'; } }),
    'a future balance date': payload({ mutate: p => { p.accounts[0].balance_last_update = '2026-08-21T17:55:00.000Z'; } }),
    'an unknown balance': payload({ mutate: p => { p.accounts[1].balance = null; } }),
    'an undated balance': payload({ mutate: p => { p.accounts[1].balance_last_update = null; } }),
    'a date-only balance (no instant to time it)': payload({ mutate: p => { p.accounts.forEach(a => { a.balance_last_update = '2026-08-19'; }); } }),
  };
  for (const [label, p] of Object.entries(refused)) {
    const r = await evaluate(p);
    eq([r.current, r.check.qualified, r.data.liveOverlay.applied === false || !!r.data.liveOverlay.retainedRefresh],
      [false, false, true], 'still refused (no current check, no current-looking view): ' + label);
  }
  // #1714: one account a day behind no longer blanks the period. Bills read
  // today, spending yesterday: the overlay applies, the period advances to
  // today with the dated spending value, rent is still counted once, and the
  // trust packet reads partially-current with the stale-balance limit.
  const lagging = await evaluate(payload({ mutate: ONE_LAG }));
  eq([lagging.current, lagging.check.qualified, lagging.data.liveOverlay.applied, lagging.data.meta.asOf],
    [true, true, true, '2026-08-20'], 'one account a day behind: the period still advances');
  // Atlas blocker 1 (#2196): the lagging account's yesterday balance is never added to today's
  // readings (its day's activity would count twice). Its balance is withheld, the combined
  // opening is therefore unknown, and no figure walks from a mixed-day sum.
  const rowOf = (r, id) => r.data.plan.startingCash.breakdown.find(row => row.id === id);
  eq([rowOf(lagging, 'chequing-a').value, rowOf(lagging, 'chequing-b').value, endCash(lagging),
    rentOccurrences(lagging), rentRepresented(lagging)], [1215, null, null, 1, 0],
    'one account a day behind: its balance is withheld, nothing walks from a mixed-day sum, rent is still due once');
  eq([lagging.data.refreshTrust.displayState, lagging.data.refreshTrust.exactFiguresAvailable, lagging.data.refreshTrust.remainingClaim],
    ['attention-needed', false, 'unavailable'],
    'one account a day behind: the trust packet asks for attention and claims no exact remaining figure');
  eq(lagging.data.refreshTrust.coverageLimits.some(r => r.id === 'required-cash-balance-stale'), true,
    'one account a day behind: the stale-balance coverage limit is carried');
  eq([lagging.data.liveOverlay.observedCash.complete,
    lagging.data.liveOverlay.observedCash.accounts.map(r => r.id)], [false, ['chequing-a', 'savings']],
    'one account a day behind: observed cash is incomplete and omits the lagging account');
  // Both siblings yesterday but one of them also has a second conflicting balance row: ambiguous evidence.
  const duplicate = await evaluate(payload({ mutate: p => { p.accounts.push({ ...p.accounts[0], id: 1001 }); } }));
  eq(duplicate.current, false, 'a duplicated required account is not a coherent cohort');

  // 4. A payment not yet reflected in the older balance is counted once.
  //    (a) nothing seen yet: rent (due Aug 20) is still due.
  eq([rentOccurrences(base), rentRepresented(base), endCash(base)], [1, 0, 875],
    'rent due after the balance is still due once: 1,375 - 500 = 875 (not 1,375, a missing obligation)');
  //    (b) its posted copy dated Aug 20 is linked by identity: current, and still counted once.
  const landlord = (id, extra) => tx(id, 1001, '2026-08-20', 500, 'Synthetic landlord', extra);
  const posted = await evaluate(payload({ mutate: p => { p.transactions.push(landlord(93001)); } }));
  eq([posted.current, posted.data.meta.asOf, cash(posted)], [false, '2026-08-19', 1375],
    'a posted rent copy dated after the balance is not proof it is outside the balance: the cohort stays dated, never current');
  eq([rentOccurrences(posted), rentRepresented(posted), endCash(posted)], [1, 0, 875],
    'the posted copy is not read into the older balance: rent counted once (875), never twice (375) or lost (1,375)');
  //    (c) the next bank sync includes it: the own-day path represents it and the same total results.
  const synced = await evaluate(payload({ sync: '2026-08-20T17:55:00.000Z', balances: [715],
    mutate: p => { p.transactions.push(landlord(93001)); } }));
  eq([synced.current, synced.data.meta.asOf, cash(synced), rentRepresented(synced)], [true, '2026-08-20', 715 + 160, 0],
    'after the sync: balance 715, rent paid by name only stays still due (rule 2), not represented as posted');
  eq(endCash(synced), 875, 'cash is conserved across the sync: 715 + 160 = 875 whether or not the bank has posted rent');

  // 5. Pending-to-posted handoff: one payment, never two.
  const pendingOnly = await evaluate(payload({ mutate: p => { p.transactions.push(landlord(93010, { is_pending: true, status: 'pending' })); } }));
  eq([pendingOnly.current, pendingOnly.check.qualified], [false, false],
    'a pending debit after the balance is unproved, so the cohort is not called current');
  eq([rentOccurrences(pendingOnly), endCash(pendingOnly)], [1, 875], 'the dated view still counts rent once');
  const handoff = await evaluate(payload({ mutate: p => {
    p.transactions.push(landlord(93010, { is_pending: true, status: 'pending' }));
    p.transactions.push(landlord(93011, { pending_transaction_id: 93010 })); } }));
  eq([handoff.current, handoff.data.meta.asOf, rentOccurrences(handoff), rentRepresented(handoff), endCash(handoff)],
    [false, '2026-08-19', 1, 0, 875], 'pending original plus its linked posted copy: dated, never current (the dated view still counts one payment once, 875)');

  // 5b. A link is not proof of the same cash effect (review finding, P1). The as-of plan
  //     removes the row and carries the SCHEDULED 500, so a linked posting of a different
  //     amount would leave the plan's remainder wrong until the sync: 1,375 - 500 = 875
  //     is planned, but the bank would show 1,375 - 450 = 925 or 1,375 - 550 = 825.
  for (const [label, amount] of [['smaller than scheduled (450)', 450], ['larger than scheduled (550)', 550]]) {
    const postedOnly = await evaluate(payload({ mutate: p => { p.transactions.push(tx(93040, 1001, '2026-08-20', amount, 'Synthetic landlord')); } }));
    eq([postedOnly.current, postedOnly.check.qualified, postedOnly.data.liveOverlay.retainedRefresh?.attempt?.reason],
      [false, false, 'stale-live-cash-evidence'], 'a linked posted rent ' + label + ' is not proved to have the planned cash effect: not current');
    eq([rentOccurrences(postedOnly), endCash(postedOnly)], [1, 875], 'the withheld dated view still shows the scheduled rent once (875), labelled dated');
    const pendingMismatch = await evaluate(payload({ mutate: p => {
      p.transactions.push(tx(93041, 1001, '2026-08-20', amount, 'Synthetic landlord', { is_pending: true, status: 'pending' }));
      p.transactions.push(tx(93042, 1001, '2026-08-20', 500, 'Synthetic landlord', { pending_transaction_id: 93041 })); } }));
    eq(pendingMismatch.current, false, 'a pending original ' + label + ' beside an exact posted copy is not current');
    const postedMismatch = await evaluate(payload({ mutate: p => {
      p.transactions.push(tx(93043, 1001, '2026-08-20', 500, 'Synthetic landlord', { is_pending: true, status: 'pending' }));
      p.transactions.push(tx(93044, 1001, '2026-08-20', amount, 'Synthetic landlord', { pending_transaction_id: 93043 })); } }));
    eq(postedMismatch.current, false, 'an exact pending original beside a posted copy ' + label + ' is not current');
  }
  // The matching control, through the same path: exact amounts stay current and counted once.
  const exact = await evaluate(payload({ mutate: p => { p.transactions.push(tx(93045, 1001, '2026-08-20', 500, 'Synthetic landlord')); } }));
  eq([exact.current, rentOccurrences(exact), endCash(exact)], [false, 1, 875], 'an exact linked amount after the balance is also held (identity and amount are not stock inclusion); the dated view counts it once (875)');
  const cents = await evaluate(payload({ mutate: p => { p.transactions.push(tx(93046, 1001, '2026-08-20', 500.01, 'Synthetic landlord')); } }));
  eq(cents.current, false, 'one cent off the scheduled amount is not the same cash effect');
  // Grouped, split or doubled receipts, and occurrences outside the walk, fail closed.
  const doubled = await evaluate(payload({ mutate: p => { p.transactions.push(tx(93047, 1001, '2026-08-20', 500, 'Synthetic landlord'), tx(93048, 1001, '2026-08-20', 500, 'Synthetic landlord')); } }));
  eq(doubled.current, false, 'two posted rows for one occurrence are ambiguous coverage: not current');
  const grouped = await evaluate(payload({ mutate: p => { p.transactions.push(tx(93049, 1001, '2026-08-20', 500, 'Synthetic landlord', { is_group: true })); } }));
  eq(grouped.current, false, 'a grouped receipt is not a single proved cash effect: not current');
  const foreign = await evaluate(payload({ mutate: p => { p.transactions.push(tx(93050, 1001, '2026-08-20', 500, 'Synthetic landlord', { currency: 'usd' })); } }));
  eq(foreign.current, false, 'a non-native currency row is not proved to carry the scheduled cash effect');
  const wasDue = canonical();
  wasDue.plan.bills.push({ id: 'water', label: 'Water', frequency: 'monthly', day: 19, amount: 90, confidence: 'confirmed', payingAccount: 'chequing-a' });
  const late = await evaluate(payload({ mutate: p => { p.transactions.push(tx(93051, 1001, '2026-08-20', 90, 'Synthetic water')); } }), wasDue);
  eq(late.current, false, 'a posting after the balance for an occurrence dated on the evidence day is out of the walk window: not current');

  // 6. A distinct debit after the balance is never assumed away.
  const distinctRows = {
    'a posted debit on the bills account': tx(93020, 1001, '2026-08-20', 40, 'Synthetic shop'),
    'a pending debit on the spending account': tx(93021, 1002, '2026-08-20', 12, 'Synthetic cafe', { is_pending: true, status: 'pending' }),
    'a card purchase': tx(93022, 2001, '2026-08-20', 25, 'Synthetic store'),
    'an unlinked credit': tx(93023, 1001, '2026-08-20', -30, 'Synthetic refund'),
    'a row with no usable date': tx(93024, 1002, null, 9, 'Synthetic undated'),
  };
  for (const [label, row] of Object.entries(distinctRows)) {
    const r = await evaluate(payload({ mutate: p => { p.transactions.push(row); } }));
    // A row the observer cannot read at all fails the whole read closed; every other row leaves the dated view.
    eq([r.current, r.check.qualified, r.data.liveOverlay.retainedRefresh?.attempt?.reason || (r.data.liveOverlay.applied === false ? 'refused' : null)],
      [false, false, row.date == null ? 'refused' : 'stale-live-cash-evidence'], label + ' after the balance: not current (unproved)');
  }
  const same = await evaluate(payload({ mutate: p => { p.transactions.push(tx(93030, 1001, '2026-08-19', 40, 'Synthetic shop')); } }));
  eq(same.current, true, 'control: a debit dated the balance day is inside the evidence day and does not hold the cohort');
  // The linked rent copy plus a distinct debit: the distinct debit still holds it.
  const both = await evaluate(payload({ mutate: p => { p.transactions.push(landlord(93001), tx(93020, 1001, '2026-08-20', 40, 'Synthetic shop')); } }));
  eq(both.current, false, 'a linked copy does not excuse a distinct debit beside it');

  // 7. Independent qualifications are unchanged: the same defect refuses a
  //    previous-day cohort exactly as it does a cohort dated today.
  const defects = {
    'truncated posted window': p => { p.transactionWindow = { ...p.transactionWindow, hasMore: true, truncated: true, complete: false }; },
    'incomplete pending coverage': p => { p.pendingCoverage = { complete: false, basis: 'is_pending-unbounded', hasMore: true, truncated: true }; },
    'an account in error': p => { p.accounts[3].status = 'error'; },
  };
  for (const [label, mutate] of Object.entries(defects)) {
    const previous = await evaluate(payload({ mutate }));
    const today = await evaluate(payload({ sync: '2026-08-20T17:55:00.000Z', mutate }));
    eq([previous.current, today.current], [false, false], label + ': neither cohort is a complete current one');
    eq(previous.check.qualified && !today.check.qualified, false, label + ': a previous-day cohort is never more qualified than the same cohort dated today');
    eq(previous.current, false, label + ': never served as a complete current cohort');
  }

  // 7b. The posted window is evidence too (review finding, supported replay input). The cash
  //     evidence is Aug 19 and the request Aug 20. The absence of newer rows means something
  //     only if the ORIGINAL complete window reaches the request day; narrowing it to the
  //     evidence day must never claim coverage the source did not read.
  const windowed = (patch, at = REQUEST) => payload({ at, mutate: p => { p.transactionWindow = { ...p.transactionWindow, ...patch }; } });
  const coveredThrough = r => r.data.liveOverlay.currentPeriodActuals?.coverageThrough || null;
  for (const [label, patch, expectedThrough] of [
    ['a window that ends Aug 18, before the evidence day', { endDate: '2026-08-18' }, '2026-08-18'],
    ['a window that ends Aug 19, the evidence day, with no read of Aug 20', { endDate: '2026-08-19' }, '2026-08-19'],
  ]) {
    const r = await evaluate(windowed(patch));
    eq([r.current, r.check.qualified, r.data.liveOverlay.retainedRefresh?.attempt?.reason], [false, false, 'stale-live-cash-evidence'],
      label + ': the previous-day cohort is not current');
    eq(coveredThrough(r) <= expectedThrough, true, label + ': a dated view never claims coverage past the source (' + coveredThrough(r) + ')');
  }
  for (const [label, patch] of [
    ['a window through the request day (Aug 20)', {}],
    ['a window past the request day (Aug 21)', { endDate: '2026-08-21' }],
  ]) {
    const r = await evaluate(windowed(patch));
    eq([r.current, r.data.meta.asOf], [true, '2026-08-19'], 'control: ' + label + ' is current');
  }
  for (const [label, patch] of [
    ['a window that starts after the evidence day', { startDate: '2026-08-20' }],
    ['an incomplete window', { complete: false }],
    ['a window with more rows', { hasMore: true }],
    ['a truncated window', { truncated: true }],
    ['a window with no end date', { endDate: null }],
    ['a window with an unreadable end date', { endDate: 'yesterday' }],
  ]) {
    const r = await evaluate(windowed(patch));
    eq([r.current, r.check.qualified], [false, false], label + ': not a complete read of the evidence and request days, so not current');
  }
  // The same window facts never move a cohort dated today: current-day qualification is unchanged.
  const todayShort = await evaluate(payload({ sync: '2026-08-20T17:55:00.000Z', mutate: p => { p.transactionWindow = { ...p.transactionWindow, endDate: '2026-08-19' }; } }));
  const todayLong = await evaluate(payload({ sync: '2026-08-20T17:55:00.000Z' }));
  eq([todayLong.current, todayLong.data.meta.asOf], [true, '2026-08-20'], 'control: a cohort dated today with a full window is current on today');
  eq(todayShort.data.meta.asOf, '2026-08-20', 'a cohort dated today is judged exactly as before (this change does not touch current-day qualification)');

  // 7c. Review blockers (Gemini, exact head c47277f2): three classes, each reproduced on that head.
  //  (1) A mapped balance the bank already updated AFTER the cash evidence day is a future
  //      reading to the dated evaluation; it used to fall back to the stale canonical value
  //      under a current verdict. One account behind the others is stale (OD-068).
  const today = '2026-08-20T17:55:00.000Z';
  const cardToday = payload({ mutate: p => { p.accounts[3] = { ...p.accounts[3], balance: 1800, balance_last_update: today, updated_at: today }; } });
  const cardYesterday = payload({ mutate: p => { p.accounts[3] = { ...p.accounts[3], balance: 1800 }; } });
  const cardControl = await evaluate(cardYesterday);
  eq([cardControl.current, cardControl.data.debts.find(row => row.id === 'travelvisa').balance], [true, 1800],
    'control: a card dated the same day as the cash evidence is read: the provider balance 1,800 is published as current');
  const cardHeld = await evaluate(cardToday);
  eq([cardHeld.current, cardHeld.check.qualified], [false, false],
    'a card already updated after the cash evidence day is a cohort disagreement: not current (never the stale canonical 2,000 under a current verdict)');
  const heloc = { providerAccountId: '3008', canonical: { collection: 'debts', id: 'heloc' }, atlasRole: 'heloc' };
  const withLoan = at => {
    const data = canonical();
    data.debts.push({ id: 'heloc', label: 'Invented HELOC', structure: 'Revolving', secured: true, balance: 900, rate: 0 });
    return [payload({ mutate: p => {
      p.accounts.push({ id: 3008, name: 'Invented heloc', type: 'loan', subtype: 'line_of_credit', institution_name: 'Invented', currency: 'cad',
        balance: 800, updated_at: at, balance_last_update: at }); } }), data];
  };
  const [loanYesterdayPayload, loanData] = withLoan(SYNC);
  const loanControl = await evaluate(loanYesterdayPayload, loanData, { mapping: [heloc] });
  eq([loanControl.current, loanControl.data.debts.find(row => row.id === 'heloc').balance], [true, 800],
    'control: a loan dated the cash evidence day is read (800)');
  const [loanTodayPayload, loanData2] = withLoan(today);
  const loanHeld = await evaluate(loanTodayPayload, loanData2, { mapping: [heloc] });
  eq(loanHeld.current, false, 'a loan updated after the cash evidence day is not current (never the dated canonical 900 under a current verdict)');
  // A savings account that is not required (earmarks set up) is judged the same way.
  const savingsFixture = require('./fixtures/savings-daily-allocation-contract');
  const earmarked = canonical();
  earmarked.plan.savingsEarmarks = savingsFixture.advance(savingsFixture.fixture(), '2026-08-20').plan.savingsEarmarks;
  const O = require('../scripts/provider-observe');
  eq(O.savingsCashRequired(earmarked.plan, '2026-08-20'), false, 'precondition: this invented plan does not require Savings cash');
  const savingsToday = await evaluate(payload({ mutate: p => { p.accounts[2] = { ...p.accounts[2], balance: 25, balance_last_update: today, updated_at: today }; } }), earmarked);
  const savingsYesterday = await evaluate(payload({ mutate: p => { p.accounts[2] = { ...p.accounts[2], balance: 25 }; } }), earmarked);
  eq([savingsYesterday.current, savingsToday.current], [true, false],
    'a non-required Savings balance updated after the cash evidence day is held; dated the same day it stays current');

  //  (2) Prior proved posted bill receipts follow the dated evaluation. A bill paid before the
  //      balance and renamed since stays paid through the next observation, a restart replay
  //      and the next ordinary refresh, and is never deducted a second time.
  const lampWorld = () => {
    const data = canonical();
    data.plan.bills = data.plan.bills.filter(row => row.id !== 'rent');
    data.plan.bills.push({ id: 'lamp', label: 'Invented utility', frequency: 'monthly', day: 18, amount: 16, confidence: 'confirmed',
      payee: 'Invented utility', payingAccount: 'chequing-a' });
    return data;
  };
  const lampPaid = payee => payload({ mutate: p => { p.transactions.push(tx(94001, 1001, '2026-08-18', 16, payee)); } });
  const mock2 = await helpers.provider({ accountId: 501 });
  const realNow2 = Date.now;
  try {
    const liveEnv = { ...helpers.environment(mock2.base), ATLAS_LIVE_OVERLAY_NOW: REQUEST };
    Date.now = () => Date.parse(REQUEST);
    const fetched = async (p, options = {}) => {
      mock2.payload(p);
      let check = null;
      const data = await quiet(() => Live.applyForServer(lampWorld(), liveEnv, { ...options, onObservation: v => { check = v; } }));
      return { data, check };
    };
    // hand figures: 1,215 + 160 = 1,375 on hand; the 16 bill was paid Aug 18 and is already in the balance
    const first = await fetched(lampPaid('Invented utility'));
    const receiptsFirst = first.check.evidence && first.check.evidence.postedBillReceipts;
    eq([first.check.qualified, endCash({ data: first.data })], [true, 1375], 'the paid bill is in the balance: nothing is deducted for it (1,375)');
    eq(Array.isArray(receiptsFirst) && receiptsFirst.length >= 1, false, 'rule 2: a bill paid by name only has no proved posted receipt, so the previous-day publication carries none');
    // next observation: Lunch Money renamed the payee; the prior receipts keep it paid
    const renamedPayload = lampPaid('Invented new display name');
    const replay = await evaluate(renamedPayload, lampWorld(), { postedBillReceipts: receiptsFirst });
    eq([replay.current, endCash(replay)], [true, 1359], 'rule 2: no receipt was proved, so the renamed bill reads unpaid (1,375 - 16 = 1,359)');
    const restart = await fetched(renamedPayload, { priorPostedBillReceipts: { householdAccountId: '501', receipts: receiptsFirst } });
    eq([restart.check.qualified, endCash({ data: restart.data })], [true, 1359], 'rule 2: the next ordinary refresh holds no receipt, so the renamed bill reads unpaid (1,375 - 16 = 1,359)');
    // Hand value (rule 2): a name alone proves no receipt, so zero receipts are held and zero are published, before and after
    // the restart. (The line that stood here compared the restart's receipts with receiptsFirst, undefined with undefined,
    // and could not fail; a literal count can: a name-only receipt published here fails it.)
    eq([(receiptsFirst || []).length, ((restart.check.evidence && restart.check.evidence.postedBillReceipts) || []).length], [0, 0],
      'rule 2: a payee name alone proves no receipt: none is held, none is published again after the restart (0 and 0)');
    const lost = await evaluate(renamedPayload, lampWorld());
    eq([lost.current, endCash(lost)], [true, 1359],
      'control (no proved receipt exists in this world): the renamed bill reads unpaid, the same 1,359 as the replay (1,375 - 16); the receipt-carries-it contrast is block (2b) below');

    // (2b) The receipt carry is load-bearing only where a receipt IS proved. Rule 2: a payee match proves a bill only with
    //      qualifying payment history, so here the payee also paid the 16 bill on its previous occurrence (Jul 18, same
    //      account, same amount). Hand: 1,215 + 160 = 1,375 on hand; the Aug 18 debit of 16 is already in the balance.
    //      One receipt is proved, for bill lamp, occurrence 2026-08-18. Carried through the rename it stays paid
    //      (1,375, never 1,359) in the replay and the restart, and the restart publishes it again; without it the renamed
    //      bill reads unpaid once (1,375 - 16 = 1,359).
    const lampHistoryPaid = payee => payload({ mutate: p => {
      p.transactions.push(tx(94000, 1001, '2026-07-18', 16, 'Invented utility'), tx(94001, 1001, '2026-08-18', 16, payee)); } });
    const provedFirst = await fetched(lampHistoryPaid('Invented utility'));
    const provedHeld = provedFirst.check.evidence && provedFirst.check.evidence.postedBillReceipts;
    eq([provedFirst.check.qualified, endCash({ data: provedFirst.data })], [true, 1375], '(2b) the paid bill is in the balance: nothing is deducted for it (1,375)');
    eq((provedHeld || []).map(row => [row.id, row.date]), [['lamp', '2026-08-18']],
      '(2b) qualifying payment history proves exactly one posted-bill receipt: lamp, occurrence 2026-08-18');
    eq(typeof (provedHeld && provedHeld[0] && provedHeld[0].receipt), 'string', '(2b) the receipt carries its private key');
    const renamedHistory = lampHistoryPaid('Invented new display name');
    const provedReplay = await evaluate(renamedHistory, lampWorld(), { postedBillReceipts: provedHeld });
    eq([provedReplay.current, endCash(provedReplay)], [true, 1375], '(2b) replay with the proved receipt: the renamed bill stays paid, not deducted twice (1,375)');
    const provedRestart = await fetched(renamedHistory, { priorPostedBillReceipts: { householdAccountId: '501', receipts: provedHeld } });
    eq([provedRestart.check.qualified, endCash({ data: provedRestart.data })], [true, 1375], '(2b) the next ordinary refresh with the held receipt keeps it paid (1,375)');
    eq(provedRestart.check.evidence && provedRestart.check.evidence.postedBillReceipts, provedHeld,
      '(2b) the receipt continuity is published again, never erased from memory (a real receipt, not undefined)');
    const provedLost = await evaluate(renamedHistory, lampWorld());
    eq([provedLost.current, endCash(provedLost)], [true, 1359],
      '(2b) control: without the prior receipt the renamed bill reads unpaid (1,375 - 16 = 1,359), so the receipt is load-bearing');
  } finally { Date.now = realNow2; await mock2.close(); }

  //  (3) The payment carry is read from the cash effect Forecast actually walks on the served view.
  const bareWorld = () => {
    const data = canonical();
    data.plan.bills.push({ id: 'side', label: 'Side cost', frequency: 'monthly', day: 20, amount: 70,
      confidence: 'confirmed', payingAccount: 'held-box' });
    // Paid from an account held outside joint household cash: the walk takes nothing for it.
    data.plan.startingCash.heldElsewhere = [{ id: 'held-box', label: 'Invented held account', value: 0 }];
    return data;
  };
  const sideHeld = await evaluate(payload({ mutate: p => { p.transactions.push(tx(94010, 1001, '2026-08-20', 70, 'Synthetic side cost')); } }), bareWorld());
  eq(sideHeld.current, false, 'a bill paid from an account held outside joint cash is walked at 0, so a 70 debit linked to it is not carried: not current');
  // Lunch Money v2 split rows are never one proved cash effect. Read through the provider path,
  // where the raw rows are present (the replay projection keeps only the fields it lists).
  const mock3 = await helpers.provider({ accountId: 501 });
  const realNow3 = Date.now;
  try {
    const splitEnv = { ...helpers.environment(mock3.base), ATLAS_LIVE_OVERLAY_NOW: REQUEST };
    Date.now = () => Date.parse(REQUEST);
    const viaProvider = async p => {
      mock3.payload(p);
      let check = null;
      const data = await quiet(() => Live.applyForServer(canonical(), splitEnv, { onObservation: v => { check = v; } }));
      return { data, check, current: !!check && check.qualified === true && Memory.completeTransactionCohort(data) };
    };
    const plainRent = await viaProvider(payload({ mutate: p => { p.transactions.push(tx(94019, 1001, '2026-08-20', 500, 'Synthetic landlord')); } }));
    eq(plainRent.current, false, 'the same rent row without a split field is held too through the provider path (a row after the balance)');
    for (const [label, extra] of [['a split piece', { split_parent_id: 94000 }], ['a split parent', { is_split_parent: true }]]) {
      const r = await viaProvider(payload({ mutate: p => { p.transactions.push(tx(94020, 1001, '2026-08-20', 500, 'Synthetic landlord', extra)); } }));
      eq(r.current, false, label + ' linked to the rent occurrence is not one proved cash effect: not current');
    }
  } finally { Date.now = realNow3; await mock3.close(); }

  // 7d. Review blocker (Gemini, d047e738): a household-reserve balance carries no operating-cash observation,
  //     only a Savings pool row. One already updated after the cash evidence day is a future reading: Forecast
  //     rejects it and the Savings Funds denominator turns Unknown, so the cohort is held (mixed day), while the
  //     same-evidence-day control stays current with Savings Funds known.
  const fundsKnown = r => F.savingsInventory(r.data.plan, r.data.meta.asOf).reportedStock?.status === 'ready';
  const reserveControl = await evaluate(reservePayload(), reserveWorld(), { reserve: true });
  eq([reserveControl.current, fundsKnown(reserveControl), reserveControl.data.meta.asOf], [true, true, '2026-08-19'],
    'control: Savings and the optional reserve dated the cash evidence day are current, with Savings Funds known');
  for (const [label, dates] of [
    ['the Savings reserve updated after the cash evidence day', { savingsAt: today }],
    ['the optional reserve updated after the cash evidence day', { reserveAt: today }],
    ['both reserves updated after the cash evidence day', { savingsAt: today, reserveAt: today }],
  ]) {
    const held = await evaluate(reservePayload(dates), reserveWorld(), { reserve: true });
    eq([held.current, held.check.qualified], [false, false], label + ': a mixed-day cohort, not current');
  }
  // Older reserve readings keep their existing treatment: dated before the cash evidence day does not hold it.
  const olderReserve = await evaluate(reservePayload({ reserveAt: '2026-08-18T17:55:00.000Z' }), reserveWorld(), { reserve: true });
  eq(olderReserve.current, reserveControl.current, 'a reserve older than the cash evidence day is judged exactly as before this guard');
  // The real worker path (Refresh.serve) with the same invented payloads.
  const mockR = await helpers.provider({ accountId: 501 });
  const realNowR = Date.now;
  try {
    Date.now = () => Date.parse(REQUEST);
    const reserveEnv = { ...helpers.environment(mockR.base), ATLAS_LIVE_OVERLAY_NOW: REQUEST,
      ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify(reserveMap()) };
    const viaWorker = async answer => {
      for (const key of Object.keys(require.cache)) {
        if (/scripts[\\/](server-live-refresh|server-observation-memory)\.js$/.test(key)) delete require.cache[key];
      }
      const Refresh = require('../scripts/server-live-refresh');
      mockR.payload(answer);
      let check = null;
      const data = await quiet(() => Refresh.serve(reserveWorld(), reserveEnv, { preferObservation: true, onCheck(value) { check = value; } }));
      await Promise.all(exits);
      return { data, check };
    };
    const workerControl = await viaWorker(reservePayload());
    eq([workerControl.check.qualified, workerControl.data.meta.asOf, fundsKnown(workerControl)], [true, '2026-08-19', true],
      'worker path control: the same-evidence-day reserves are a current check with Savings Funds known');
    const workerHeld = await viaWorker(reservePayload({ reserveAt: today }));
    eq(workerHeld.check.qualified, false, 'worker path: the optional reserve updated after the cash evidence day is not a current check');
    eq(workerHeld.data.liveOverlay.retainedRefresh?.attempt?.reason === 'stale-live-cash-evidence' || workerHeld.data.liveOverlay.applied === false
      || workerHeld.data.liveOverlay.operatingPlan === 'unavailable', true, 'worker path: the held answer is the dated or refused response, never a current one');
  } finally { Date.now = realNowR; await mockR.close(); }

  // 7e. Review finding F1 (analyst, ab2030ac): a bank can date a posting AHEAD of the balance it already sits in.
  //     The sync lands at 23:20 Pacific (06:20Z), so the balance is dated the previous household day while an
  //     overnight posting dated the next day is already inside it. An exact occurrence and amount prove the
  //     identity and the Forecast effect, not stock inclusion, and the dated evaluation drops the row and replays
  //     the scheduled flow: counted twice under a current verdict. Independently reconciled invented cash below.
  const lateBill = payload({ sync: '2026-08-20T06:20:00.000Z', balances: [715], mutate: p => { p.transactions.push(tx(95001, 1001, '2026-08-20', 500, 'Synthetic landlord')); } });
  // Truth: the 500 rent is already out of the bills balance: 715 + 160 = 875 now, and 875 at the end of Aug 21.
  // The replayed schedule would take it again: 875 - 500 = 375.
  const payWorld = () => {
    const data = canonical();
    data.plan.bills = []; data.plan.obligations = []; data.plan.commitments = [];
    data.plan.budget.categories = [];
    return data;
  };
  const LATE_PAY_REQUEST = '2026-08-28T18:00:00.000Z';
  const latePay = payload({ at: LATE_PAY_REQUEST, sync: '2026-08-28T06:20:00.000Z', balances: [3815],
    mutate: p => { p.transactions.push(tx(95002, 1001, '2026-08-28', -2600, 'Synthetic payroll')); p.transactionWindow = { ...p.transactionWindow, endDate: '2026-08-28' }; } });
  // Truth: the 2,600 pay is already in the bills balance: 3,815 + 160 = 3,975 now and at the end of Aug 28.
  // The replayed schedule would add it again: 3,975 + 2,600 = 6,575.
  const payEnd = r => F.simulate(r.data.plan, r.data.meta.asOf, { horizonDays: 2, weeklyVariable: 0 }).ending;
  const mockF = await helpers.provider({ accountId: 501 });
  const realNowF = Date.now;
  try {
    const viaProvider = async (answer, data, at) => {
      Date.now = () => Date.parse(at);
      mockF.payload(answer);
      let check = null;
      const served = await quiet(() => Live.applyForServer(data, { ...helpers.environment(mockF.base), ATLAS_LIVE_OVERLAY_NOW: at }, { onObservation: v => { check = v; } }));
      return { data: served, check, current: !!check && check.qualified === true && Memory.completeTransactionCohort(served) };
    };
    for (const [label, run] of [
      ['replay input', () => evaluate(lateBill)],
      ['provider read', () => viaProvider(lateBill, canonical(), REQUEST)],
    ]) {
      const r = await run();
      eq([r.current, r.check.qualified], [false, false], 'late-evening sync, bill row dated after the balance (' + label + '): held, never current');
      eq([r.data.meta.asOf, r.data.liveOverlay.retainedRefresh?.attempt?.reason], ['2026-08-19', 'stale-live-cash-evidence'],
        'the bill case is the dated view on its actual bank day (' + label + ')');
    }
    for (const [label, run] of [
      ['replay input', () => evaluate(latePay, payWorld())],
      ['provider read', () => viaProvider(latePay, payWorld(), LATE_PAY_REQUEST)],
    ]) {
      const r = await run();
      eq([r.current, r.check.qualified], [false, false], 'late-evening sync, payroll row dated after the balance (' + label + '): held, never current');
      eq(r.data.meta.asOf, '2026-08-27', 'the payroll case is the dated view on its actual bank day (' + label + ')');
    }
    // Controls on the same worlds: with no row dated after the balance the cohort is current.
    const billNoRow = payload({ sync: '2026-08-20T06:20:00.000Z' });
    const billCtl = await viaProvider(billNoRow, canonical(), REQUEST);
    eq([billCtl.current, billCtl.data.meta.asOf, endCash({ data: billCtl.data })], [true, '2026-08-19', 875],
      'control: the late-evening balance with nothing new after it is current; the unpaid rent is counted once (875)');
    const payNoRow = payload({ at: LATE_PAY_REQUEST, sync: '2026-08-28T06:20:00.000Z', balances: [1215], mutate: p => { p.transactionWindow = { ...p.transactionWindow, endDate: '2026-08-28' }; } });
    const payCtl = await viaProvider(payNoRow, payWorld(), LATE_PAY_REQUEST);
    eq([payCtl.current, payCtl.data.meta.asOf, payEnd(payCtl)], [true, '2026-08-27', 1215 + 160 + 2600],
      'control: pay not yet in the balance and no row: current, the pay is counted once (1,375 + 2,600 = 3,975)');
    // Next sync: the same row now sits inside a balance dated its own day: own-day, represented once, same total.
    const billSynced = await viaProvider(payload({ sync: '2026-08-20T17:55:00.000Z', balances: [715], mutate: p => { p.transactions.push(tx(95001, 1001, '2026-08-20', 500, 'Synthetic landlord')); } }), canonical(), REQUEST);
    eq([billSynced.current, billSynced.data.meta.asOf, cash(billSynced), rentRepresented(billSynced)], [true, '2026-08-20', 875, 0],
      'next sync (balance dated its own day): rent paid by name only stays still due (rule 2); 715 + 160 = 875');
  } finally { Date.now = realNowF; await mockF.close(); }

  // 7f. #1719 (analyst's adversarial read of #1695, part 4): tests that catch breaks the suite above missed.
  //     The refused defects (a), the extra account (b), payday (d) and the receipt seed (e) run through the cold
  //     provider read, where the replay entry's own input check is not in front of the new rule. The calendar
  //     cases (c) and the dated-view reads in (e) use the replay entry, whose input check passes them, so the
  //     previous-day rule itself decides. Every case asserts the qualified flag itself as well as the served
  //     cohort, so a check that only the suite's own `current` helper performed cannot hide a missing guard.
  //     Hand figures: every world below keeps bills 1,215 + spending 160 = 1,375 on hand unless stated.
  const mockH = await helpers.provider({ accountId: 501 });
  const realNowH = Date.now;
  try {
    const coldRead = async (answer, data = canonical(), at = REQUEST, { mode = 'ok', map } = {}) => {
      Date.now = () => Date.parse(at);
      mockH.mode(mode); mockH.payload(answer);
      let check = null;
      const served = await quiet(() => Live.applyForServer(data, { ...helpers.environment(mockH.base), ATLAS_LIVE_OVERLAY_NOW: at,
        ...(map ? { ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...Fixture.map, scope: 'live', mappings: [...Fixture.map.mappings, ...map] }) } : {}) },
      { onObservation: v => { check = v; } }));
      return { data: served, check: check || { qualified: false }, observed: !!check, qualified: !!check && check.qualified === true,
        cohort: Memory.completeTransactionCohort(served) };
    };
    const control = await coldRead(payload());
    eq([control.qualified, control.cohort, control.data.meta.asOf, cash(control), endCash(control)], [true, true, '2026-08-19', 1375, 875],
      'cold provider control: the previous-day cohort is a qualified check, 1,375 on hand and rent still due once (875)');

    // (a) Defects the replay entry refuses first. Through the provider read each must still be refused by the
    //     previous-day rule itself: never a qualified check, whatever the served document looks like.
    for (const [label, answer, mode] of [
      ['the posted-transaction read is incomplete (no end-of-list marker)', payload(), 'postedIncomplete'],
      ['the pending-transaction read is incomplete', payload(), 'incomplete'],
      ['a row with no usable date', payload({ mutate: p => { p.transactions.push(tx(96001, 1002, null, 9, 'Synthetic undated')); } }), 'ok'],
      ['a mapped card account in error', payload({ mutate: p => { p.accounts[3].status = 'error'; } }), 'ok'],
    ]) {
      const r = await coldRead(answer, canonical(), REQUEST, { mode });
      eq([r.observed, r.qualified, r.cohort], [true, false, false], 'cold provider read, ' + label + ': an observation that is not a qualified check and not a complete cohort');
      eq(r.data.liveOverlay.retainedRefresh?.attempt?.reason || r.data.liveOverlay.reason, 'stale-live-cash-evidence',
        'cold provider read, ' + label + ': the previous-day cohort keeps the incumbent stale-evidence refusal');
    }

    // (b) One more household cash account, not one of the three required balances, that the bank already
    //     updated after the cash evidence day. It is a future reading to the dated evaluation, so the cohort is
    //     mixed (OD-068: one account behind the others is stale). Dated the same day, it changes nothing.
    const extraMap = [{ providerAccountId: '3009', canonical: { collection: 'cash', id: 'held-box' }, atlasRole: 'household-cash' }];
    const extraWorld = () => {
      const data = canonical();
      data.plan.startingCash.heldElsewhere = [{ id: 'held-box', label: 'Invented held account', value: 0 }];
      return data;
    };
    const extraAccount = at => payload({ mutate: p => { p.accounts.push({ ...p.accounts[1], id: 3009, name: 'Invented held', balance: 50,
      balance_last_update: at, updated_at: at }); } });
    const extraSame = await coldRead(extraAccount(SYNC), extraWorld(), REQUEST, { map: extraMap });
    eq([extraSame.qualified, extraSame.data.meta.asOf, cash(extraSame), endCash(extraSame)], [true, '2026-08-19', 1375, 875],
      'control: an extra household cash account dated the cash evidence day keeps the cohort current (1,375; 875 after rent)');
    const extraLater = await coldRead(extraAccount('2026-08-20T17:55:00.000Z'), extraWorld(), REQUEST, { map: extraMap });
    eq([extraLater.qualified, extraLater.data.liveOverlay.retainedRefresh?.attempt?.reason], [false, 'stale-live-cash-evidence'],
      'an extra household cash account already updated after the cash evidence day: a mixed-day cohort, not current');

    // (c) Calendar boundaries. Balance synced 10:55 a.m. Pacific on day E, request 11:00 a.m. Pacific:
    //     current on E + 1, the incumbent dated view on E + 2. Month end, year end, the end of February, a weekend
    //     (Friday sync, nothing on Saturday or Sunday) and the two nights the household clock used to change.
    //     No rows: cash is the provider balances, 1,215 + 160 = 1,375 (hand), on every one of these days.
    // The household's day and midnight, read from the platform's own zone data (Intl), independent of Forecast.
    const pacificDay = ms => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
    // The posted window runs from a week before the balance day through the household day of the request.
    const shifted = (E, at, sync = E + 'T17:55:00.000Z') => payload({ at, sync, mutate: p => {
      p.transactions = []; p.transactionWindow = { ...p.transactionWindow, startDate: F.addDays(E, -7), endDate: pacificDay(Date.parse(at)) }; } });
    const pacificMidnight = day => {
      for (const hour of [7, 8]) {
        const ms = Date.parse(day + 'T0' + hour + ':00:00.000Z');
        if (pacificDay(ms) === day && pacificDay(ms - 1000) !== day) return ms;
      }
      throw new Error('no household midnight found for ' + day);
    };
    for (const [label, E, next, after] of [
      ['month end (Aug 31)', '2026-08-31', '2026-09-01', '2026-09-02'],
      ['year end (Dec 31)', '2026-12-31', '2027-01-01', '2027-01-02'],
      ['end of February (Feb 28, 2027)', '2027-02-28', '2027-03-01', '2027-03-02'],
      ['a Friday sync read on Saturday, then Sunday', '2026-08-21', '2026-08-22', '2026-08-23'],
      ['the old autumn clock-change night (Oct 31)', '2026-10-31', '2026-11-01', '2026-11-02'],
      ['the old spring clock-change night (Mar 13, 2027)', '2027-03-13', '2027-03-14', '2027-03-15'],
    ]) {
      const current = await evaluate(shifted(E, next + 'T18:00:00.000Z'));
      eq([current.check.qualified, current.current, current.data.meta.asOf, cash(current)], [true, true, E, 1375],
        label + ': the next household day reads the balance as current, dated ' + E + ' (1,375)');
      const stale = await evaluate(shifted(E, after + 'T18:00:00.000Z'));
      eq([stale.check.qualified, stale.data.meta.asOf, stale.data.liveOverlay.retainedRefresh?.attempt?.reason],
        [false, E, 'stale-live-cash-evidence'], label + ': two household days later it is the dated, never-current view');
    }
    // To the second across month end and year end, at the household midnight that ends day E + 1.
    for (const [label, E, next, after] of [
      ['month end', '2026-08-31', '2026-09-01', '2026-09-02'],
      ['year end', '2026-12-31', '2027-01-01', '2027-01-02'],
    ]) {
      const midnight = pacificMidnight(after);
      const before = await evaluate(shifted(E, new Date(midnight - 1000).toISOString()));
      eq([before.check.qualified, before.data.meta.asOf], [true, E], label + ': one second before the household midnight that ends ' + next + ' is still current');
      const at = await evaluate(shifted(E, new Date(midnight).toISOString()));
      eq([at.check.qualified, at.data.meta.asOf], [false, E], label + ': at that midnight the same balance is two days old');
    }

    // (d) Payday, after the next sync. The 2,600 pay posted on payday (Aug 28) and the bank's next sync, dated
    //     payday, includes it: own-day, represented once, and the same total as the night before (no pay counted
    //     twice, none lost). Hand: 1,215 + 2,600 = 3,815 in bills, + 160 = 3,975.
    const paySynced = payload({ at: '2026-08-28T18:00:00.000Z', sync: '2026-08-28T17:55:00.000Z', balances: [3815],
      mutate: p => { p.transactions.push(tx(95003, 1001, '2026-08-28', -2600, 'Synthetic payroll')); p.transactionWindow = { ...p.transactionWindow, endDate: '2026-08-28' }; } });
    const payWorldH = () => {
      const data = canonical();
      data.plan.bills = []; data.plan.obligations = []; data.plan.commitments = [];
      data.plan.budget.categories = [];
      return data;
    };
    const payDay = await coldRead(paySynced, payWorldH(), '2026-08-28T18:00:00.000Z');
    eq([payDay.qualified, payDay.data.meta.asOf, cash(payDay)], [true, '2026-08-28', 3975],
      'payday, after the sync that includes the pay: current on payday, 3,815 + 160 = 3,975 on hand');
    eq(F.simulate(payDay.data.plan, '2026-08-28', { horizonDays: 2, weeklyVariable: 0 }).ending, 3975,
      'payday: the posted pay is not added again by the schedule (3,975, never 6,575)');

    // (e) The two-days-old dated view (OD-2) also carries the prior posted bill receipts, so a bill paid
    //     before the balance and renamed since stays paid there too. Hand: the 16 utility bill was paid Aug 18
    //     and is in the balance: 1,375 on hand and 1,375 after it; read unpaid it would be 1,375 - 16 = 1,359.
    const utilityWorld = () => {
      const data = canonical();
      data.plan.bills = data.plan.bills.filter(row => row.id !== 'rent');
      data.plan.bills.push({ id: 'lamp', label: 'Invented utility', frequency: 'monthly', day: 18, amount: 16, confidence: 'confirmed',
        payee: 'Invented utility', payingAccount: 'chequing-a' });
      return data;
    };
    const utilityPaid = (payee, sync = SYNC) => payload({ sync, mutate: p => { p.transactions.push(tx(94101, 1001, '2026-08-18', 16, payee)); } });
    const proved = await coldRead(utilityPaid('Invented utility'), utilityWorld());
    const provedReceipts = proved.check.evidence && proved.check.evidence.postedBillReceipts;
    eq([proved.qualified, Array.isArray(provedReceipts) && provedReceipts.length >= 1], [true, false],
      'rule 2: seed: a utility bill paid by name only carries no proved posted receipt');
    const twoDaysSync = '2026-08-18T17:55:00.000Z';
    const datedKept = await evaluate(utilityPaid('Invented new display name', twoDaysSync), utilityWorld(), { postedBillReceipts: provedReceipts });
    const datedLost = await evaluate(utilityPaid('Invented new display name', twoDaysSync), utilityWorld());
    const datedEnd = r => F.simulate(r.data.plan, r.data.meta.asOf, { horizonDays: 2, weeklyVariable: 0 }).ending;
    eq([datedKept.check.qualified, datedKept.data.meta.asOf, datedEnd(datedKept)], [false, '2026-08-18', 1359],
      'rule 2: two days old with no proved receipt: the dated view reads the renamed bill unpaid (1,375 - 16 = 1,359)');
    eq([datedLost.data.meta.asOf, datedEnd(datedLost)], ['2026-08-18', 1359],
      'control: the same dated view without the receipts reads it unpaid (1,359), so the receipts are load-bearing there');
  } finally { Date.now = realNowH; await mockH.close(); }

  // 8. Cold and warm: the cohort is source-qualified, retained and replayed like any current one.
  const coldPayload = payload();
  const cold = await evaluate(coldPayload);
  const sourceInputs = Memory.sourceInputs(coldPayload);
  const warmA = await evaluate(sourceInputs), warmB = await evaluate(Memory.sourceInputs(sourceInputs));
  eq(warmA.data, cold.data, 'warm replay of the retained source inputs serves the identical current document');
  eq(warmB.data, cold.data, 'a second replay is identical too');
  eq([cold.current, warmA.current, warmB.current], [true, true, true], 'cold and warm are both current');

  // 9. Recovery: the next sync, or a corrected cohort, returns to ordinary current at once.
  const mixed = await evaluate(payload({ mutate: ONE_LAG }));
  const recovered = await evaluate(payload({ at: '2026-08-20T19:00:00.000Z', sync: '2026-08-20T18:30:00.000Z' }));
  eq([mixed.current, mixed.data.refreshTrust.displayState, recovered.current, recovered.data.meta.asOf],
    [true, 'attention-needed', true, '2026-08-20'],
    '#1714: a one-behind cohort advances the period with the lagging balance withheld; once every account has synced the same day it is current again');

  // 10. The real server path: provider read in a worker, retained process memory,
  //     replay, restart, day rollover and recovery (a cold and a warm process).
  const PROVIDER_GETS = 11;
  const mock = await helpers.provider({ accountId: 501 });
  const serverEnv = helpers.environment(mock.base), realNow = Date.now;
  let now = REQUEST; Date.now = () => Date.parse(now);
  const freshProcess = () => {
    for (const key of Object.keys(require.cache)) {
      if (/scripts[\\/](server-live-refresh|server-observation-memory)\.js$/.test(key)) delete require.cache[key];
    }
    return require('../scripts/server-live-refresh');
  };
  const serve = async (Refresh, answer, at, options = {}) => {
    const { clockAt = at, ...rest } = options;
    now = clockAt; mock.payload(answer); let check = null; const before = mock.calls.length;
    try {
      const data = await quiet(() => Refresh.serve((rest.canonicalFor || canonical)(), { ...serverEnv, ATLAS_LIVE_OVERLAY_NOW: at }, { ...rest, onCheck(value) { check = value; } }));
      await Promise.all(exits);
      return { data, check, calls: mock.calls.length - before };
    } catch (error) { await Promise.all(exits); return { error: error.code || error.message, calls: mock.calls.length - before }; }
  };
  // Keep the controller's environment (its cache key) stable. The provider worker
  // acquires each invented response at the timestamp belonging to that response.
  const serveFixed = async (Refresh, answer, clockAt, pinnedAt, options = {}) => {
    providerReadAt = answer.fetchedAt;
    try { return await serve(Refresh, answer, pinnedAt, { ...options, clockAt }); }
    finally { providerReadAt = undefined; }
  };
  const chequing = r => r.data.plan.startingCash.breakdown.filter(row => row.id === 'chequing-a' || row.id === 'chequing-b').reduce((n, row) => n + row.value, 0);
  const noAttempt = data => { const d = structuredClone(data); delete d.refreshTrust; if (d.liveOverlay.retainedRefresh) delete d.liveOverlay.retainedRefresh.attempt; return d; };
  try {
    const Warm = freshProcess();
    const cold = await serve(Warm, payload(), REQUEST, { preferObservation: true });
    eq([cold.calls, cold.check.qualified, cold.data.meta.asOf, cold.data.liveOverlay.retainedRefresh, chequing(cold)],
      [PROVIDER_GETS, true, '2026-08-19', undefined, 1375], 'cold process: one provider read, a current check dated on the bank day, balances 1,215 + 160');
    const warm = await serveFixed(Warm, payload(), '2026-08-20T18:02:00.000Z', REQUEST, { preferObservation: true });
    eq([warm.calls, warm.check.source, warm.check.qualified, warm.data.meta.asOf], [0, 'memory', true, '2026-08-19'],
      'warm process: the recently checked cohort is replayed with no provider request, still current on its bank day');
    eq(noAttempt(warm.data), noAttempt(cold.data), 'warm replay serves the same document as the cold read');
    const restarted = await serveFixed(freshProcess(), payload(), '2026-08-20T18:10:00.000Z', REQUEST, { preferObservation: true });
    eq([restarted.calls, restarted.check.qualified], [PROVIDER_GETS, true], 'a restart reads the provider again and is current');
    eq(noAttempt(restarted.data), noAttempt(cold.data), 'cold, warm and restarted processes show one document');
    // Day rollover: the same bank answer is two household days old at Pacific midnight.
    const rolled = await serve(Warm, payload(), '2026-08-21T07:00:00.000Z', { preferObservation: true });
    eq([rolled.calls, rolled.check.qualified, rolled.data.meta.asOf, rolled.data.liveOverlay.retainedRefresh?.attempt?.reason],
      [PROVIDER_GETS, false, '2026-08-19', 'stale-live-cash-evidence'], 'day rollover: retained evidence is not replayed; two days old is the incumbent dated view');
    const justBefore = await serve(freshProcess(), payload(), '2026-08-21T06:59:59.000Z', { preferObservation: true });
    eq([justBefore.check.qualified, justBefore.data.meta.asOf], [true, '2026-08-19'], 'one second before Pacific midnight the same answer is still current');
    // Recovery: the next sync (every account dated the new day) is an ordinary current read.
    const recovered = await serve(Warm, payload({ at: '2026-08-21T18:00:00.000Z', sync: '2026-08-21T17:55:00.000Z' }), '2026-08-21T18:00:00.000Z', { preferObservation: true });
    eq([recovered.check.qualified, recovered.data.meta.asOf, recovered.data.liveOverlay.retainedRefresh], [true, '2026-08-21', undefined],
      'recovery: after the next daily sync the cohort is current on the new day');
    // A mixed cohort serves partially-current on the real path too, and a corrected one recovers.
    const mixedAnswer = payload({ mutate: ONE_LAG });
    const mixedServed = await serve(freshProcess(), mixedAnswer, REQUEST, { preferObservation: true });
    eq([!mixedServed.error, mixedServed.data.liveOverlay.applied, mixedServed.data.meta.asOf,
      mixedServed.data.refreshTrust.displayState], [true, true, '2026-08-20', 'attention-needed'],
      '#1714: a one-behind cohort advances the period on the served path with the lagging balance withheld');
    // Atlas, #2196: the served one-behind answer and its retained replay split the figures the
    // same way — the lagging balance and everything built on the combined cash are withheld, the
    // independent income and Household hold keep printing — and no mixed-day cash sum appears.
    const lagWarm = freshProcess();
    const lagCold = await serve(lagWarm, mixedAnswer, REQUEST, { preferObservation: true });
    const lagReplay = await serveFixed(lagWarm, mixedAnswer, '2026-08-20T18:02:00.000Z', REQUEST, { preferObservation: true });
    const lagSplit = r => [r.data.plan.startingCash.breakdown.find(row => row.id === 'chequing-b').value,
      F.spendableHouseholdCash(r.data.plan), r.data.liveOverlay.applied, r.data.refreshTrust.exactFiguresAvailable];
    eq([lagReplay.calls, lagReplay.check.source, lagReplay.check.qualified], [0, 'memory', true],
      '#2196: the one-behind cohort replays from memory with no provider request');
    eq(lagSplit(lagReplay), lagSplit(lagCold), '#2196: the retained replay publishes the same split as the cold read (the rendered independent figures are proved in the simulator presentation case)');
    // Atlas, #2196 (final): the same admitted provider evidence, only the canonical chequing-b
    // row's date varied (undated vs dated), cold and retained: the PUBLISHED income and Household
    // are present on both, and the combined cash stays withheld. No canonical date is invented.
    const published = r => {
      const advice = F.recommend(r.data.plan, r.data.meta.asOf, F.budgetRecommendInputs(r.data, {}));
      const v = (advice.payPeriodViews || []).find(view => view.role === 'active');
      const has = value => value != null && Number.isFinite(Number(value));
      return [v && has(v.incomeTotal), v && has(v.budgetHold), v && v.operatingPlanUnavailable === true,
        F.spendableHouseholdCash(r.data.plan)];
    };
    const datedCanonical = () => { const d = canonical(); for (const row of d.plan.startingCash.breakdown) if (row.id === 'chequing-b') row.evidenceDate = '2026-08-18'; return d; };
    const undatedCanonical = () => { const d = canonical(); for (const row of d.plan.startingCash.breakdown) if (row.id === 'chequing-b') delete row.evidenceDate; return d; };
    for (const [label, factory] of [['dated', datedCanonical], ['undated', undatedCanonical]]) {
      const proc = freshProcess();
      const cold = await serve(proc, mixedAnswer, REQUEST, { preferObservation: true, canonicalFor: factory });
      const warm = await serveFixed(proc, mixedAnswer, '2026-08-20T18:02:00.000Z', REQUEST, { preferObservation: true, canonicalFor: factory });
      eq([published(cold), published(warm), warm.calls, warm.check.source],
        [[true, true, false, null], [true, true, false, null], 0, 'memory'],
        '#2196: ' + label + ' canonical row, cold and retained: income and Household published, cash withheld');
    }
    eq([lagSplit(lagCold)[0], lagSplit(lagCold)[1]], [null, null],
      '#2196: no cash total is published from the one-behind cohort, cold or replayed');
    const fixed = await serve(freshProcess(), payload(), REQUEST, { preferObservation: true });
    eq(fixed.check.qualified, true, 'the corrected cohort is current at once');

    // 10b. Replay lifetime and monotonic evidence (analyst F2 and F4, scope ruling on #1695).
    //      Morning read from the Aug 19 late-evening sync (balances 1,215 + 160 = 1,375), then the evening
    //      sync of Aug 20 (655 + 160 = 815: the 500 rent and a 60 purchase went out). One fixed context; only the
    //      controller clock moves, as in production.
    const lateSync = '2026-08-20T06:20:00.000Z', eveningSync = '2026-08-21T06:20:00.000Z';
    const morningAnswer = payload({ sync: lateSync });
    const eveningAnswer = payload({ at: '2026-08-21T06:30:00.000Z', sync: eveningSync, balances: [655, 160] });
    const W = freshProcess();
    const m1 = await serveFixed(W, morningAnswer, REQUEST, REQUEST, { preferObservation: true });
    eq([m1.calls, m1.check.qualified, m1.data.meta.asOf, chequing(m1)], [PROVIDER_GETS, true, '2026-08-19', 1375],
      'F2 morning: one provider read, current on the previous bank day (1,375)');
    const m2 = await serveFixed(W, morningAnswer, '2026-08-20T18:02:00.000Z', REQUEST, { preferObservation: true });
    eq([m2.calls, m2.check.source, m2.check.qualified, m2.data.meta.asOf], [0, 'memory', true, '2026-08-19'],
      'F2: a previous-day reading checked two minutes ago still replays and renders current (0 provider calls)');
    const m3 = await serveFixed(W, eveningAnswer, '2026-08-21T06:30:00.000Z', REQUEST, { preferObservation: true });
    eq([m3.calls, m3.check.qualified, m3.data.meta.asOf, chequing(m3)], [PROVIDER_GETS, true, '2026-08-20', 815],
      'F2 evening after the new sync: the old reading no longer replays; the usual request reads the provider and shows the new sync (815)');
    const coldEvening = await serveFixed(freshProcess(), eveningAnswer, '2026-08-21T06:30:00.000Z', REQUEST, { preferObservation: true });
    eq([coldEvening.calls, coldEvening.data.meta.asOf, chequing(coldEvening)], [PROVIDER_GETS, '2026-08-20', 815],
      'F2: a cold process shows the same evening answer');
    // #1797 (LEAD 15, 2026-11-30): a same-day reading lapses after the same gap, so a bank sync that lands later in the
    // day reaches the next attended load. Here nothing new has synced, so the provider is asked and the figures stand.
    // Before #1797 this load replayed with no provider call. The block below also exercises replay inside the gap.
    const m4 = await serveFixed(W, eveningAnswer, '2026-08-21T06:50:00.000Z', REQUEST, { preferObservation: true });
    eq([m4.calls, m4.check.qualified, m4.data.meta.asOf, chequing(m4)], [PROVIDER_GETS, true, '2026-08-20', 815],
      '#1797: twenty minutes later (23:50 Pacific) the same-day reading has lapsed; the provider is asked again and the figures stand (815)');
    // A previous-day reading that is still the newest the bank has, once its check is older than the gap, asks again and stays current.
    const W2 = freshProcess();
    await serveFixed(W2, morningAnswer, REQUEST, REQUEST, { preferObservation: true });
    const sameAgain = await serveFixed(W2, morningAnswer, '2026-08-20T18:30:00.000Z', REQUEST, { preferObservation: true });
    eq([sameAgain.calls, sameAgain.check.qualified, sameAgain.data.meta.asOf], [PROVIDER_GETS, true, '2026-08-19'],
      'F2: no new sync yet: after the gap the provider is asked again and the same previous-day reading is still current');
    // #1797: a same-day bank sync that lands after the first load. Morning read at 11:00 Pacific of a same-day sync
    // (10:00 Pacific, balances 1,000 + 160 = 1,160). At 11:30 Pacific the bank syncs again (900 + 160 = 1,060: a 100
    // purchase went out). A load three minutes after the first check still replays (inside the gap); the first attended
    // load after the gap reads the provider and shows the new sync. Before #1797 it replayed 1,160 until the next day.
    const sameDayFirst = payload({ sync: '2026-08-20T17:00:00.000Z', balances: [1000, 160] });
    const sameDayLater = payload({ at: '2026-08-20T18:40:00.000Z', sync: '2026-08-20T18:30:00.000Z', balances: [900, 160] });
    const S = freshProcess();
    const s1 = await serveFixed(S, sameDayFirst, REQUEST, REQUEST, { preferObservation: true });
    eq([s1.calls, s1.check.qualified, s1.data.meta.asOf, chequing(s1)], [PROVIDER_GETS, true, '2026-08-20', 1160],
      '#1797 first load: one provider read of the same-day sync (1,000 + 160 = 1,160)');
    const s2 = await serveFixed(S, sameDayLater, '2026-08-20T18:03:00.000Z', REQUEST, { preferObservation: true });
    eq([s2.calls, s2.check.source, s2.data.meta.asOf, chequing(s2)], [0, 'memory', '2026-08-20', 1160],
      '#1797: three minutes after the check the reading still replays (inside the gap, no provider call)');
    const s3 = await serveFixed(S, sameDayLater, '2026-08-20T18:40:00.000Z', REQUEST, { preferObservation: true });
    eq([s3.calls, s3.check.qualified, s3.data.meta.asOf, chequing(s3)], [PROVIDER_GETS, true, '2026-08-20', 1060],
      '#1797: the first load after the gap reads the provider and shows the later same-day sync (900 + 160 = 1,060)');
    // Control: no new sync. After the gap the provider is asked again and every figure is unchanged.
    const C = freshProcess();
    const c1 = await serveFixed(C, sameDayFirst, REQUEST, REQUEST, { preferObservation: true });
    const c2 = await serveFixed(C, sameDayFirst, '2026-08-20T18:40:00.000Z', REQUEST, { preferObservation: true });
    eq([c2.calls, c2.check.qualified, c2.data.meta.asOf, chequing(c2)], [PROVIDER_GETS, true, '2026-08-20', 1160],
      '#1797 control: with no new sync, the provider is asked after the gap and the figures are unchanged (1,160)');
    eq(noAttempt(c2.data), noAttempt(c1.data), '#1797 control: the re-read serves the same document as the first read');
    // F4: a newer own-day picture is never superseded by an older provider answer.
    const W3 = freshProcess();
    const own = await serveFixed(W3, payload({ sync: '2026-08-20T17:00:00.000Z', balances: [1000, 160] }), REQUEST, REQUEST, { forceRefresh: true });
    eq([own.check.qualified, own.data.meta.asOf, chequing(own)], [true, '2026-08-20', 1160], 'F4 seed: own-day picture (1,160)');
    const older = await serveFixed(W3, morningAnswer, '2026-08-20T18:20:00.000Z', REQUEST, { forceRefresh: true });
    eq([older.calls, older.check.qualified, older.data.meta.asOf, chequing(older)], [PROVIDER_GETS, false, '2026-08-20', 1160],
      'F4: a forced older previous-day answer does not replace the newer picture (still 1,160 as of the own day, not a current check)');
    // #1719: the refused attempt is recorded as stale bank evidence, not as a generic unavailable read.
    eq(older.data.liveOverlay.retainedRefresh?.attempt?.reason, 'stale-live-cash-evidence',
      'F4: the held-back older answer is recorded as a stale-evidence attempt on the saved picture');
    const after = await serveFixed(W3, morningAnswer, '2026-08-20T18:25:00.000Z', REQUEST, { preferObservation: true });
    // #1797: twenty-five minutes after the own-day check its replay has lapsed, so the ordinary load asks the provider
    // again. The provider still answers with the older reading, and F4 still holds: it never replaces the newer picture.
    eq([after.calls, after.check.qualified, after.data.meta.asOf, chequing(after), after.data.liveOverlay.retainedRefresh?.attempt?.reason],
      [PROVIDER_GETS, false, '2026-08-20', 1160, 'stale-live-cash-evidence'],
      'F4: the next ordinary load after the gap asks again, and the older answer still does not replace the own-day picture (1,160)');
    // Control: an answer with the SAME bank day is not older, so it still replaces (a corrected transaction-only change).
    const W4 = freshProcess();
    await serveFixed(W4, morningAnswer, REQUEST, REQUEST, { forceRefresh: true });
    const sameDayForced = await serveFixed(W4, morningAnswer, '2026-08-20T18:20:00.000Z', REQUEST, { forceRefresh: true });
    eq([sameDayForced.check.qualified, sameDayForced.data.meta.asOf], [true, '2026-08-19'],
      'control: a forced answer on the same bank day is not older and publishes as before');
  } finally { Date.now = realNow; await mock.close(); threads.Worker = RealWorker; }

  console.log('PASS previous-day cash current (OD-068): ' + checks + ' checks; boundary, mixed cohorts, one payment counted once, distinct debits held');
})().catch(error => { console.error(error); process.exitCode = 1; });
