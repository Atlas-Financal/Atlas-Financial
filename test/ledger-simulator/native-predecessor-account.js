'use strict';

const assert = require('node:assert/strict');
const { account, terms, world } = require('./household');
const { observation, publish } = require('./replay');

async function proveNativePredecessorAccount() {
  const seed = 73;
  const day = 4;
  const billCents = terms(seed).bill;
  const cardCents = 4227;
  const savingsCents = 6863;
  const surfaces = [
    { name: 'Bills', key: 'bills', other: 'weekly', label: 'Utilities', payee: 'Invented kiln',
      cents: billCents, figure: 'billsEnd' },
    { name: 'Credit', key: 'card', other: 'second', label: 'Groceries', payee: 'Invented card shop',
      cents: cardCents, figure: 'cardSpent' },
    { name: 'Savings', key: 'weekly', other: 'bills', label: 'Shopping', payee: 'Invented kite shop',
      cents: savingsCents, tags: [72101], figure: 'goalKiteSpent' },
  ];

  async function read(surface, { native = true, missing, different = false, competingClaim = false } = {}) {
    const { key, other, label, payee, cents, tags } = surface;
    const pending = {
      id: 555001, key: different ? other : key, label, payee, cents, tags,
      when: day - 1, sync: day - 1, pending: true,
      raw: { plaid_metadata: { transaction_id: 'invented-authorization' } },
    };
    const posted = {
      id: 555002, key, label, payee, cents, tags, when: day, sync: day,
      raw: { plaid_metadata: { transaction_id: 'invented-posting',
        ...(native ? { pending_transaction_id: 'invented-authorization' } : {}) } },
    };
    // Only the posting moves the independent cash/card stock. The authorization
    // is still visible in the provider's pending census.
    const rowsToDeliver = competingClaim ? [pending, { ...pending, id: 555003, key: other }, posted] : [pending, posted];
    const events = [{ start: day - 1, entries: [{ id: posted.id, key, cents, day }], rows: rowsToDeliver }];
    const input = world(seed, day, events);
    if (missing) {
      const row = input.payload.transactions.find(tx => tx.id === (missing === 'pending' ? pending.id : posted.id));
      delete row.plaid_account_id;
    }
    const reading = await observation(seed, day, events, null, input);
    assert.equal(reading.exception, null);
    const packet = reading.data.liveOverlay.currentPeriodActuals;
    const rows = packet.transactions.filter(tx => tx.amount === cents / 100)
      .map(tx => [tx.pending, tx.atlasAccountId, tx.pendingPostedAmbiguous]);
    return { ...publish(reading).view, rows };
  }

  for (const surface of surfaces) {
    for (const missing of ['pending', 'posted']) {
      const proof = await read(surface, { missing });
      const caseName = surface.name + ' missing ' + missing + ' account';
      assert.equal(proof.amounts.bad, null, caseName + ' must withhold Balance After Deductions');
      assert.equal(proof.amounts.billsEnd, null, caseName + ' must withhold the Bills end balance');
      assert.equal(proof.amounts.cardSpent, null, caseName + ' must withhold Credit spent');
      assert.equal(proof.amounts.goalKiteSpent, null, caseName + ' must withhold the Savings tally');
      assert.deepEqual(proof.rows, [
        [true, missing === 'pending' ? null : account[surface.key], true],
        [false, missing === 'posted' ? null : account[surface.key], true],
      ], caseName + ' must retain and flag both rows');
    }

    const same = await read(surface);
    assert.ok(same.qualified, surface.name + ' same account has a qualified publication');
    assert.deepEqual(same.rows, [[false, account[surface.key], false]], surface.name + ' replaces one authorization');
    if (surface.name === 'Bills') {
      const kiln = same.bills.find(row => row.id === 'kiln');
      assert.equal(kiln.paid, true);
      assert.equal(kiln.remaining, 0);
      assert.equal(kiln.amount, billCents);
    } else if (surface.name === 'Credit') {
      assert.equal(same.amounts.cardSpent, 211 + cardCents); // Opening stall purchase plus this posting.
    } else {
      assert.equal(same.amounts.goalKiteSpent, savingsCents);
    }

    const different = await read(surface, { different: true });
    assert.ok(different.qualified, surface.name + ' different known accounts still provide a complete cohort');
    assert.equal(different.amounts[surface.figure], null, surface.name + ' leaves the conflicted figure unresolved');
    assert.deepEqual(different.rows, [
      [true, account[surface.other], true],
      [false, account[surface.key], true],
    ], surface.name + ' different accounts can never replace');

    const unlinked = await read(surface, { native: false });
    assert.ok(unlinked.qualified, surface.name + ' unlinked lookalikes do not refuse the publication');
    assert.deepEqual(unlinked.rows, [
      [true, account[surface.key], false],
      [false, account[surface.key], false],
    ], surface.name + ' unlinked rows do not enter native replacement');
    if (surface.name === 'Savings') assert.equal(unlinked.amounts.goalKiteSpent, 2 * savingsCents);
  }

  const credit = surfaces.find(surface => surface.name === 'Credit');
  const competing = await read(credit, { competingClaim: true });
  assert.equal(competing.amounts.cardSpent, null);
  assert.deepEqual(competing.rows, [
    [true, account.card, true],
    [true, account.second, true],
    [false, account.card, true],
  ], 'a valid account claim cannot erase a competing claim on the same posting');
}

module.exports = { proveNativePredecessorAccount };
