'use strict';
/* The tester's eight cases against the design of #2781 (DOT, comment 8216232417 on #2488), by both saves, both servers begun anew on January 2 and 4.
 * Pay 2,000 a period and 300 of groceries bought in each: 1,700 and 1,700 by hand; every case says what comes off or back.
 * A row pending on December 31 is gone on January 1 at 5. The refresh at noon misses it that day, so it is given up after LIMIT_DAYS more days of
 * its account, on January 6 with a limit of 5. Only the bank's own link, or the same ledger row, ends that wait early.
 * `node test/test-save-waits-for-bank-attack.js [part of a name]` */
const { test, before, after } = require('node:test'), assert = require('node:assert/strict');
const { at, row, play, span, ready, close, addDays, H, DEC } = require('./lib/two-savers');
const Open = require('../scripts/period-open-rows'), LIMIT = Open.LIMIT_DAYS || 5;
before(ready); after(close);

const DAY = '2026-12-31', GONE = at('2027-01-01', 5), GIVEN_UP = addDays('2027-01-01', LIMIT), LATE = addDays(GIVEN_UP, 1);
const DAYS = [...span('2026-12-29', '2027-01-10'), '2027-01-14', '2027-01-15', '2027-01-16'], RESTART = ['2027-01-02', '2027-01-04'];
const buy = (acct, date, amount, more = {}) => row(acct, date, amount, { cat: 'Groceries', payee: 'Invented Grocer', ...more });
const FOOD = [buy('chequing-b', '2026-12-20', 300), buy('chequing-b', '2027-01-01', 300, { from: at('2027-01-01', 0) })];
const held = (amount, more = {}, acct = 'chequing-b') => buy(acct, DAY, amount, { id: 9801, pending: true, until: GONE, plaid: 'h1', ...more });
const posts = (date, amount, day, more = {}, acct = 'chequing-b') => buy(acct, date, amount, { id: 9811, from: at(day, 8), plaid: 'p1', ...more });
const LINK = { pplaid: 'h1' };
// December and January as saved by both, and the day of the first refresh that saved December: never before.
async function saves(rows, want, first, options = {}) {
  const got = await play([...FOOD, ...rows], { days: DAYS, restart: RESTART, ...options });
  for (const saver of ['refresh', 'timer']) assert.deepEqual([saver, ...got[saver].slice(1).map(item => (item?.final ? item.amount : 'not saved'))], [saver, ...want]);
  assert.equal(got.first.refresh, first);
  assert.ok(got.first.timer >= first, 'the timer saved on ' + got.first.timer);
  return got;
}
const part = process.argv[2] || '', it = (name, run) => test(name, { skip: !name.includes(part) }, run);

it('1. another number, amount and day, no link: December without it, January once, and not before the limit', async () => {
  await saves([held(100), posts('2027-01-01', 130, '2027-01-02')], [1700, 1570], GIVEN_UP);
  await saves([held(100), posts('2027-01-01', 130, '2027-01-02', LINK)], [1700, 1570], '2027-01-02');
  // Posted into December within the wait: 1,700 - 130.
  await saves([held(100), posts(DAY, 130, '2027-01-04')], [1570, 1700], GIVEN_UP);
});

it('2. two equal purchases: the one that posts does not speak for the other', async () => {
  const two = [held(60), held(60, { id: 9802, plaid: 'h2' })], first = posts(DAY, 60, '2027-01-01', LINK);
  await saves([...two, first], [1640, 1700], GIVEN_UP);
  await saves([...two, first, posts(DAY, 60, '2027-01-05', { id: 9812, plaid: 'p2', pplaid: 'h2' })], [1580, 1700], '2027-01-05');
  await saves([...two, posts(DAY, 60, '2027-01-01', { from: GONE })], [1640, 1700], GIVEN_UP);
});

it('2b. another real purchase, equal in shop and amount, posts first: it is not taken for the one that is missing', async () => {
  // The first 60 posts on January 5, dated December 31. By hand 1,640 and 1,640; the look-alike taken for it saved December at 1,700, for good.
  await saves([held(60), posts('2027-01-01', 60, '2027-01-01', { from: GONE }), posts(DAY, 60, '2027-01-05', { id: 9812, plaid: 'p2', ...LINK })], [1640, 1640], '2027-01-05');
});

