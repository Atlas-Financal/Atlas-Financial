'use strict';
/* When a finished pay period is saved (#2781; scripts/period-open-rows.js): only when the bank has decided every row dated in it. The tester's table of
 * kinds and ways is in test-save-waits-for-bank-table.js; here is the rest of the rule. Invented household of test/lib/two-savers.js, pay 2,000 a period.
 * A row of 100 on December 31 is gone from the list on January 2 at 8. The refresh at noon misses it first on January 2, so with a limit of 5 days
 * it is given up on January 7. The timer looks at five past midnight.
 * `node test/test-save-waits-for-bank.js [part of a name]` */
const { test, before, after } = require('node:test'), assert = require('node:assert/strict');
const { at, row, play, span, ready, close, addDays } = require('./lib/two-savers');
const Open = require('../scripts/period-open-rows');
before(ready); after(close);

const DAY = '2026-12-31', GONE = at('2027-01-02', 8), LIMIT = Open.LIMIT_DAYS, GIVEN_UP = addDays('2027-01-02', LIMIT);
const DAYS = [...span('2026-12-30', '2027-01-10'), '2027-01-14', '2027-01-15', '2027-01-16'];
const shop = (date, amount, more = {}) => row('chequing-b', date, amount, { cat: 'Groceries', payee: 'Invented Grocer', ...more });
const pending = (more = {}, make = shop) => make(DAY, 100, { id: 9701, pending: true, until: GONE, ...more });
const amounts = (got, saver) => got[saver].slice(1).map(item => (item?.final ? item.amount : 'not saved'));
async function check(rows, want, days, options = {}) {
  const got = await play(rows, { days: DAYS, ...options });
  for (const [saver, day] of Object.entries(days)) assert.deepEqual([saver, ...amounts(got, saver), got.first[saver]], [saver, ...want, day]);
  return got;
}
const part = process.argv[2] || '', it = (name, run) => test(name, { skip: !name.includes(part) }, run);

it('the limit is a few days, never more than seven', () => { assert.ok(Number.isInteger(LIMIT) && LIMIT >= 1 && LIMIT <= 7); });

it('every account and kind of row, money in and money out', async () => {
  // Posted on January 2 dated January 1, with the bank's link: nothing of it is December's.
  const kinds = { 'a card purchase': [['travelvisa', 100, { cat: 'Groceries', payee: 'Invented Grocer' }], [2000, 1900]],
    // Beside a purchase of 300 on that card in January: 2,000 - 300 + 100.
    'a refund on a card': [['travelvisa', -100, { cat: 'Groceries', payee: 'Invented Grocer' }], [2000, 1800], [row('travelvisa', '2027-01-01', 300, { cat: 'Groceries', payee: 'Invented Grocer' })]],
    'a move between own accounts': [['chequing-a', 100, { cat: 'Transfer', payee: 'AB987 TFR-TO ACCT' }], [2000, 1900]], // no other side in sight, so it left the household (OD-072)
    'money in': [['chequing-a', -100, { cat: 'Payroll', payee: 'Invented Buyer' }], [2000, 2100]],
    'a payment from Savings': [['savings', 100, { cat: 'Transfer', payee: 'SEND E-TFR ***A1b' }], [2000, 2000]],
    'the line of credit': [['heloc', 100, { cat: 'Transfer', payee: 'INVENTED DRAW' }], [2000, 2000]] };
  for (const [name, [[acct, amount, more], want, beside = []]] of Object.entries(kinds)) {
    const got = await play([...beside, row(acct, DAY, amount, { ...more, id: 9701, pending: true, until: GONE, plaid: 'h' }), row(acct, '2027-01-01', amount, { ...more, id: 9702, from: GONE, plaid: 'p', pplaid: 'h' })], { days: DAYS });
    assert.deepEqual(got.first, { refresh: '2027-01-02', timer: '2027-01-03' }, name);
    for (const saver of ['refresh', 'timer']) assert.deepEqual(amounts(got, saver), want, `${name}, ${saver}`);
  }
});

it('without a link nothing speaks for it, however equal: it is waited for to the limit', async () => {
  for (const [date, want] of [[DAY, [1900, 2000]], ['2027-01-03', [2000, 1900]]])
    await check([pending(), shop(date, 100, { id: 9702, from: date > '2027-01-02' ? at(date, 8) : GONE })], want, { refresh: GIVEN_UP });
});

