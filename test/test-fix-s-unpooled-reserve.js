'use strict';

// FL-S (TABLES1 S1a/S1b): an unpooled goal's unpaid tagged card charge is reserved ONCE.
// An unpooled goal is a combined-pot goal that no physical Savings pool names. Its plain-tagged card purchase is paid by Savings
// (AMENDMENTS-EXPORT 3.5 rule 1, L222: "a tagged purchase is paid by Savings: it shows in that goal's list ... it does not reduce
// Surplus"), so the money leaves the Savings pot once (L15 "Release only the covered reserve, once"; L105 "Count ledger evidence once").
// Before the fix the charge was counted twice: it was never taken off the goal's share, and Funded (= share + Spent) then added it back.
// Hand arithmetic below (invented figures, never read from the code under test):
//   goal kite 251.85 is due first, goal loom 251.85 is the unpooled goal, loom has one plain-tagged 28.99 card purchase not yet paid.
//   share(loom)  = min(goal - Spent, pot - kite - 28.99)       (the 28.99 still has to leave the pot)
//   Funded(loom) = min(goal, share + Spent)                    (money set aside INCLUDING what was spent)
//   Remaining    = Funded - Spent                              (the TL Dec 19 Savings ruling: 9.16 on a 290.00 pot)
//   pot 290.00: share 290 - 251.85 - 28.99 = 9.16  -> Funded 38.15, Remaining 9.16; the card total of Funded may never exceed the pot.
//   pot 400.00: share 119.16 -> Funded 148.15, Remaining 119.16.
//   pot 600.00: share min(222.86, 319.16) = 222.86 -> Funded 251.85, Remaining 222.86, Unallocated 600 - 251.85 - 222.86 - 28.99 = 96.30.
// Controls that must stay as they are: the same goal NAMED on a pool (pooled twin), a goal with nothing unpaid, a charge already paid
// from Savings (in the reported balance, or deducted as a payment after the reading), and two goals each with an unpaid charge.
const assert = require('node:assert/strict');
const Memory = require('../scripts/server-observation-memory');
const { update } = require('./ledger-simulator/savings-item-remaining-fixture');
const { opened } = require('./lib/savings-item-page');
const { build } = require('./ledger-simulator/habits');
const { providerId, date } = require('./ledger-simulator/household');
const { loadStackPage } = require('./lib/budget-page-harness');

const seed = () => {
  const event = build(37, 'savings-covered', 1);
  const [purchase] = event.purchases;
  for (const row of event.rows) {
    if (purchase.ids.includes(row.id)) row.tags = [72102];
    if (row.key === 'pool') row.payee = 'QQ129 TFR-TO C/C';
  }
  event.onlyItemOnCard = true;
  return event;
};
// Name no pool on the given goals: they become combined-pot (unpooled) goals.
const unnamed = (...goals) => input => {
  const block = input.data.plan.savingsEarmarks;
  const names = ref => ref && ref.kind === 'commitment' && goals.includes(ref.id);
  for (const pool of block.pools) if (Array.isArray(pool.goalRefs)) pool.goalRefs = pool.goalRefs.filter(ref => !names(ref));
  for (const anchor of block.history || []) for (const pool of anchor.pools) pool.allocations = pool.allocations.filter(a => !names(a.goalRef));
};
const reportedAt = (day, value) => input => {
  const pool = input.payload.plaid_accounts.find(row => row.id === providerId('pool'));
  pool.balance = value.toFixed(2);
  for (const row of input.data.plan.savingsPoolObservation.accounts) row.value = row.accountId === 'savings' ? value : 0;
  input.data.plan.savingsPoolObservation.asOf = date(day);
  for (const key of ['balance_last_update', 'last_update', 'balance_as_of']) if (pool[key] !== undefined) pool[key] = date(day) + 'T12:00:00Z';
};
const both = (...edits) => input => edits.forEach(edit => edit && edit(input));
const unpaidCharge = event => {
  const legs = new Set(event.transfers.flatMap(move => [move.debit, move.receipt]));
  event.rows = event.rows.filter(row => !legs.has(row.id));
  event.entries = event.entries.filter(entry => !legs.has(entry.id));
  event.transfers = [];
  return event;
};
// A second goal (kite) with its own unpaid plain-tagged 12.00 card purchase.
const twoCharges = () => {
  const event = unpaidCharge(seed());
  const base = event.rows.find(row => row.tags?.length), baseEntry = event.entries.find(entry => entry.id === base.id);
  const second = { ...base, id: base.id + 20, cents: 1200, when: 1, sync: 1, tags: [72101] };
  event.rows.push(second);
  event.entries.push({ ...baseEntry, id: second.id, cents: 1200, day: 1 });
  event.purchases.push({ ...event.purchases[0], ids: [second.id], versions: event.purchases[0].versions.map(v => ({ ...v, cents: 1200, day: 1, when: 1 })) });
  return event;
};
const facts = sheet => ({ funded: sheet.funding.funded.amount, remaining: sheet.funding.remaining.amount, spent: sheet.spend.amount,
  row: sheet.rowText, card: sheet.card, terms: ['Goal', 'Funded', 'Spent', 'Remaining'].map(label => sheet.terms.get(label)) });