it('3. a hotel or fuel hold of 200 that becomes 75', async () => {
  for (const [name, acct, shop] of [['hotel', 'travelvisa', { payee: 'Invented Hotel' }], ['fuel', 'chequing-b', { cat: 'Fuel', payee: 'Invented Station' }]]) {
    const hold = held(200, shop, acct), charge = more => posts(DAY, 75, '2027-01-02', { ...shop, ...more }, acct);
    await saves([hold, charge()], [1625, 1700], GIVEN_UP);
    await saves([hold, charge(LINK)], [1625, 1700], '2027-01-02');
    if (name === 'hotel') // Released first, and the charge comes days later. The release is no proof that nothing posts.
      await saves([hold, held(-200, { ...shop, id: 9803, plaid: 'h3' }, acct), posts(DAY, 75, '2027-01-04', shop, acct)], [1625, 1700], GIVEN_UP);
  }
});

it('4. the feed of a card stops for a week: its days do not count, whatever the other accounts deliver', async () => {
  const stopped = date => (date > DAY && date < '2027-01-08' ? { travelvisa: at(DAY, 20) } : {});
  const until = { until: at('2027-01-08', 5) };
  await saves([held(90, until, 'travelvisa'), posts(DAY, 90, '2027-01-08', LINK, 'travelvisa')], [1610, 1700], '2027-01-08', { accounts: stopped });
});

it('5. an account that no longer delivers keeps the period unsaved, and the log says so', async () => {
  const got = await play([...FOOD, held(40, { until: undefined }, 'travelvisa')], { days: DAYS, restart: RESTART, accounts: date => (date > DAY ? { travelvisa: at(DAY, 20) } : {}) });
  // After the next payday a refresh keeps a provisional record, as before, and never a final one.
  assert.deepEqual([got.refresh[1]?.final || false, got.timer[1]?.final || false], [false, false]);
  assert.ok([got.notes.refresh['2027-01-10'], got.notes.timer['2027-01-10']].includes(Open.NOTES.overdue), JSON.stringify(got.notes));
});

it('6. a refund still pending never raises a saved figure', async () => {
  // 100 bought on December 30: 1,600. The 100 back is January's, 1,800, once.
  const bought = buy('chequing-b', '2026-12-30', 100), back = held(-100);
  await saves([bought, back, posts('2027-01-02', -100, '2027-01-02', LINK)], [1600, 1800], '2027-01-02');
  await saves([bought, back], [1600, 1700], GIVEN_UP);
  await saves([bought, back, posts(DAY, -100, LATE, LINK)], [1600, 1700], GIVEN_UP);
});

it('7. pay still pending on the last day counts where it posts', async () => {
  const pay = { cat: 'Payroll', payee: 'Invented Buyer' };
  await saves([held(-500, pay, 'chequing-a'), posts('2027-01-01', -500, '2027-01-01', { ...pay, ...LINK, from: GONE }, 'chequing-a')], [1700, 2200], '2027-01-01');
});

it('8. what no wait can know: the bank moves a posted row into the saved period. The record stays as it was', async () => {
  // By hand 1,610 and 1,700 at the end; saved before the bank changed its mind, 1,700 and then 1,700. Named, not cured.
  const debit = buy('chequing-b', '2027-01-01', 90, { id: 9820, from: at('2027-01-01', 1), until: at('2027-01-05', 5), plaid: 'q' });
  await saves([debit, { ...debit, date: DAY, from: at('2027-01-05', 5), until: undefined }], [1700, 1700], '2027-01-01');
});

// The second attack (DOT, comment 8219567386): the household is read on payday, but one card's own clock still stands on December 30. Its purchase of
// 80 of December 31 is listed on January 5. By hand 1,700 - 80 = 1,620 and 1,700. It delivers again on January 2, so its wait ends five days later.
it('9. one card has not delivered the last day: that reading is no reading of the end for it', async () => {
  const days = DAYS.filter(day => day !== DAY), charge = posts(DAY, 80, '2027-01-05', {}, 'travelvisa');
  const silent = date => (date > '2026-12-30' && date < '2027-01-02' ? { travelvisa: at('2026-12-30', 20) } : {});
  await saves([charge], [1620, 1700], addDays('2027-01-02', LIMIT), { days, accounts: silent });
  // It delivers December 31 a day late: then its end has been read, and nothing holds the save. The late row is the known limit of a single reading.
  const late = date => (date === '2027-01-01' ? { travelvisa: at('2026-12-30', 20) } : date === '2027-01-02' ? { travelvisa: at(DAY, 20) } : {});
  await saves([], [1700, 1700], '2027-01-02', { days, accounts: late });
  // Every account delivers on payday: saved on payday, as always.
  await saves([], [1700, 1700], '2027-01-01', { days });
});

