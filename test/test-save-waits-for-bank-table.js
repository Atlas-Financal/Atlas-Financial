'use strict';
/* The tester's table of #2781 (DOT, comment 8215063536 on #2488), both savers each: a payment of 100 is pending on December 31, the last day of its
 * pay period. A finished period is saved only when the bank has decided every row dated in it, whatever kind of row it is.
 * By hand, pay 2,000 a period: posted dated December 31: 1,900 and 2,000. Dated January 1: 2,000 and 1,900. Posted at 130: 1,870. Gone: 2,000 and
 * 2,000, but not before the limit, since a row that is only missing can come back: the ghost posts on January 5, dated December 31.
 * `node test/test-save-waits-for-bank-table.js [part of a name]` */
const assert = require('node:assert/strict');
const { at, row, play, span, ready, close } = require('./lib/two-savers');
const LINK = [{ plaid: 'h' }, { plaid: 'p', pplaid: 'h' }], GONE = at('2027-01-02', 8);
const KINDS = {
  'named card': (date, amount, more, posted) => [row('chequing-a', date, amount, { cat: 'Transfer', payee: 'TV125 TFR-TO C/C', notes: 'card payment: Travel Visa', ...more }),
    ...(posted ? [row('travelvisa', date, -amount, { cat: 'Transfer', payee: 'PAYMENT - THANK YOU', from: more.from })] : [])],
  'loan filed Transfer': (date, amount, more) => [row('chequing-a', date, amount, { cat: 'Transfer', payee: 'INVENTED LOAN PAYMENT', ...more })],
  'loan filed as its own category': (date, amount, more) => [row('chequing-a', date, amount, { cat: 'Mortgage', payee: 'INVENTED LENDER', ...more })],
  grocery: (date, amount, more) => [row('chequing-b', date, amount, { cat: 'Groceries', payee: 'Invented Grocer', ...more })],
  'e-transfer': (date, amount, more) => [row('chequing-a', date, amount, { cat: 'Transfer', payee: 'SEND E-TFR ***A1b', ...more })],
};
const DAY = '2026-12-31', open = pay => pay(DAY, 100, { id: 9601, pending: true, until: GONE, ...LINK[0] });
const post = (pay, date, amount, from = GONE) => pay(date, amount, { id: 9602, from, ...LINK[1] }, true);
// What the bank does next, the two saved figures, and the day of the first save of December.
const WAYS = {
  'posts dated December 31': [pay => [...open(pay), ...post(pay, DAY, 100)], [1900, 2000], '2027-01-02'],
  'posts dated January 1': [pay => [...open(pay), ...post(pay, '2027-01-01', 100)], [2000, 1900], '2027-01-02'],
  'posts at 130': [pay => [...open(pay), ...post(pay, DAY, 130)], [1870, 2000], '2027-01-02'],
  vanishes: [open, [2000, 2000], 'limit'],
  'a ghost, back on January 5': [pay => [...open(pay), ...post(pay, DAY, 100, at('2027-01-05', 8))], [1900, 2000], '2027-01-05'],
};
(async () => {
  await ready();
  const wanted = process.argv[2] || '', days = [...span('2026-12-30', '2027-01-09'), '2027-01-14', '2027-01-15', '2027-01-16'];
  let failed = 0, ran = 0;
  const check = async (name, rows, want, day) => {
    if (!name.includes(wanted)) return;
    const got = await play(rows, { days });
    for (const saver of ['refresh', 'timer']) {
      ran++;
      const amounts = got[saver].slice(1).map(item => item?.final ? item.amount : 'not saved'), first = got.first[saver];
      // The timer looks just after midnight, so what the bank shows by day it sees one night later.
      const right = saver === 'refresh' ? day : day === 'limit' ? day : day > '2027-01-01' ? require('../public/forecast').addDays(day, 1) : day;
      try { assert.deepEqual(amounts, want); if (day === 'limit') assert.ok(first > '2027-01-05', 'saved ' + first); else assert.equal(first, right); console.log(`  PASS  ${saver}, ${name}`); }
      catch (_) { failed++; console.log(`  FAIL  ${saver}, ${name}: saved ${amounts.join(' / ')} (December on ${first || 'no day'}), by hand ${want.join(' / ')} (${right})`); }
    }
  };
  for (const [kind, pay] of Object.entries(KINDS)) for (const [way, [rows, want, day]] of Object.entries(WAYS)) await check(`${kind}: ${way}`, rows(pay), want, day);
  await check('control: no payment', [], [2000, 2000], '2027-01-01');
  assert.ok(ran, 'no such case');
  console.log(failed ? `${failed} of ${ran} FAILED` : `ok: ${ran} saves`);
  process.exitCode = failed ? 1 : 0;
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => { close(); setTimeout(() => process.exit(), 50).unref(); });
