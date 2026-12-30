'use strict';
/* When a finished pay period is saved (#2781; scripts/period-open-rows.js): only when the bank has decided every row dated in it. The tester's table of
 * kinds and ways is in test-save-waits-for-bank-table.js; here is the rest of the rule. Invented household of test/lib/two-savers.js, pay 2,000 a period.
 * A row of 100 on December 31 is gone from the list on January 2 at 8. The refresh at noon misses it first on January 2, so with a limit of 5 days
 * it is given up on January 7. The timer looks at five past midnight.
 * `node test/test-save-waits-for-bank.js [part of a name]` */
const { test, before, after } = require('node:test'), assert = require('node:assert/strict');
const { at, row, play, span, ready, close, addDays, DEC } = require('./lib/two-savers');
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

it('without a link: the only new posted row of the same shop and amount, up to three days later, is what became of it', async () => {
  for (const [date, want] of [[DAY, [1900, 2000]], ['2027-01-03', [2000, 1900]]]) {
    const from = date > '2027-01-02' ? at(date, 8) : GONE, first = date > '2027-01-02' ? date : '2027-01-02';
    await check([pending(), shop(date, 100, { id: 9702, from })], want, { refresh: first, timer: addDays(first, 1) });
  }
});

it('without a link and in doubt it is waited for to the limit: another amount, four days later, another shop, fuel', async () => {
  for (const [name, posted, want, make = shop] of [['130', [DAY, 130], [1870, 2000]], ['four days later', ['2027-01-04', 100], [2000, 1900]],
    ['another shop', [DAY, 100, { payee: 'Invented Baker' }], [1900, 2000]],
    ['fuel', [DAY, 100, { cat: 'Fuel', payee: 'Invented Station' }], [1900, 2000], (date, amount, more) => shop(date, amount, { cat: 'Fuel', payee: 'Invented Station', ...more })]]) {
    const got = await play([pending({}, make), shop(posted[0], posted[1], { ...posted[2], id: 9702, from: posted[0] > '2027-01-02' ? at(posted[0], 8) : GONE })], { days: DAYS });
    assert.deepEqual([amounts(got, 'refresh'), got.first.refresh], [want, GIVEN_UP], name);
    assert.deepEqual(amounts(got, 'timer'), want, name);
  }
});

it('two equal rows: one posts, and nobody knows which, so the save waits for the other', async () => {
  const two = [pending(), pending({ id: 9703 })], first = shop(DAY, 100, { id: 9702, from: GONE });
  // The second posts on January 4, both in December: 2,000 - 200.
  await check([...two, first, shop(DAY, 100, { id: 9704, from: at('2027-01-04', 8) })], [1800, 2000], { refresh: GIVEN_UP });
  // The second never comes: 2,000 - 100, and not before the limit.
  await check([...two, first], [1900, 2000], { refresh: GIVEN_UP });
});

it('a posted look-alike that was there before is another purchase', async () => {
  await check([shop(DAY, 100, { id: 9700 }), pending(), shop(DAY, 100, { id: 9702, from: at('2027-01-04', 8) })], [1800, 2000], { refresh: '2027-01-04', timer: '2027-01-05' });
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

it('days on which the bank did not answer do not count', async () => {
  // The bank's last sync is January 3, noon, until it comes back on January 9.
  const synced = date => (date > '2027-01-03' && date < '2027-01-09' ? at('2027-01-03', 11) : Infinity);
  const got = await play([pending()], { days: DAYS, synced });
  for (const saver of ['refresh', 'timer']) { assert.ok(got.first[saver] >= '2027-01-09', saver + ' ' + got.first[saver]); assert.deepEqual(amounts(got, saver), [2000, 2000]); }
  assert.equal(got.notes.refresh['2027-01-08'] || got.notes.timer['2027-01-08'], null, 'a day without a reading says nothing');
});

it('a row that vanished early in the period is not waited for once it has ended', async () => {
  const early = shop('2026-12-20', 100, { id: 9701, pending: true, until: at('2026-12-22', 8) });
  await check([early], [2000, 2000], { refresh: '2027-01-01', timer: '2027-01-01' }, { days: [...span('2026-12-20', '2027-01-02'), '2027-01-15'] });
});

it('a pending charge and its pending release on a card are one hold, and hold up nothing', async () => {
  const hold = amount => row('travelvisa', DAY, amount, { cat: null, payee: 'Invented Hotel', pending: true, id: amount > 0 ? 9701 : 9702 });
  await check([hold(100), hold(-100)], [2000, 2000], { refresh: '2027-01-01', timer: '2027-01-01' });
});

it('one that comes back after the limit stays out of the saved period and out of the next, and the list still names it', async () => {
  await check([pending(), shop(DAY, 100, { id: 9702, from: at('2027-01-09', 8) })], [2000, 2000], { refresh: GIVEN_UP });
  // What the kept list says once the period is saved for good, and that a later reading changes nothing in it.
  const gone = { ref: 'a', account: 'chequing-b', date: DAY, key: null, beside: [], gone: '2027-01-02T20:00:00.000Z' };
  const list = Open.finish({ end: DEC.end, at: '2027-01-07T20:00:00.000Z', seen: true, rows: [gone, { ...gone, ref: 'b', done: true }] });
  assert.deepEqual(list, { end: DEC.end, final: true, rows: [{ ref: 'a', account: 'chequing-b', date: DAY, gone: gone.gone }] });
  assert.equal(Open.advance(list, { checkedAt: '2027-01-09T20:00:00.000Z', rows: { open: [], posted: [] } }, DEC), list);
  assert.equal(Open.join(list, { end: DEC.end, at: '2027-01-08T20:00:00.000Z', rows: [] }), list);
});