// The third attack (DOT, comment 8223210472): the same with an archive that holds nothing yet. That nobody saved before is no reason to pass over a card
// that has not delivered. (The household here pays its first save on January 1: the archive begins empty on December 30.)
it('10. the same card, and an archive that never held a record: it waits all the same', async () => {
  const days = DAYS.filter(day => day > DAY || day === '2026-12-30'), charge = posts(DAY, 80, '2027-01-05', {}, 'travelvisa');
  const silent = date => (date > '2026-12-30' && date < '2027-01-02' ? { travelvisa: at('2026-12-30', 20) } : {});
  await saves([charge], [1620, 1700], addDays('2027-01-02', LIMIT), { days, accounts: silent, unsaved: '2027-01-01' });
  // Never seen before by anybody, and one card behind: it waits too. Every account there: nothing to wait for, as always.
  const cold = days.filter(day => day > DAY);
  await saves([charge], [1620, 1700], addDays('2027-01-02', LIMIT), { days: cold, accounts: silent, unsaved: '2027-01-01' });
  await saves([], [1700, 1700], '2027-01-01', { days: cold, unsaved: '2027-01-01' });
});

// Ten days without any reading, from December 24 to January 2. Both saves wait for five more days of the bank after January 3, and what was hidden in the gap
// is in the figure. Saved at once on January 3, the first two would be 1,700 for good (8225800685 on #2781).
it('11. nobody read the bank around the end of the period: saved later, and never too high', async () => {
  const days = ['2026-12-23', ...span('2027-01-03', '2027-01-10'), '2027-01-14', '2027-01-15', '2027-01-16'], first = addDays('2027-01-03', LIMIT);
  await saves([held(100, { until: at('2027-01-02', 5) }), posts(DAY, 100, '2027-01-05', LINK)], [1600, 1700], first, { days, restart: ['2027-01-04'] });
  await saves([posts(DAY, 80, '2027-01-05', {}, 'travelvisa')], [1620, 1700], first, { days, restart: ['2027-01-04'] });
  await saves([], [1700, 1700], first, { days, restart: ['2027-01-04'] });
  // One reading on the last day, and the first one after it saves.
  await saves([], [1700, 1700], '2027-01-03', { days: [days[0], DAY, ...days.slice(1)], restart: ['2027-01-04'] });
});

// The review of record (at 8c1c3cb4d), its two blockers. Pay 2,000, nothing else spent there; here beside the 300 of groceries: 1,700 and 1,700.
it('12. a pending row whose date moves into the next period has not posted', async () => {
  // 100 of December 31 is dated January 1 on that day, still pending, and posts on January 4. Where it posts it counts, and nothing is saved before.
  const moved = { date: '2027-01-01', from: GONE, until: at('2027-01-04', 5) }, days = DAYS;
  const row1 = held(100), row2 = { ...row1, ...moved };
  const settled = (date, more = {}) => ({ ...row1, date, pending: false, from: at('2027-01-04', 5), until: undefined, ...more });
  await saves([row1, row2, settled(DAY)], [1600, 1700], '2027-01-04', { days });
  await saves([row1, row2, settled('2027-01-01')], [1700, 1600], '2027-01-04', { days });
  await saves([row1, row2, settled(DAY, { id: 9811, plaid: 'p1', ...LINK })], [1600, 1700], '2027-01-04', { days });
  // Another amount and another number while it is pending: the first is waited for to the limit, the second until it has posted.
  await saves([row1, held(120, { id: 9802, plaid: 'h2', from: GONE, until: at('2027-01-04', 5) }), posts(DAY, 120, '2027-01-04', { from: at('2027-01-04', 5), pplaid: 'h2' })], [1580, 1700], GIVEN_UP, { days });
  // Pending for good, dated January: neither December nor January is ever final.
  const got = await play([...FOOD, row1, { ...row2, until: undefined }], { days, restart: RESTART });
  for (const saver of ['refresh', 'timer']) assert.deepEqual(got[saver].slice(1).map(item => item?.final || false), [false, false], saver);
});

