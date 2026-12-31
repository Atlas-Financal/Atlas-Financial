'use strict';

// FL-S4: an unpooled (combined-pot) goal reserves its unpaid tagged card charge only when its tagged Spent is KNOWN.
// FL-S made Funded = share + Spent with the share net of the unpaid 28.99. When the goal's Spent is withheld (here: the tagged purchase has two
// identical pending copies, an ambiguous twin) the same sheet shows a dash for Spent and Remaining, so a Funded net of that spend would rest on a
// figure the sheet withholds (AMENDMENTS-EXPORT 3.1-1 L9: show each figure supported by its own evidence). Funded stays the share it was.
// Hand arithmetic (invented figures, never read from the code under test):
//   pot 290.00, goal kite 251.85 is due first, goal loom 251.85 is the unpooled goal, loom's tagged 28.99 card purchase is posted on day 1.
//   Spent HELD (twin pending copies):  Funded = the share = 290.00 - 251.85 = 38.15; Spent and Remaining are dashes.   pot 100.00: share 0 -> Funded $0.
//   Spent KNOWN (S1, TL Dec 19 ruling): share 290.00 - 251.85 - 28.99 = 9.16, Funded = share + Spent = 38.15, Remaining = 9.16.
// The pooled twin (a pool names loom) is the control for both shapes and must not move.
const assert = require('node:assert/strict');
const Memory = require('../scripts/server-observation-memory');
const { update } = require('./ledger-simulator/savings-item-remaining-fixture');
const { opened } = require('./lib/savings-item-page');
const { build } = require('./ledger-simulator/habits');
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
// Name no pool on loom: it becomes a combined-pot (unpooled) goal.
const unnamed = input => {
  const block = input.data.plan.savingsEarmarks;
  const names = ref => ref && ref.kind === 'commitment' && ref.id === 'loom';
  for (const pool of block.pools) if (Array.isArray(pool.goalRefs)) pool.goalRefs = pool.goalRefs.filter(ref => !names(ref));
  for (const anchor of block.history || []) for (const pool of anchor.pools) pool.allocations = pool.allocations.filter(a => !names(a.goalRef));
  assert.ok(!JSON.stringify(block).includes('"loom"'), 'the invented plan no longer names loom in any pool');
};
// Two identical pending copies of the tagged purchase: its pending twin is ambiguous, so the goal's tagged Spent is withheld.
const held = input => {
  const transactions = input.payload.transactions;
  const purchase = transactions.find(tx => Number(tx.amount) === 28.99);
  if (purchase) transactions.push({ ...purchase, id: 1108130, is_pending: true }, { ...purchase, id: 1108131, is_pending: true });
};
const both = (...edits) => input => edits.forEach(edit => edit && edit(input));
async function read({ cash = 29000, edit, day = 1 } = {}) {
  const memory = Memory.create(), event = seed();
  await update(memory, event, 0, cash, 120, edit);
  const data = await update(memory, event, day, cash, 120, edit);
  const sheet = await opened(data);
  const savings = (await loadStackPage({ data })).context().recommendation.payPeriodViews.find(view => view.timelineRole === 'current').stackSummary.savings;
  return { sheet, totals: savings.totals, card: sheet.card };
}
const terms = sheet => ['Funded', 'Spent', 'Remaining'].map(label => sheet.terms.get(label));

const results = [];
const check = (name, fn) => results.push([name, fn]);