async function read({ event = seed(), day = 1, cash = 29000, edit } = {}) {
  const data = await update(Memory.create(), event, day, cash, 120, edit);
  const sheet = await opened(data);
  const savings = (await loadStackPage({ data })).context().recommendation.payPeriodViews.find(view => view.timelineRole === 'current').stackSummary.savings;
  return { sheet, totals: savings.totals, items: new Map(savings.items.map(item => [item.id, [item.saved, item.needed]])) };
}

const results = [];
const check = (name, fn) => results.push([name, fn]);

// ---- RED FIRST: the unpooled goal on the pots the TL Dec 19 ruling works through
check('S1a pot 290: unpooled loom Funded 38.15, Remaining 9.16 (not 67.14 / 38.15)', async () => {
  const { sheet, totals } = await read({ edit: unnamed('loom') });
  const got = facts(sheet);
  assert.deepEqual([got.funded, got.remaining, got.spent], [38.15, 9.16, 28.99]);
  assert.deepEqual(got.terms, ['$251.85', '$38.15', '$28.99', '$9.16'], 'the served sheet prints the hand figures');
  assert.match(got.row, /\$38\.15/, 'the Stack row prints Funded 38.15, not 67.14');
  assert.deepEqual(got.card, [9.16, 222.86]);
  assert.equal(totals.fundedGross, 290, 'Funded across the goals can never exceed the 290.00 pot');
  assert.equal(totals.unallocated, 0);
});
check('S1b warm read gives the cold figures (stored opening)', async () => {
  const memory = Memory.create(), event = seed();
  await update(memory, event, 0, 29000, 120, unnamed('loom'));
  const warm = await opened(await update(memory, event, 1, 29000, 120, unnamed('loom')));
  assert.deepEqual([warm.funding.funded.amount, warm.funding.remaining.amount], [38.15, 9.16]);
});
check('pot 400: Funded 148.15, Remaining 119.16', async () => {
  const { sheet } = await read({ cash: 40000, edit: unnamed('loom') });
  assert.deepEqual([sheet.funding.funded.amount, sheet.funding.remaining.amount], [148.15, 119.16]);
});
check('pot 500: Funded 248.15, Remaining 219.16', async () => {
  const { sheet } = await read({ cash: 50000, edit: unnamed('loom') });
  assert.deepEqual([sheet.funding.funded.amount, sheet.funding.remaining.amount], [248.15, 219.16]);
});
check('pot 600: goal fully funded, Unallocated 96.30 (the 28.99 is not left unallocated)', async () => {
  const { sheet, totals } = await read({ cash: 60000, edit: unnamed('loom') });
  assert.deepEqual([sheet.funding.funded.amount, sheet.funding.remaining.amount], [251.85, 222.86]);
  assert.equal(totals.unallocated, 96.3);
  assert.equal(totals.saved, 474.71);
});
check('the unpooled goal never reads above its pooled twin, and equals it on every pot', async () => {
  for (const cash of [10000, 29000, 40000, 50000, 60000, 70000]) {
    const unpooled = facts((await read({ cash, edit: unnamed('loom') })).sheet), pooled = facts((await read({ cash })).sheet);
    assert.deepEqual([unpooled.funded, unpooled.remaining], [pooled.funded, pooled.remaining], 'pot ' + cash / 100);
  }
});
check('unpaid charge with no Savings payment at all, read later (day 4)', async () => {
  const { sheet } = await read({ event: unpaidCharge(seed()), day: 4, edit: unnamed('loom') });
  assert.deepEqual([sheet.funding.funded.amount, sheet.funding.remaining.amount], [38.15, 9.16]);
});
check('dated reading before the card is paid, charge still unpaid (day 1, balance dated day 0)', async () => {
  const { sheet } = await read({ event: unpaidCharge(seed()), edit: both(unnamed('loom'), reportedAt(0, 290)) });
  assert.deepEqual([sheet.funding.funded.amount, sheet.funding.remaining.amount], [38.15, 9.16]);
});
check('two goals, each with an unpaid charge (kite 12.00, loom 28.99): both reserved once, none above the pot', async () => {
  // kite claim 251.85 - 12.00 = 239.85; 290 - 12.00 - 28.99 = 249.01 left for the pour; loom gets 249.01 - 239.85 = 9.16.
  const { items, totals } = await read({ event: twoCharges(), edit: unnamed('loom', 'kite') });
  assert.deepEqual(items.get('commitment:kite'), [239.85, 239.85]);
  assert.deepEqual(items.get('commitment:loom'), [9.16, 222.86]);
  assert.equal(totals.fundedGross, 290);
  assert.equal(totals.saved, 249.01);
  const big = await read({ event: twoCharges(), cash: 60000, edit: unnamed('loom', 'kite') });
  assert.equal(big.totals.unallocated, 96.3, '600 - 462.71 - 40.99');
});
check('two goals, only the later one unpooled: the earlier (pooled) goal does not move', async () => {
  const { items } = await read({ event: twoCharges(), edit: unnamed('loom') });
  assert.deepEqual(items.get('commitment:kite'), [239.85, 239.85]);
  assert.deepEqual(items.get('commitment:loom'), [9.16, 222.86]);
});