it('13. a card that is silent over three paydays holds its period all that time', async () => {
  // 80 is pending on December 31, and the card delivers nothing until February 5. By hand 1,620 and 1,700.
  const back = at('2027-02-05', 5), days = [...DAYS, ...span('2027-01-28', '2027-01-31'), ...span('2027-02-04', '2027-02-14')];
  const silent = date => (date > DAY && date < '2027-02-05' ? { travelvisa: at(DAY, 20) } : {});
  for (const listed of [true, false]) { // its old rows are still listed, or no longer
    const got = await play([...FOOD, held(80, { until: listed ? back : GONE }, 'travelvisa'), posts(DAY, 80, '2027-02-05', { ...LINK, from: back }, 'travelvisa')],
      { days, restart: ['2027-01-15', '2027-01-29', '2027-02-05'], accounts: silent, dropped: !listed });
    assert.deepEqual([listed, got.refresh[1]?.final && got.refresh[1].amount, got.timer[1]?.final || false], [listed, 1620, false]);
    assert.ok(got.first.refresh >= '2027-02-05', got.first.refresh);
  }
});

it('14. the kept list is lost while a card is silent: an older period is not saved for its age', async () => {
  // As 13, but on January 20 a new server finds no kept picture. Nobody knows any more what was open, so December waits until every account has delivered on five
  // more days: the card from February 5, to February 10. By hand 1,620.
  const back = at('2027-02-05', 5), days = [...DAYS, ...span('2027-01-20', '2027-01-31'), ...span('2027-02-01', '2027-02-14')];
  const silent = date => (date > DAY && date < '2027-02-05' ? { travelvisa: at(DAY, 20) } : {});
  const got = await play([...FOOD, held(80, {}, 'travelvisa'), posts(DAY, 80, '2027-02-05', { ...LINK, from: back }, 'travelvisa')],
    { days, restart: ['2027-01-20', '2027-01-29'], forget: ['2027-01-20'], accounts: silent, dropped: true });
  assert.deepEqual([got.refresh[1], got.timer[1]?.final || false], [{ amount: 1620, final: true }, false]);
  assert.ok(got.first.refresh >= '2027-02-05', got.first.refresh);
});

it('15. a card without any sync field has only the days on which it was read: its vanished row is let go like any other', async () => {
  await saves([held(80, {}, 'mbna')], [1700, 1700], GIVEN_UP, { feedless: ['mbna'] });
  await saves([held(80, {}, 'mbna'), posts(DAY, 80, '2027-01-04', LINK, 'mbna')], [1620, 1700], '2027-01-04', { feedless: ['mbna'] });
});

// The list itself. A reading: the account's own sync day, and what it lists.
const reading = (checked, day, refs = [], more = {}) => ({ checkedAt: checked + 'Z', listStart: DEC.start, asOf: checked.slice(0, 10), synced: new Map([['a', day], ['b', checked.slice(0, 10)]]), present: new Set(),
  rows: refs.map(ref => ({ ref, account: 'a', date: DAY, amount: 60 })), ...more });
const after31 = () => Open.advance(null, reading('2026-12-31T20:00:00', DAY, ['x']), DEC);
const run = (list, ...readings) => readings.reduce((known, next) => Open.advance(known, next, DEC), list), days = list => list.rows[0].days;

it('a day of an account counts once, only when it delivered, only from a whole reading, and only after the first without the row', () => {
  let list = run(after31(), reading('2027-01-01T20:00:00', '2027-01-01'));
  assert.deepEqual([list.rows[0].since, days(list)], ['2027-01-01', []]);
  list = run(list, reading('2027-01-02T10:00:00', '2027-01-02'), reading('2027-01-02T12:00:00', '2027-01-02'), reading('2027-01-02T20:00:00', '2027-01-02'));
  assert.deepEqual(days(list), ['2027-01-02'], 'three readings of one day');
  list = run(list, reading('2027-01-03T20:00:00', '2027-01-02'), reading('2027-01-04T20:00:00', '2027-01-02'));
  assert.deepEqual(days(list), ['2027-01-02'], 'the other account delivered, this one did not');
  list = run(list, reading('2027-01-05T20:00:00', '2027-01-05', [], { listStart: null }), reading('2027-01-07T20:00:00', null));
  assert.deepEqual(days(list), ['2027-01-02'], 'cut short, and an account whose sync nobody can say');
  assert.equal(Open.judge(list, reading('2027-01-20T20:00:00', '2027-01-02'), DEC).waits, true, 'weeks without a delivery');
  list = run(list, reading('2027-01-08T20:00:00', '2027-01-08'));
  assert.deepEqual(days(list), ['2027-01-02', '2027-01-08']);
  // Listed again: it begins anew.
  list = run(list, reading('2027-01-09T20:00:00', '2027-01-09', ['x']), reading('2027-01-10T20:00:00', '2027-01-10'));
  assert.deepEqual([list.rows[0].since, days(list)], ['2027-01-10', []]);
});

