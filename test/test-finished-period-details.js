'use strict';
/* A finished pay period shows who earned what, its Credit line, each card's spent and paid back, its Savings balance and its Budget
 * target, as they stood at its close, from its saved record alone. The invented household and its hand figures are in
 * test/finished-period-details/household.js: A is a record of the code before this change, B's second pay never came, C has a purchase
 * that reaches the ledger after the close. Both savers, the real projection of the PostgreSQL archive, a restart that finds no kept
 * picture, and the real page. test/finished-period-details/breaks.js breaks the code once for each test and expects red.
 * `node test/test-finished-period-details.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
// An invented engine commit, so a tree without git can save a close (as test-finished-period-stays.js).
if (!require('node:fs').existsSync(require('node:path').join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const T = require('./finished-period-details/atlas');

const { H } = T, [A, B, C] = H.PERIODS, { HAND, LATE } = H;
const closing = (store, period) => store.rows().filter(row => row.content.kind === 'closing' && row.content.period.start === period.start);
const known = value => ({ amount: value / 100, trust: 'calculated' });
async function household(run) {
  const feed = await T.World.provider(), store = T.archive();
  try { await run({ feed, store, server: () => T.server(feed.base, store), day: value => feed.day(value) }); } finally { await feed.close(); }
}
const agree = async (data, period, hand, what) => assert.deepEqual(T.differences(await T.finished(data, period.start), hand), [], what);

test('the refresh saver: every detail as the hand figures have it, after a late purchase and after a restart without the kept picture', () => household(async ({ store, server, day }) => {
  let atlas = server();
  const open = async when => { day(when); return (await atlas.open(when)).data; };
  await open('2026-11-05');
  store.projection = T.withoutDetails; // A is saved as the code before this change saved it
  await open('2026-11-06');
  store.projection = T.Pg.project;
  await open('2026-11-19');
  await open('2026-12-03');
  const data = await open('2026-12-04');

  assert.equal(closing(store, A).length, 1);
  assert.equal('closeDetails' in closing(store, A)[0].content, false);
  const dashes = { ...HAND.A, main: null, second: null, other: null, credit: null, savings: null, cards: { travel: [null, 10000], cashback: [null, 5000], line: [0, 4000] } };
  // B: a pay that never came does not stop it from being saved. The archive's own rule saves such a period at the payday after next.
  const b = closing(store, B)[0].content.closeDetails, c = closing(store, C)[0].content.closeDetails;
  assert.deepEqual(b.income, { main: known(HAND.B.main), second: { amount: null, reason: 'pay-not-seen' }, other: known(HAND.B.other) });
  assert.deepEqual([c.income.second, c.credit, c.savings, c.budgetTarget], [HAND.C.second, HAND.C.credit, HAND.C.savings, HAND.C.target].map(known));
  await agree(data, B, HAND.B, 'B, Dec 4');
  await agree(data, C, HAND.C, 'C, Dec 4');
  const saved = store.texts.slice();

  const late = { ...HAND.C, budgetSpent: LATE.budgetSpent, cards: { ...HAND.C.cards, [LATE.card]: [LATE.spent, HAND.C.cards[LATE.card][1]] } };
  const after = await open(LATE.from);
  await agree(after, C, late, 'C, with the late purchase');
  assert.ok((await T.finished(after, C.start)).page.words.includes('$' + (LATE.was / 100).toFixed(2)), 'the original Budget stays readable');

  atlas = server(); // nothing kept
  const again = await open('2026-12-07');
  await agree(again, B, HAND.B, 'B, after the restart');
  await agree(again, C, late, 'C, after the restart');
  await agree(again, A, { ...dashes, cards: { travel: [null, null], cashback: [null, null], line: [0, null] } }, 'A keeps its dashes');
  delete again.liveOverlay.closedPeriods; // months later, when no bank read or kept picture reaches back: the record alone
  await agree(again, B, HAND.B, 'B, from its record alone');
  await agree(again, C, HAND.C, 'C, from its record alone, so without the late purchase');
  assert.deepEqual(store.texts.slice(0, saved.length), saved, 'no saved row was touched');
  assert.equal(store.rows().filter(row => row.content.kind === 'closing').length, 3);
}));

test('the timed saver: the same record, from its own reading, before and after the payday move to Savings', () => household(async ({ feed, store, server, day }) => {
  const atlas = server();
  day('2026-12-03');
  await atlas.open('2026-12-03', { save: false });
  day('2026-12-04');
  const sweep = H.LINES.find(line => line.sweep && line.d === '2026-12-04');
  feed.spoil({ transactions: rows => rows.filter(row => ![sweep.id, sweep.id + 1].includes(row.id)) }); // at noon it has not moved yet
  assert.deepEqual(await atlas.timed('2026-12-04', C, { hour: 'T20:00:00.000Z' }), { closing: 'appended', provider: true });
  feed.spoil(null);
  const [row] = closing(store, C), d = row.content.closeDetails;
  assert.deepEqual(row.content.publication.closeStackSurplus, { amount: 1368.25, basis: 'period-formula', asOf: '2026-12-04', trust: 'calculated' });
  assert.deepEqual([d.income.main, d.income.second, d.income.other, d.credit, d.savings, d.budgetTarget],
    [HAND.C.main, HAND.C.second, HAND.C.other, HAND.C.credit, HAND.C.savings, HAND.C.target].map(known));
  const restarted = server();
  day('2026-12-05');
  const { data } = await restarted.open('2026-12-05');
  assert.deepEqual(closing(store, C), [row], 'the move is a row of its own; the record is as it was');
  await agree(data, C, HAND.C, 'C, Dec 5, after a restart without the kept picture');
}));

test('a new server takes the last open reading from the picture the servers share', () => household(async ({ store, server, day }) => {
  day('2026-12-03');
  const { data } = await server().open('2026-12-03', { save: false });
  day('2026-12-04');
  assert.equal((await server().timed('2026-12-04', C, { shared: { data, checkedAt: data.liveOverlay.fetchedAt } })).closing, 'appended');
  const d = closing(store, C)[0].content.closeDetails;
  assert.deepEqual([d.savings, d.budgetTarget], [HAND.C.savings, HAND.C.target].map(known));
}));

test('what was not known at the close is saved as unknown with its reason, stops no save and shows a dash', () => household(async ({ feed, store, server, day }) => {
  // Nobody opened Atlas while C was open.
  let atlas = server();
  day('2026-12-04');
  assert.equal((await atlas.timed('2026-12-04', C)).closing, 'appended');
  let d = closing(store, C)[0].content.closeDetails;
  assert.deepEqual([d.savings, d.budgetTarget], [{ amount: null, reason: 'no-open-reading' }, { amount: null, reason: 'no-open-reading' }]);
  assert.deepEqual([d.income.second, d.credit], [HAND.C.second, HAND.C.credit].map(known), 'what the close itself knows is there');
  await agree((await atlas.open('2026-12-04')).data, C, { ...HAND.C, savings: null }, 'the Savings balance is a dash');
  // Money left Savings on the last day, after the last reading: that balance is not the one at the close.
  store.texts.length = 0;
  atlas = server();
  feed.spoil(null);
  day('2026-12-03');
  await atlas.open('2026-12-03', { save: false });
  day('2026-12-04');
  feed.spoil({ transactions: rows => rows.concat(rows.filter(row => row.id === H.LINES.find(line => line.sweep && line.d === C.start).id + 1)
    .map(row => ({ ...row, id: 799001, date: C.end, amount: '150.0000', to_base: 150, payee: 'INVENTED WITHDRAWAL', original_name: 'INVENTED WITHDRAWAL' }))) });
  assert.equal((await atlas.timed('2026-12-04', C, { hour: 'T20:00:00.000Z' })).closing, 'appended');
  d = closing(store, C)[0].content.closeDetails;
  assert.deepEqual(d.savings, { amount: null, reason: 'reading-not-proved' });
  assert.deepEqual(d.budgetTarget, known(HAND.C.target));
}));