// ---- RED FIRST (red on BASE+FL-S+FL-S2+S2failsafe+FL-S3): unpooled goal, Spent withheld
check('unpooled, Spent held, pot 290: Funded stays the share 38.15, Spent and Remaining dashes (was 9.16)', async () => {
  const { sheet, card } = await read({ edit: both(unnamed, held) });
  assert.equal(sheet.spend.status, 'withheld');
  assert.deepEqual(terms(sheet), ['$38.15', '—', '—']);
  assert.deepEqual(card, [38.15, 251.85]);
  assert.equal(sheet.rowText, 'Invented loom | Due Dec 11, 2026 | $38.15 | of —');
});
check('unpooled, Spent held, pot 400: Funded stays the share 148.15 (400 - 251.85), dashes for Spent and Remaining', async () => {
  const { sheet, card } = await read({ cash: 40000, edit: both(unnamed, held) });
  assert.deepEqual(terms(sheet), ['$148.15', '—', '—']);
  assert.deepEqual(card, [148.15, 251.85]);
});
check('unpooled, Spent held, pot 100: share 0, Funded $0 (a true zero), Spent and Remaining dashes', async () => {
  const { sheet, card } = await read({ cash: 10000, edit: both(unnamed, held) });
  assert.deepEqual(terms(sheet), ['$0', '—', '—']);
  assert.deepEqual(card, [0, 251.85]);
});
check('unpooled, Spent held, pot 290: no total is published above the pot (blank or at most 290.00)', async () => {
  const { totals } = await read({ edit: both(unnamed, held) });
  assert.ok(totals.fundedGross === null || totals.fundedGross <= 290, 'fundedGross ' + totals.fundedGross);
  assert.ok(totals.unallocated === null || totals.unallocated >= 0, 'unallocated ' + totals.unallocated);
});

// ---- CONTROLS that must not move (green on every tree)
check('control: unpooled, Spent KNOWN, pot 290: Funded 38.15, Remaining 9.16 (the S1 hand figures)', async () => {
  const { sheet, card } = await read({ edit: unnamed });
  assert.deepEqual(terms(sheet), ['$38.15', '$28.99', '$9.16']);
  assert.deepEqual(card, [9.16, 222.86]);
});
check('control: unpooled, Spent KNOWN, pot 400 and 600: Funded 148.15 / Remaining 119.16 and Funded 251.85 / Remaining 222.86', async () => {
  const a = await read({ cash: 40000, edit: unnamed }), b = await read({ cash: 60000, edit: unnamed });
  assert.deepEqual([a.sheet.funding.funded.amount, a.sheet.funding.remaining.amount], [148.15, 119.16]);
  assert.deepEqual([b.sheet.funding.funded.amount, b.sheet.funding.remaining.amount], [251.85, 222.86]);
});
check('control: unpooled, Spent KNOWN, charge paid after a dated reading (day 4): still 38.15 / 9.16', async () => {
  const { sheet } = await read({ day: 4, edit: unnamed });
  assert.deepEqual([sheet.funding.funded.amount, sheet.funding.remaining.amount], [38.15, 9.16]);
});
check('control: pooled twin (a pool names loom), Spent KNOWN: 38.15 / 9.16', async () => {
  const { sheet } = await read();
  assert.deepEqual([sheet.funding.funded.amount, sheet.funding.remaining.amount], [38.15, 9.16]);
});
check('control: pooled twin (a pool names loom), Spent held, pot 290: unchanged from the release, Funded a dash (null), Remaining a dash', async () => {
  const { sheet } = await read({ edit: held });
  assert.equal(sheet.spend.status, 'withheld');
  assert.deepEqual([sheet.funding.funded.amount, sheet.funding.remaining.amount], [null, null]);
});

async function proveWithheldSpentFunded() {
  const failures = [];
  for (const [name, fn] of results) {
    try { await fn(); console.log('PASS ' + name); } catch (error) {
      failures.push(name);
      console.log('FAIL ' + name + '\n     ' + String(error.message).split('\n').slice(0, 9).join('\n     '));
    }
  }
  assert.equal(failures.length, 0, failures.length + ' of ' + results.length + ' checks failed');
}

module.exports = { proveWithheldSpentFunded };
if (require.main === module) proveWithheldSpentFunded().then(() => console.log('PASS an unpooled goal keeps Funded at the share while its Spent is withheld'), error => {
  console.error(error.message);
  process.exitCode = 1;
});