it('a row the bank still lists as pending is not decided, whatever became of its date or amount', () => {
  const missing = run(after31(), reading('2027-01-01T20:00:00', '2027-01-01'), reading('2027-01-02T20:00:00', '2027-01-02')), still = { pending: new Set(['x']), present: new Set(['x']) };
  // Its date has moved out of the period: not among the period's rows, but listed. It was gone before, and that no longer counts.
  const moved = reading('2027-01-03T20:00:00', '2027-01-03', [], still), list = run(missing, moved);
  assert.deepEqual([list.rows[0].done, list.rows[0].gone, Open.judge(list, moved, DEC).waits], [undefined, undefined, true]);
  // Taken for posted, then pending again: open. And posted, whatever its date: decided.
  const posted = reading('2027-01-04T20:00:00', '2027-01-04', [], { present: new Set(['x']) }), again = reading('2027-01-05T20:00:00', '2027-01-05', [], still);
  assert.equal(Open.judge(run(list, posted), posted, DEC).waits, false);
  assert.equal(Open.judge(run(list, posted, again), again, DEC).waits, true);
});

it('a list that this version cannot read says nothing', () => {
  for (const list of [null, {}, { end: DEC.end }, { end: DEC.end, rows: [], seen: true }, { end: DEC.end, ends: {} }, { end: DEC.end, final: true }]) assert.equal(Open.readable(list), false, JSON.stringify(list));
  assert.equal(Open.readable(after31()), true);
  assert.equal(Open.readable(Open.finish(after31())), true);
});

it('two servers count together, no day twice', () => {
  const first = run(after31(), reading('2027-01-01T20:00:00', '2027-01-01'), reading('2027-01-02T20:00:00', '2027-01-02'), reading('2027-01-03T20:00:00', '2027-01-03'));
  const second = run(after31(), reading('2027-01-02T09:00:00', '2027-01-02'), reading('2027-01-03T09:00:00', '2027-01-03'), reading('2027-01-04T09:00:00', '2027-01-04'));
  for (const both of [Open.join(first, second), Open.join(second, first)]) assert.deepEqual([both.rows[0].since, days(both)], ['2027-01-01', ['2027-01-02', '2027-01-03', '2027-01-04']]);
  // One of them saw it listed after the other had missed it: it is there.
  const seen = Open.advance(first, reading('2027-01-04T20:00:00', '2027-01-04', ['x']), DEC);
  for (const both of [Open.join(first, seen), Open.join(seen, first)]) assert.equal(both.rows[0].gone, undefined);
});

it('a row that only the other server knew counts the days of this one too, and a reading taken twice changes nothing', () => {
  const other = run(after31(), reading('2027-01-01T20:00:00', '2027-01-01')), own = reading('2027-01-02T20:00:00', '2027-01-02');
  const mine = run(null, reading('2027-01-01T21:00:00', '2027-01-01'), own), both = Open.advance(Open.join(other, mine), own, DEC);
  assert.deepEqual([both.rows[0].since, days(both)], ['2027-01-01', ['2027-01-02']]);
  assert.deepEqual(Open.advance(both, own, DEC), both);
  // An older reading that still lists it, or lacks it, takes nothing back.
  const first = '2026-12-31T19:00:00Z';
  assert.deepEqual(Open.advance(both, reading('2026-12-31T19:00:00', DAY, ['x']), DEC), { ...both, first });
  assert.deepEqual(Open.advance(both, reading('2026-12-31T19:00:00', DAY), DEC), { ...both, first });
});