it('two equal rows: one posts, and nobody knows which, so the save waits for the other', async () => {
  const two = [pending(), pending({ id: 9703 })], first = shop(DAY, 100, { id: 9702, from: GONE });
  // The second posts on January 4, both in December: 2,000 - 200.
  await check([...two, first, shop(DAY, 100, { id: 9704, from: at('2027-01-04', 8) })], [1800, 2000], { refresh: GIVEN_UP });
  // The second never comes: 2,000 - 100, and not before the limit.
  await check([...two, first], [1900, 2000], { refresh: GIVEN_UP });
});

it('a new server on any day waits no less, and a row it had noted stays noted', async () => {
  const rows = [pending(), shop(DAY, 100, { id: 9702, from: at('2027-01-06', 8), payee: 'Invented Grocer 2' })];
  await check(rows, [1900, 2000], { refresh: GIVEN_UP }, { restart: ['2027-01-01', '2027-01-03', '2027-01-05', '2027-01-07'] });
});

it('a timer that nobody helps by opening the page notes by itself what is gone', async () => {
  const until = date => date <= DAY, options = { visits: until };
  // Missed first on January 3, five past midnight.
  const got = await check([pending()], [2000, 2000], { timer: addDays('2027-01-03', LIMIT) }, options);
  assert.deepEqual(Object.values(got.notes.timer).filter(Boolean), [Open.NOTES.without]);
  await check([pending({ plaid: 'h' }), shop(DAY, 100, { id: 9702, from: at('2027-01-05', 8), plaid: 'p', pplaid: 'h' })], [1900, 2000], { timer: '2027-01-06' }, options);
  // Started anew each day, its count begins again: later, never wrong.
  const anew = await play([pending()], { days: DAYS, ...options, restart: span('2027-01-03', '2027-01-06') });
  assert.ok(!anew.first.timer || anew.first.timer >= addDays('2027-01-06', LIMIT), String(anew.first.timer));
});

it('a row that never leaves pending: its period stays open and says so in the log, and the next period does not wait for it', async () => {
  const got = await play([pending({ until: undefined })], { days: [...DAYS, '2027-01-17'] });
  for (const saver of ['refresh', 'timer']) assert.ok(!got[saver][1]?.final, saver);
  assert.equal(got.refresh[2]?.amount, 2000); assert.equal(got.timer[2]?.amount, 2000);
  assert.deepEqual([got.refresh[2].final, got.timer[2].final], [true, true]);
  // Said from the eighth day after its end. After the next payday the timer has another period, and the refresh still says it.
  const { refresh, timer } = got.notes, says = [Open.NOTES.overdue, Open.NOTES.overdue];
  assert.deepEqual([refresh['2027-01-07'], timer['2027-01-07']], [null, null]);
  assert.deepEqual([refresh['2027-01-08'], timer['2027-01-08']], says);
  assert.deepEqual([refresh['2027-01-14'], timer['2027-01-14']], says);
  assert.equal(refresh['2027-01-17'], Open.NOTES.overdue);
});

it('days on which the bank did not deliver do not count', async () => {
  // First missed on January 2. The bank's last sync is January 3 at 11 until January 7: with a limit of 5 the days are January 3, 7, 8, 9 and 10.
  const back = '2027-01-07', synced = date => (date > '2027-01-03' && date < back ? at('2027-01-03', 11) : Infinity), first = addDays(back, LIMIT - 2);
  const got = await check([pending()], [2000, 2000], { refresh: first }, { synced });
  assert.ok(got.first.timer >= first, String(got.first.timer));
});

it('a row that vanished early in the period is not waited for once it has ended', async () => {
  const early = shop('2026-12-20', 100, { id: 9701, pending: true, until: at('2026-12-22', 8) });
  await check([early], [2000, 2000], { refresh: '2027-01-01', timer: '2027-01-01' }, { days: [...span('2026-12-20', '2027-01-02'), '2027-01-15'] });
});

it('a pending charge and its pending release are two open rows', async () => {
  const hold = amount => row('travelvisa', DAY, amount, { cat: null, payee: 'Invented Hotel', pending: true, id: amount > 0 ? 9701 : 9702, until: GONE });
  await check([hold(100), hold(-100)], [2000, 2000], { refresh: GIVEN_UP });
});

it('one that comes back after the limit stays out of the saved period and out of the next', async () => {
  await check([pending(), shop(DAY, 100, { id: 9702, from: at('2027-01-09', 8) })], [2000, 2000], { refresh: GIVEN_UP });
});
