'use strict';

const assert = require('node:assert/strict');
const History = require('../../scripts/private-period-history');
const Live = require('../../scripts/live-plan');
const Pg = require('../../scripts/private-period-history-postgres');
const Capture = require('../../scripts/period-history-refresh-capture');
const Reader = require('../../scripts/period-history-read');
const { loadStackPage } = require('../lib/budget-page-harness');
const { date, world, terms } = require('./household');
const { observation } = require('./replay');

// The journal owns cents, direction and posting state. The same ids survive a
// pending-to-posted update. Two separately referenced pairs are two transfers.
function transfer(id, cents, { when = 14, from = 'bills', to = 'pool', pending = false, note } = {}) {
  const legs = [[from, cents, 'TO'], [to, -cents, 'FR']];
  return { start: when,
    entries: pending ? [] : legs.map(([key, cents]) => ({ key, day: when, cents })),
    rows: legs.map(([key, cents, direction], index) => ({ id: 910000 + id * 2 + index,
      when, sync: when, key, cents, pending, label: 'Transfer', notes: index === 0 ? note : undefined,
      payee: 'AB' + (100 + id) + ' TFR-' + direction + ' ACCT' })) };
}

// SETUP (D24/D37, D15/G2): the closed period's bills are settled by payments that carry their own history. A bill with no
// note, link or earlier payment of its own stays Due, so the close would be partial and refused, not saved. Each scheduled item
// has a payment one month earlier (its history) and one inside the closed period (Oct 9 to 22), named by payee, and each card
// minimum is a noted card payment. Cents are the world's own terms. No figure here belongs to any household.
function settledBills() {
  const t = terms(73);
  const rows = [], entries = [];
  const out = (id, when, key, cents, label, extra = {}) => {
    rows.push({ id: 930000 + id, when, sync: when, key, cents, label, ...extra });
    entries.push({ id: 930000 + id, key, cents, day: when });
  };
  for (const [i, when] of [-27, 3].entries()) {
    out(10 + i, when, 'bills', t.bill, 'Utilities', { payee: 'Invented kiln' });
    out(20 + i, when, 'bills', t.subscription, 'Subscriptions', { payee: 'PAYPAL *ORBIT', raw: { recurring_id: 97233 } });
  }
  // The three scheduled minimums (card, HELOC, second card), each a Bills debit whose ledger note names its card, on the 18th.
  for (const [i, [to, cents, name]] of [['card', t.min, 'Travel Visa'], ['line', t.lineMin, 'HELOC'], ['second', 1103, 'TD Cash Back Visa']].entries()) {
    const pay = transfer(40 + i, cents, { to, when: 9, note: 'card payment: ' + name });
    rows.push(...pay.rows); entries.push(...pay.entries);
  }
  return { start: -27, entries, rows, configure: w => { w.bills.find(b => b.id === 'bell').rule.lunchMoneyRecurringIds = ['97233']; } };
}

async function read(events, time) {
  return readAt(14, events, time);
}

async function readAt(day, own, time) {
  const events = [settledBills(), ...own];
  const input = world(73, day, events);
  if (time) input.payload.fetchedAt = date(day) + time;
  const reading = await observation(73, day, events, null, input);
  assert.ok(reading.qualified);
  return { input: { data: input.data, periods: [], identity: input.identity,
    accountMap: input.accountMap, payload: input.payload }, data: reading.data };
}

async function view(data, start = date(0)) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectPeriod(start), start);
  const { simOptions, planOptions, payPeriodViews: views } = page.context().recommendation;
  for (const options of [simOptions, planOptions]) assert.equal(Object.hasOwn(options, 'paydayTransferReadAt'), false);
  return { surplus: views.find(row => row.start === start).stackSummary.surplus,
    current: views.find(row => row.start === date(14)).stackSummary.surplus,
    html: page.blockHtml('waterfall'),
    chip: page.blockHtml('timeline').split(`data-stack-period="${start}"`)[1].split('</button>')[0] };
}

async function loadHistory(store, data) {
  let loaded;
  const ready = new Promise(resolve => { loaded = resolve; });
  const reader = Reader.create({ env: { ATLAS_PERIOD_HISTORY_CAPTURE: 'on' }, openStore: async () => store,
    gate: { tryAcquire: () => () => {} }, log: loaded });
  reader.withHistory(data);
  await ready;
  return reader;
}

