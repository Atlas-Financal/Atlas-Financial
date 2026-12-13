'use strict';

// A late debit and a card authorization in the same category. All purchase
// dates, arrival days and amounts come from the invented economic journal.
const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const Memory = require('../../scripts/server-observation-memory');
const History = require('../../scripts/private-period-history');
const Pg = require('../../scripts/private-period-history-postgres');
const Reader = require('../../scripts/period-history-read');
const { observation } = require('./replay');
const { world, date } = require('./household');
const { loadStackPage } = require('../lib/budget-page-harness');

const stamp = n => date(n) + 'T18:00:00.000Z';
const setup = { start: 0, rows: [], entries: [], configure(w) { w.bills = []; w.obligations = []; } };
function charge(id, key, cents, when, sync, fields = {}) {
  return { id, key, cents, when, sync, label: 'Groceries', payee: 'Invented shop', ...fields };
}
const late = charge(930001, 'weekly', 20000, 12, 17, { payee: 'Invented orchard' });
const pending = charge(930002, 'card', 8000, 13, 13, { pending: true, until: 18,
  raw: { plaid_metadata: { transaction_id: 'auth-one' } } });
const final = charge(930003, 'card', 9145, 15, 15, {
  raw: { plaid_metadata: { transaction_id: 'final-one', pending_transaction_id: 'auth-one' } } });

async function read(day, rows, edit, at = stamp(day)) {
  const entries = rows.filter(row => !row.pending).map(({ id, key, cents, when }) => ({ id, key, cents, day: when }));
  const events = [setup, { start: 0, entries, rows }];
  const input = world(73, day, events);
  input.payload.fetchedAt = at;
  if (edit) edit(input);
  const result = await observation(73, day, events, null, input);
  assert.ok(result.qualified);
  return { ...result, input: { ...input, periods: [] } };
}

function session() {
  const memory = Memory.create();
  return (reading, household = 'invented', context = 'same-plan') => {
    const { data, payload } = reading, checkedAt = payload.fetchedAt;
    memory.publish(context, { schema: Memory.SCHEMA, payload }, {
      context, householdAccountId: household, lastBudgetAccountId: household,
      credentialSource: 'env', checkedAt, data,
    }, undefined, Forecast.cardActivityForDisplay(data));
    return memory.withLastKnownCardActivity(context, household, checkedAt, data);
  };
}

function save(reading) {
  const candidate = History.captureClosing(reading.input, { now: () => new Date(date(14) + 'T19:00:00Z') });
  const original = Pg.project(candidate);
  const saved = structuredClone(original);
  const row = Reader.served(original);
  row.content.publication = { ...row.content.publication, paydayTransferReadAt: original.content.provenance.fetchedAt };
  const served = structuredClone(row);
  return { row, unchanged() { assert.deepEqual(original, saved); assert.deepEqual(row, served); } };
}

async function show(data, archive) {
  const page = await loadStackPage({ data: { ...data, periodHistory: [archive.row] } });
  assert.equal(page.status(), 'rendered');
  const views = page.context().recommendation.payPeriodViews;
  const old = views.find(v => v.start === date(0)), current = views.find(v => v.start === date(14));
  assert.ok(old.capturedClose);
  page.selectPeriod(old.start);
  const groceries = v => v.householdBudget.find(row => row.id === 'groceries').spent;
  archive.unchanged();
  return { closed: [groceries(old), old.budgetHold, old.stackSummary.surplus.amount],
    header: old.stackSummary.closedBudget?.actual?.amount, plan: old.stackSummary.closedBudget?.planned?.amount,
    current: [groceries(current), current.budgetHold, current.stackSummary.surplus.amount],
    cash: [current.stackSummary.billsAccount.now.amount, current.bankCheck.closing.balance,
      current.bankCheck.gap, current.bankCheck.countedOut, current.opening],
    original: old.closeStackSurplus.amount, html: page.blockHtml('waterfall') };
}