it('the end of the period is seen account by account, and only the sync of the account itself says so', () => {
  const ends = (...readings) => run(null, ...readings).ends, on = (a, b, checked) => reading(checked + 'T20:00:00', a, [], { synced: new Map([['a', a], ['b', b], ['no feed', undefined]]) });
  assert.deepEqual(ends(on('2026-12-30', DAY, DAY)), { a: {}, b: { seen: true } }, 'read on the last day, but one account had not delivered it');
  assert.deepEqual(ends(on('2026-12-30', '2027-01-01', '2027-01-01')), { a: {}, b: { seen: true } });
  assert.deepEqual(ends(on('2026-12-30', '2026-12-30', '2026-12-30'), on(DAY, '2027-01-03', '2027-01-03')), { a: { seen: true }, b: { since: '2027-01-03', days: [] } }, 'its last day, delivered late');
  assert.deepEqual(ends(on(DAY, '2027-01-03', '2027-01-03')), { a: {}, b: { since: '2027-01-03', days: [] } }, 'the same, and nobody had read the period in time');
  assert.deepEqual(ends(on(null, '2027-01-01', '2027-01-01')), { a: {}, b: { seen: true } }, 'a failed sync');
  assert.deepEqual(ends(reading('2027-01-01T20:00:00', '2027-01-01', [], { listStart: null })), {}, 'a reading cut short');
  // Two servers: what either has seen is seen.
  const one = run(null, on('2026-12-30', '2027-01-01', '2027-01-01')), two = run(null, on('2027-01-01', '2026-12-30', '2027-01-01'));
  for (const both of [Open.join(one, two), Open.join(two, one)]) assert.deepEqual(both.ends, { a: { seen: true }, b: { seen: true } });
});

it('an account that skipped the end is waited for on its own days, whatever the others deliver', () => {
  const on = (a, checked) => reading(checked + 'T20:00:00', a), first = '2027-01-03', last = addDays(first, LIMIT);
  let list = run(null, on('2026-12-30', '2027-01-01'), on('2026-12-30', '2027-01-02'));
  for (const day of span(first, addDays(last, -1))) { list = run(list, on(day, day)); assert.equal(Open.judge(list, on(day, day), DEC).unseen, true, day); }
  assert.equal(Open.judge(run(list, on(addDays(last, -1), last)), on(addDays(last, -1), last), DEC).unseen, true, 'only the other one delivered');
  assert.equal(Open.judge(run(list, on(last, last)), on(last, last), DEC).unseen, false);
  // Weeks without it are said in the log.
  assert.equal(Open.judge(run(null, on('2026-12-30', '2027-01-09')), on('2026-12-30', '2027-01-09'), DEC).overdue, true);
});

it('the list keeps what a period was saved without: reference, day and amount, and nothing changes it', () => {
  const gone = { ref: 'x', account: 'a', date: DAY, amount: 60, listed: '2026-12-31T20:00:00Z', gone: '2027-01-01T20:00:00Z', since: '2027-01-01', days: ['2027-01-02'] };
  const list = Open.finish({ end: DEC.end, at: '2027-01-07T20:00:00Z', seen: true, rows: [gone, { ...gone, ref: 'y', done: '2027-01-02T20:00:00Z' }] });
  assert.deepEqual(list, { end: DEC.end, final: true, rows: [{ ref: 'x', account: 'a', date: DAY, amount: 60, gone: gone.gone }] });
  assert.equal(Open.advance(list, reading('2027-01-09T20:00:00', '2027-01-09'), DEC), list);
  assert.equal(Open.join(list, { end: DEC.end, at: '2027-01-08T20:00:00Z', rows: [] }), list);
});

it('and the kept picture of the server has it, also periods later, and the page never gets it', async () => {
  const got = await play([...FOOD, held(60)], { days: [...DAYS, '2027-01-29', '2027-02-12', '2027-02-13'], restart: RESTART });
  for (const server of [got.servers.refresh, got.servers.timer]) {
    const picture = server.mem.exportClear(), list = picture.openRows.find(item => item.end === DEC.end);
    assert.deepEqual([list.final, list.rows.map(item => [item.account, item.date, item.amount])], [true, [['chequing-b', DAY, 60]]]);
    assert.ok(!JSON.stringify(picture.data).includes('openRows'));
  }
});