// ---- CONTROLS (green on the release too): these must not move
check('control: the same goal named on a pool (pooled) keeps 38.15 / 9.16', async () => {
  const got = facts((await read()).sheet);
  assert.deepEqual([got.funded, got.remaining], [38.15, 9.16]);
});
check('control: nothing unpaid (no tagged spending): Funded is the share 38.15, Remaining the whole goal 251.85', async () => {
  const event = seed();
  for (const row of event.rows) delete row.tags;
  const { sheet } = await read({ event, edit: unnamed('loom') });
  assert.deepEqual([sheet.spend.amount, sheet.funding.funded.amount, sheet.funding.remaining.amount], [0, 38.15, 38.15]);
});
check('control: charge already paid from Savings and in the reported balance (261.01 on day 4) is not reserved again', async () => {
  const { sheet } = await read({ day: 4, edit: unnamed('loom') });
  assert.deepEqual([sheet.funding.funded.amount, sheet.funding.remaining.amount], [38.15, 9.16], '290.00 - 28.99 = 261.01; 261.01 - 251.85 = 9.16');
});
check('control: charge paid from Savings AFTER the dated reading is deducted once (day 4, balance 290 dated day 0)', async () => {
  const { sheet } = await read({ day: 4, edit: both(unnamed('loom'), reportedAt(0, 290)) });
  assert.deepEqual([sheet.funding.funded.amount, sheet.funding.remaining.amount], [38.15, 9.16]);
});
check('control: same-day order unknown stays held (balance dated the payment day)', async () => {
  const { sheet } = await read({ day: 4, edit: both(unnamed('loom'), reportedAt(3, 290)) });
  assert.equal(sheet.funding.funded.amount, null);
  assert.equal(sheet.funding.remaining.amount, null);
});
// ---- SIDE EFFECT: the figure may only move LOW. Pot 100.00 leaves loom no share: nothing above Spent is published as Funded.
check('side effect: pot 100.00 (share 0): Remaining 0, Funded never above Spent 28.99', async () => {
  const { sheet } = await read({ cash: 10000, edit: unnamed('loom') });
  assert.equal(sheet.funding.remaining.amount, 0);
  assert.ok(sheet.funding.funded.amount <= 28.99, 'Funded ' + sheet.funding.funded.amount);
});

async function proveUnpooledReserve() {
  const failures = [];
  for (const [name, fn] of results) {
    try { await fn(); console.log('PASS ' + name); } catch (error) {
      failures.push(name);
      console.log('FAIL ' + name + '\n     ' + String(error.message).split('\n').slice(0, 9).join('\n     '));
    }
  }
  assert.equal(failures.length, 0, failures.length + ' of ' + results.length + ' checks failed');
}

module.exports = { proveUnpooledReserve };
if (require.main === module) proveUnpooledReserve().then(() => console.log('PASS an unpooled goal reserves its unpaid tagged charge once'), error => {
  console.error(error.message);
  process.exitCode = 1;
});