async function provePaydayTransferSurplus() {
  const pending = await read([transfer(1, 1234, { pending: true })]);
  const posted = await read([transfer(1, 1234)], 'T18:15:00.000Z');
  const one = await view(posted.data);
  assert.equal(one.surplus.amount, 12.34);
  assert.equal(one.surplus.asOf, date(14));
  const small = await read([transfer(1, 49)], 'T18:15:00.000Z');
  const cents = await view(small.data);
  assert.equal(cents.surplus.amount, 0.49);
  assert.equal(cents.surplus.basis, 'posted-payday-transfer');
  assert.match(cents.html, /data-source="stackSummary\.surplus\.amount">\+\$0\.49<\/span>/);
  assert.match(cents.chip, /data-stack-chip-amount>\+\$0\.49<\/span>/);
  const current = await view(small.data, date(14));
  assert.equal(current.surplus.amount, 1833.03);
  assert.match(current.html, /data-source="stackSummary\.surplus\.amount">\+\$1,833\.03<\/span>/);
  // OUTDATED display (product comment public/stack-shell.js:331 "CORE1-r3: one Surplus figure, one home ... cents when fractional"): the chip prints the same exact amount as the waterfall line above (+$1,833.03),
  // as it already does for the 0.49 and 43.21 chips here. The old chip rounded to whole dollars. Same figure, exact cents.
  assert.match(current.chip, /data-stack-chip-amount>\+\$1,833\.03<\/span>/);
  const early = await view(pending.data);
  assert.notEqual(early.surplus.basis, 'posted-payday-transfer');

  const late = await read([transfer(1, 1234), transfer(2, 2345), transfer(3, 5678, { to: 'reserve' }),
    transfer(4, 3456, { from: 'weekly' }), transfer(5, 4567, { when: 13 }),
    transfer(6, 6789, { note: 'card payment: Travel Visa' })], 'T18:30:00.000Z');
  const total = await view(late.data);
  assert.equal(total.surplus.amount, 35.79);
  assert.match(total.html, /Transferred Oct 23/);
  // The 67.89 card payment (Amendments 3.8 and 3.11): 2.11 of it repays today's purchase of 2.11, which the Budget already counted. The 2.11 of
  // Oct 9 is not open any more: the payment of 34.37 on Oct 18 repaid it, and the same dollars repay once. So 67.89 - 2.11 = 65.78 is new money
  // out of Bills. Income 2,314.42 - Budget 481.39 = 1,833.03 before it, and 1,833.03 - 65.78 = 1,767.25 after it.
  assert.equal(early.current.amount, 1833.03);
  assert.equal(total.current.amount, 1767.25);
  assert.equal(Math.round((early.current.amount - total.current.amount) * 100), 6789 - 211);
  assert.notEqual(total.current.basis, 'posted-payday-transfer');

  // September 11 is the first September payday in this calendar. August 28 is a
  // payday too, but a transfer on it cannot close its preceding period as actual.
  const edges = await read([transfer(1, 1717, { when: -28 }), transfer(2, 1818, { when: -42 })]);
  const september = await view(edges.data, date(-42));
  assert.equal(september.surplus.amount, 17.17);
  assert.equal(september.surplus.asOf, '2026-09-11');
  assert.notEqual((await view(edges.data, date(-56))).surplus.basis, 'posted-payday-transfer');

  const rows = [], candidates = [];
  const store = {
    async read(query) {
      return query?.revisionId ? rows.find(row => row.revisionId === query.revisionId) : rows.map(History.metadata);
    },
    async append({ candidate }) {
      const projected = Pg.project(candidate);
      const decision = History.contract.planAppend(rows, candidate);
      if (decision.status === 'duplicate') return { status: 'duplicate' };
      rows.push({ ...projected, ...decision.chain, revisionId: String(rows.length + 1) });
      candidates.push(candidate);
      return { status: 'appended' };
    },
  };
  const now = () => new Date(date(14) + 'T22:00:00Z');
  const capture = reading => Capture.captureOnce({ input: reading.input, store, now });
  const close = History.captureClosing(pending.input, { now });
  await store.append({ candidate: close });
  assert.equal(close.content.publication.paydayTransferDate, undefined);
  const tiedClose = await read([transfer(9, 9999)]);
  assert.equal((await capture(tiedClose)).closing, 'already-captured', 'a tie cannot revise the original closing');
  // Read the original before any transfer correction exists. Each page below
  // sees this same sealed close, including the competing observation at its own fetch time.
  const original = await loadHistory(store, pending.data);
  const sealed = async data => (await view(original.withHistory(data))).surplus;
  // (s24 item 2, 3.3): with the closed period's bills settled it is figured from ACTUALS. Hand: income 2314.42
  // (one payday, Oct 9) - bills 205.20 (kiln 65.76 + bell 13.14 + minimums 34.37 + 80.90 + 11.03, all paid) - spending 22.05
  // (groceries) = 2087.17, basis period-formula. The two card stall rows, 2.11 and 2.12, are repaid by the 34.37 and the 11.03, so they are
  // inside the minimums (one hold per card, 3.8) and take nothing more. The old null was the unsettled-bills world.
  assert.equal((await sealed(pending.data)).amount, 2087.17);
  assert.equal((await sealed(pending.data)).basis, 'period-formula');
  const retainedFirst = Live.withLatestCompleteRefresh({ data: posted.data, checkedAt: posted.input.payload.fetchedAt },
    { source: 'provider', checkedAt: date(14) + 'T21:00:00Z', reason: 'provider-unavailable' }, true);
  const withheldFirst = { ...posted.data, liveOverlay: { ...posted.data.liveOverlay, operatingPlan: 'unavailable' } };
  for (const data of [retainedFirst, withheldFirst, tiedClose.data]) {
    const kept = await sealed(data);
    assert.equal(kept.amount, 2087.17, 'the saved close keeps its actuals figure; none of these readings is a posted payday transfer');
    assert.notEqual(kept.basis, 'posted-payday-transfer');
  }
  assert.equal((await sealed(posted.data)).amount, 12.34);
  await capture(posted);
  await capture(late);
  await capture(late);
  const tiedCorrection = await read([transfer(8, 8888)], 'T18:30:00.000Z');
  assert.equal((await capture(tiedCorrection)).closing, 'already-captured', 'a tie cannot replace saved transfer evidence');
  // An unrelated changed reserve posting changes the evidence fingerprint,
  // but the period's two posted transfers still support the very same cents.
  await capture(await read([transfer(1, 1234), transfer(2, 2345), transfer(3, 8765, { to: 'reserve' })], 'T18:45:00.000Z'));
  const corrections = candidates.filter(c => c.content.kind === 'actual-correction');
  assert.deepEqual(corrections.map(c => c.content.publication.balanceAfterDeductions), [12.34, 35.79]);
  assert.equal(candidates.filter(c => c.content.kind === 'closing').length, 1);
  assert.deepEqual(History.replayPublication(close), close.content.publication);
  assert.equal(History.replayPublication(corrections[1]).balanceAfterDeductions, 35.79);

  const empty = (await read([])).data;
  const reader = await loadHistory(store, empty);
  const saved = await view(reader.withHistory(empty));
  assert.equal(saved.surplus.amount, 35.79);
  assert.match(saved.html, /Transferred Oct 23/);
  assert.equal(saved.current.amount, early.current.amount);

  // An archive revision and a served overlay carry separate clocks. A later failed
  // attempt does not make the retained observation a new source of corrections.
  const newer = await read([transfer(1, 1234), transfer(2, 2345), transfer(7, 1010)]);
  const fetchedAt = date(14) + 'T20:00:00.000Z';
  newer.input.payload.fetchedAt = fetchedAt;
  const fresh = Live.fromObservation(newer.input).data;
  const archivedWith = async data => (await view(reader.withHistory(data))).surplus.amount;
  assert.equal(await archivedWith(fresh), 45.89);
  const retained = Live.withLatestCompleteRefresh({ data: fresh, checkedAt: fetchedAt },
    { source: 'provider', checkedAt: date(14) + 'T21:00:00Z', reason: 'provider-unavailable' }, true);
  assert.equal(await archivedWith(retained), 35.79);
  assert.equal(await archivedWith(tiedCorrection.data), 35.79, 'equal fetch time leaves the archive in charge');
  const held = structuredClone(fresh);
  held.liveOverlay.operatingPlan = 'unavailable';
  assert.equal(await archivedWith(held), 35.79);
  const truncated = structuredClone(fresh);
  truncated.liveOverlay.currentPeriodActuals.transactionWindow.truncated = true;
  assert.equal(await archivedWith(truncated), 35.79);

  // Atlas BLOCKERS FOUND on #2192 at 0e2826b9 (record 7440002113), direction 2:
  // a newer cohort with only a later in-window pair does not replace the
  // retained earlier proved date (the archive's latest correction here is
  // 35.79 on the earlier date; the 45.89 live figure is not yet archived).
  const laterOnly = await readAt(17, [transfer(20, 9999, { when: 17 })], 'T21:00:00.000Z');
  assert.equal(await archivedWith(laterOnly.data), 35.79);

  // Dot BLOCKERS FOUND on #2192 at aa187a4b (record 7442009123), direction 2
  // continued: capturing that later-only observation must not replace the
  // earlier proof on cold reopen. The later-only reading is fetched on day 17,
  // so its capture runs on a day-17 clock — the day-14 clock would reject a
  // source newer than itself before any correction is attempted.
  const nowLater = () => new Date(date(17) + 'T22:00:00Z');
  const captureLater = reading => Capture.captureOnce({ input: reading.input, store, now: nowLater });
  await captureLater(laterOnly);
  await captureLater(laterOnly);
  assert.deepEqual(candidates.filter(c => c.content.kind === 'actual-correction')
    .map(c => c.content.publication.balanceAfterDeductions), [12.34, 35.79]);
  const emptyLaterOnly = (await read([])).data;
  const coldLaterOnly = await loadHistory(store, emptyLaterOnly);
  const coldSaved = await view(coldLaterOnly.withHistory(emptyLaterOnly));
  assert.equal(coldSaved.surplus.amount, 35.79);
  assert.match(coldSaved.html, /Transferred Oct 23/);

  await capture(newer);
  await capture(late);
  await capture(newer);
  assert.deepEqual(candidates.filter(c => c.content.kind === 'actual-correction')
    .map(c => c.content.publication.balanceAfterDeductions), [12.34, 35.79, 45.89]);

  // #1796 (Dale, #821 7431852402): a paired transfer up to 3 days after
  // payday closes the period; one day later does not.
  const day3 = await readAt(17, [transfer(11, 4321, { when: 17 })], 'T18:15:00.000Z');
  const third = await view(day3.data);
  assert.equal(third.surplus.amount, 43.21);
  assert.equal(third.surplus.basis, 'posted-payday-transfer');
  assert.equal(third.surplus.asOf, date(17));
  assert.match(third.chip, /data-stack-chip-amount>\+\$43\.21<\/span>/);
  const day4 = await readAt(18, [transfer(11, 4321, { when: 18 })], 'T18:15:00.000Z');
  const fourth = await view(day4.data);
  // Four days after payday is no sweep; the finished period reads from actuals (2087.17), never as a posted transfer.
  assert.equal(fourth.surplus.amount, 2087.17);
  assert.notEqual(fourth.surplus.basis, 'posted-payday-transfer');

  // Atlas BLOCKERS FOUND on #2192 at 0e2826b9 (record 7440002113), direction 1,
  // warm to cold: a later qualified observation proves an earlier transfer of
  // the same amount; the archive keeps the earlier date.
  const rows2 = [], candidates2 = [];
  const store2 = {
    async read(query) {
      return query?.revisionId ? rows2.find(row => row.revisionId === query.revisionId) : rows2.map(History.metadata);
    },
    async append({ candidate }) {
      const projected = Pg.project(candidate);
      const decision = History.contract.planAppend(rows2, candidate);
      if (decision.status === 'duplicate') return { status: 'duplicate' };
      rows2.push({ ...projected, ...decision.chain, revisionId: String(rows2.length + 1) });
      candidates2.push(candidate);
      return { status: 'appended' };
    },
  };
  const now2 = () => new Date(date(17) + 'T22:00:00Z');
  const capture2 = reading => Capture.captureOnce({ input: reading.input, store: store2, now: now2 });
  const close2 = History.captureClosing(pending.input, { now: now2 });
  await store2.append({ candidate: close2 });
  const plus3 = await readAt(17, [transfer(11, 4321, { when: 17 })], 'T18:15:00.000Z');
  const warmPlus3 = await view(plus3.data);
  assert.equal(warmPlus3.surplus.amount, 43.21);
  assert.equal(warmPlus3.surplus.asOf, date(17));
  await capture2(plus3);
  const earlier = await readAt(17, [transfer(11, 4321, { when: 17 }), transfer(12, 4321, { when: 14 })], 'T19:15:00.000Z');
  const warmEarlier = await view(earlier.data);
  assert.equal(warmEarlier.surplus.amount, 43.21);
  assert.equal(warmEarlier.surplus.asOf, date(14));
  await capture2(earlier);
  assert.deepEqual(candidates2.filter(c => c.content.kind === 'actual-correction')
    .map(c => [c.content.publication.paydayTransferDate, c.content.publication.balanceAfterDeductions]),
    [[date(17), 43.21], [date(14), 43.21]]);
  const reader2 = await loadHistory(store2, empty);
  const cold = await view(reader2.withHistory(empty));
  assert.equal(cold.surplus.amount, 43.21);
  assert.equal(cold.surplus.asOf, date(14));
}

module.exports = { provePaydayTransferSurplus };
