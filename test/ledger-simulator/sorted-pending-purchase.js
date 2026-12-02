'use strict';

const assert = require('node:assert/strict');
const { loadStackPage } = require('../lib/budget-page-harness');
const { buildPacket } = require('../../scripts/assistant-packet');
const { observation, publish } = require('./replay');

async function proveSortedPendingPurchase() {
  const day = 4;
  const pending = { id: 555001, key: 'card', label: 'Groceries', payee: 'Invented bakery',
    cents: 4187, when: day - 1, sync: day - 1, pending: true,
    raw: { original_name: 'Invented bakery', plaid_metadata: { transaction_id: 'invented-auth' } } };
  const posted = { ...pending, id: 555002, when: day, sync: day, pending: false,
    raw: { original_name: 'Invented bakery', plaid_metadata: { transaction_id: 'invented-post' } } };
  const linked = { ...posted, raw: { ...posted.raw,
    plaid_metadata: { ...posted.raw.plaid_metadata, pending_transaction_id: 'invented-auth' } } };

  async function read(rows, sheetCents = null) {
    // Only posted debits change the issuer's independently supplied balance.
    const entries = rows.filter(row => !row.pending).map(row => ({
      id: row.id, key: row.key, cents: row.cents, day: row.when,
    }));
    const reading = await observation(73, day, [{ start: day - 1, entries, rows }]);
    assert.equal(reading.exception, null);
    assert.equal(reading.qualified, true);
    const { currentPeriodActuals } = reading.data.liveOverlay;
    const byLocalId = new Map(currentPeriodActuals.transactions.map(row => [row.id, row]));
    const delivered = new Map(reading.join.map(link => [Number(link.transactionId), byLocalId.get(link.localId)]));
    const groceries = publish(reading).view.budgets.find(row => row.id === 'groceries');
    const ids = new Set(rows.map(row => row.id));
    if (sheetCents !== null) {
      const page = await loadStackPage({ data: reading.data, periods: { monthly: [] } });
      assert.equal(page.status(), 'rendered');
      assert.ok(page.blockHtml('cards').includes('data-stack-sheet="budget:groceries"'));
      const sheet = page.sandbox.StackSheet.html(page.context(), 'budget:groceries');
      const shown = '$' + (sheetCents / 100).toFixed(2);
      assert.equal(sheet.split(shown).length - 1, 1, 'one purchase on the served Groceries sheet');
      const assistant = buildPacket({ data: reading.data, periods: { monthly: [] },
        questionsMarkdown: '', env: {}, now: reading.payload.fetchedAt });
      const held = assistant.uncertainty.incompleteCategoryCoverage.heldCurrentPeriod;
      assert.equal(held.status, 'ok');
      assert.equal(held.complete, true);
      assert.equal(held.count, 0, 'this invented period has no unclassified purchase to hold');
    }
    return { row: id => delivered.get(id), spent: groceries.spent,
      details: groceries.rows.filter(row => ids.has(row.id)).map(row => [row.id, row.cents]) };
  }

  const empty = await read([]);
  const lone = await read([pending], pending.cents);
  const authorization = lone.row(pending.id);
  assert.equal(authorization.pendingTreatment, 'counted-for-current-forecast');
  assert.equal(authorization.pending, true);
  assert.equal(authorization.savingsPostingEvidence, 'pending');
  assert.equal(lone.spent - empty.spent, pending.cents);
  assert.deepEqual(lone.details, [[pending.id, pending.cents]]);

  const singlePosting = await read([posted]);
  assert.equal(singlePosting.row(posted.id).pendingTreatment, 'confirmed-settled');
  assert.equal(singlePosting.spent, lone.spent);

  // A native predecessor on the same account owns the transition even if the posting differs.
  const repriced = { ...linked, cents: 4921 };
  const native = await read([pending, repriced], repriced.cents);
  assert.equal(native.row(pending.id), undefined);
  assert.equal(native.spent - empty.spent, repriced.cents);
  assert.deepEqual(native.details, [[posted.id, repriced.cents]]);

  // Rank 3 belongs to the existing reader. A second, unrelated counted authorization
  // must not disturb the bank-description and exact-amount proof.
  const other = { ...pending, id: 555004, cents: 6123, payee: 'Invented fabric',
    raw: { original_name: 'Invented fabric' } };
  const exact = await read([other, pending, posted]);
  assert.equal(exact.row(pending.id).pending, true);
  assert.equal(exact.row(other.id).pendingTreatment, 'counted-for-current-forecast');
  assert.equal(exact.spent - empty.spent, other.cents + posted.cents);
  assert.deepEqual(exact.details.sort((a, b) => a[0] - b[0]), [[posted.id, posted.cents], [other.id, other.cents]]);

  const gap = await read([pending, { ...posted, cents: repriced.cents }]);
  assert.equal(gap.row(pending.id).pendingPostedDuplicate, false);
  assert.equal(gap.spent - empty.spent, pending.cents + repriced.cents);
  assert.deepEqual(gap.details, [[pending.id, pending.cents], [posted.id, repriced.cents]]);

  const competing = await read([pending, linked, { ...linked, id: 555003 }]);
  for (const id of [pending.id, linked.id, 555003]) assert.equal(competing.row(id).pendingPostedAmbiguous, true);
  assert.equal(competing.row(pending.id).pendingTreatment, 'unresolved');
  const crossAccount = await read([pending, { ...linked, key: 'second' }]);
  for (const id of [pending.id, linked.id]) {
    assert.ok(crossAccount.row(id), 'a predecessor on another account cannot remove either row');
    assert.equal(crossAccount.row(id).pendingPostedAmbiguous, true);
  }

  const distinct = await read([pending, { ...posted, when: pending.when, raw: { ...posted.raw,
    plaid_metadata: { transaction_id: 'invented-post', pending_transaction_id: 'another-auth' } } }]);
  assert.equal(distinct.row(posted.id).distinctPendingId, distinct.row(pending.id).id);
  assert.equal(distinct.row(pending.id).pendingPostedDuplicate, false);
  assert.equal(distinct.row(pending.id).pendingTreatment, 'unresolved', 'keep the existing distinct-authorization qualification');

  const twoPending = await read([pending, { ...pending, id: 555005, raw: { original_name: 'Invented bakery',
    plaid_metadata: { transaction_id: 'another-auth' } } }]);
  assert.equal(twoPending.spent - empty.spent, 2 * pending.cents);
  assert.deepEqual(twoPending.details, [[pending.id, pending.cents], [555005, pending.cents]]);
}

module.exports = { proveSortedPendingPurchase };