async function proveLateRowAfterClose() {
  const original = await read(14, [late]), recorded = save(original), publish = session();
  const initial = await show(publish(original), recorded);
  assert.deepEqual(initial.closed, [26.28, 26.28, 2288.14]);
  const onTime = save(await read(14, [{ ...late, sync: 12 }]));
  const received = await read(17, [late]);
  const control = await show(received.data, onTime);
  const updated = await show(publish(received), recorded);
  assert.deepEqual(updated.closed, [226.28, 226.28, 2088.14]);
  assert.equal(updated.header, 226.28, 'the Budget headline agrees with the rows');
  assert.equal(updated.plan, initial.plan, 'the saved plan has not changed');
  assert.ok(Number.isFinite(updated.plan));
  const missing = structuredClone(recorded.row);
  missing.content.publication.householdBudget[0].spent = null;
  assert.equal((await show(received.data, { row: missing, unchanged() {} })).header, undefined,
    'a partial saved total cannot be reported as the whole Budget');
  assert.deepEqual(updated.closed, control.closed);
  assert.deepEqual(updated.current, control.current);
  assert.deepEqual(updated.cash, control.cash);
  assert.equal(updated.original, 2288.14);
  assert.match(updated.html, /data-original-close/);
  assert.match(updated.html, /Budget updated Oct 26/);
  for (const next of [await read(17, [late], null, date(17) + 'T18:30:00Z'), await read(18, [late]),
    await read(19, [{ ...late, until: 19 }])]) {
    assert.deepEqual((await show(publish(next), recorded)).closed, updated.closed, 'one delivery, one correction');
  }
  assert.deepEqual((await show(session()(received), recorded)).closed, initial.closed, 'cold totals cannot prove membership');
  const changed = session();
  changed(original);
  assert.equal(changed(received, 'another').liveOverlay.previousBudgetReview, undefined);
  const edited = session();
  edited(original);
  edited(received);
  const moved = await read(18, [{ ...late, label: 'Restaurants' }]);
  assert.equal(edited(moved).liveOverlay.previousBudgetReview, undefined, 'a category edit contradicts the first attribution');
  const existing = session();
  existing(await read(14, [{ ...late, sync: 12 }]));
  assert.equal(existing(moved).liveOverlay.previousBudgetReview, undefined, 'an old row moved to a new category is not new spending');
  const rekeyed = session();
  rekeyed(await read(14, [{ ...late, sync: 12 }]));
  const renamed = await read(18, [{ ...late, id: 930020, label: 'Restaurants' }]);
  assert.equal(rekeyed(renamed).liveOverlay.previousBudgetReview, undefined, 'a new ID cannot bypass the old purchase check');

  const hold = await read(14, [pending, final]), held = save(hold);
  const before = await show(hold.data, held);
  assert.deepEqual(before.closed, [106.28, 106.28, 2208.14]);
  const linked = session();
  linked(hold);
  const post = await read(15, [pending, final]);
  const after = await show(linked(post), held);
  assert.deepEqual(after.closed, initial.closed);
  assert.deepEqual(after.current, (await show(post.data, held)).current, 'the actual charge stays in the new Budget');
  assert.equal(linked(await read(16, [pending])).liveOverlay.previousBudgetReview, undefined,
    'if the bank shows the authorization again without the posting, withdraw the correction');
  for (const events of [[pending], [pending, { ...final, raw: {} }], [pending, { ...final, payee: 'Different shop' }],
    [pending, final, charge(930004, 'card', 700, 15, 15), charge(930005, 'card', -700, 15, 15)]]) {
    const ambiguous = session();
    ambiguous(hold);
    const attempt = await read(18, events);
    assert.deepEqual((await show(ambiguous(attempt), held)).closed, before.closed, 'no proof of replacement');
  }
  const together = session();
  const both = [pending, late, { ...final, sync: 17 }];
  const first = await read(14, both), mixed = save(first);
  together(first);
  const arrived = await read(17, both);
  const combined = await show(together(arrived), mixed);
  assert.equal(combined.original, 2208.14);
  assert.match(combined.html, /Original close/);
  assert.deepEqual(combined.cash, (await show(arrived.data, mixed)).cash);
  assert.deepEqual(combined.closed, updated.closed, 'add 200, release 80, count neither twice');
  assert.deepEqual((await show(together(await read(18, both)), mixed)).closed, updated.closed);
  const partial = session();
  partial(first);
  const short = structuredClone(arrived);
  short.data.liveOverlay.currentPeriodActuals.transactionWindow.startDate = date(11);
  assert.deepEqual((await show(partial(short), mixed)).closed, before.closed);
  const unproved = session();
  unproved(first);
  const vanished = await read(18, [pending, late]);
  assert.deepEqual((await show(unproved(vanished), mixed)).closed, before.closed, 'a net increase cannot retire an absent hold');

  // The actual savings transfer sets Surplus. It carries a newer read
  // date than the original close and cannot suppress the spending update.
  const move = [charge(930011, 'bills', 9337, 14, 17, { label: 'Transfer', payee: 'AB811 TFR-TO ACCT' }),
    charge(930012, 'pool', -9337, 14, 17, { label: 'Transfer', payee: 'AB811 TFR-FR ACCT' })];
  const start = await read(14, [...both, ...move]), swept = save(start);
  const end = await read(17, [...both, ...move]), observed = session();
  observed(start);
  const settled = await show(observed(end), swept);
  assert.deepEqual(settled.closed, [226.28, 226.28, 93.37]);
  assert.equal(settled.header, 226.28, 'the Budget still shows spending when a transfer is the true Surplus');
  assert.equal(settled.original, 2208.14);
  assert.match(settled.html, /Transferred Oct 23/);
  assert.match(settled.html, /Budget updated Oct 26/);

  // The original 93.37 was already proved at close. A later read can
  // add another pair without making the new period pay for it twice.
  const originalPair = move.map(tx => ({ ...tx, sync: 14 }));
  const additional = [charge(930013, 'bills', 2000, 14, 17, { label: 'Transfer', payee: 'AB812 TFR-TO ACCT' }),
    charge(930014, 'pool', -2000, 14, 17, { label: 'Transfer', payee: 'AB812 TFR-FR ACCT' })];
  const initialPair = await read(14, originalPair), kept = save(initialPair), see = session();
  const onPayday = await show(see(initialPair), kept);
  assert.equal(onPayday.original, 93.37);
  const later = await read(17, [...originalPair, ...additional]);
  const corrected = await show(see(later), kept);
  assert.equal(corrected.closed[2], 113.37);
  assert.equal(corrected.original, 93.37);
  assert.match(corrected.html, /data-original-close[^]*?\$93\.37/);
  const once = await show(later.data, kept);
  assert.deepEqual(corrected.cash, once.cash);
  assert.deepEqual(corrected.current, once.current);
  assert.equal(once.closed[2], 93.37, 'without original pair evidence, keep the saved amount');
  assert.equal((await show(see(later), kept)).closed[2], 113.37);
  const other = session();
  other(initialPair);
  const replacedPair = originalPair.map(tx => ({ ...tx, id: tx.id + 1000 }));
  const replacement = await read(17, [...replacedPair, ...additional]);
  assert.equal((await show(other(replacement), kept)).closed[2], 93.37, 'equal totals cannot establish the original identities');
  kept.unchanged();
}

module.exports = { proveLateRowAfterClose };
