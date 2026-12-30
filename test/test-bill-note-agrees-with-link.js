'use strict';
/* #2806 line 4. A bill paid two days late is paid, whatever name the ledger's own note gives it beside the bill's recurring link: a name of
 * this bill, or one that no bill has, takes nothing away from the link. Only the name of ANOTHER bill or minimum disagrees with it, and
 * without the link a foreign name settles nothing, as before.
 * Through the real refresh path and both real saves, in an invented household (test/lib/refresh-household), the period Sep 18 to Oct 1.
 * By hand: pay 3,100, card minimums 82, bills 250 + power 60 (Bills account) + stream 30 (charged to a card) = 340, Budget 790, nothing bought.
 *   Sep 25, power and stream due Sep 22 and paid Sep 24:   3,100 - 82 - 340 - 790 = 1,888.   Finished: 3,100 - 82 - 340 = 2,678, and saved.
 *   Held, as before: both stay due, the finished period keeps its running figure and neither save writes it. 1,888; where the note is the one
 *   name of a bill that a rule knows, two bills claim the 60 and it comes off as well: 1,828. */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity: base, reading } = require('./lib/refresh-household/scenario');
const identity = structuredClone(base);
// These two rules know the recurring id and the account, and no name. The other bills' rules know their names.
identity.rules.push({ eventId: 'power', lunchMoneyRecurringIds: ['8101'], atlasAccountId: 'chequing-a', direction: 'debit' },
  { eventId: 'stream', lunchMoneyRecurringIds: ['8102'], atlasAccountId: 'travelvisa', direction: 'debit' });
identity.rules.find(rule => rule.eventId === 'phone').payeePattern = 'Phone West'; // not its label
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
const P = { start: '2026-09-18', end: '2026-10-01' }, cents = value => (Number.isFinite(value) ? Math.round(value * 100) / 100 : null);
function household() {
  const data = H.canonical(), bill = (id, amount, payingAccount) => ({ id, label: 'Invented ' + id, amount, day: 22, payee: 'Invented ' + id,
    frequency: 'monthly', confidence: 'confirmed', payingAccount });
  data.plan.bills.push(bill('power', 60, 'chequing-a'), bill('stream', 30, 'travelvisa'));
  data.plan.bills.find(row => row.id === 'gym').payee = 'Fit Studio West'; // a payee that is not its label
  return data;
}
// `note`: the text for a bill, or null. The bank's own words name neither bill.
// `second`: a second debit of each bill, the same amount and link, a day earlier, with that note.
const paid = (note, link, second) => rowsFor({ rows: () => [['power', 9101, 'chequing-a', 6000, 'PWR*8842 PREAUTH', 8101], ['stream', 9102, 'travelvisa', 3000, 'STRM*77 ONLINE', 8102]]
  .flatMap(([bill, id, acct, amount, payee, item]) => [['2026-09-24', id, note], ...(second ? [['2026-09-23', id + 50, second]] : [])].map(([date, own, says]) =>
    ({ id: own, acct, cents: amount, cat: 'Misc', payee, date, from: at(date, 8), notes: says(bill), raw: link ? { recurring_id: item } : {} }))) });
const closings = shared => shared.rows.map(row => (typeof row.record === 'string' ? JSON.parse(row.record) : row.record)).filter(row => JSON.stringify(row).includes('"kind":"closing"'));

async function play(note, link = true, second = null) {
  const rows = paid(note, link, second), shared = { rows: [], picture: null }, session = driver.session(shared), out = [];
  const shot = (day, hour) => H.snapshot(rows, at(day, hour) - 600000);
  for (const [day, hour] of [['2026-09-25', 12], ['2026-10-03', 12]]) {
    const r = await session.refresh(household(), H.iso(at(day, hour)), shot(day, hour), 'ok');
    const advice = driver.advise(r.data), view = advice.payPeriodViews.find(row => row.start === P.start), bills = ['power', 'stream'].map(id => view.bills.find(row => row.id === id));
    out.push({ surplus: reading(r.data, advice).period(P.start).surplus, paid: bills.map(row => row.status === 'PAID'), left: bills.map(row => cents(row.remaining)),
      named: (view.stackSummary.billsAccount?.transactions || []).find(row => row.date === '2026-09-24' && row.amount === 60)?.label });
  }
  // The timed save, in an archive of its own, over what a server that last read on September 25 holds.
  const own = { rows: [], picture: null }, other = driver.session(own);
  await other.refresh(household(), H.iso(at('2026-09-25', 12)), shot('2026-09-25', 12), 'ok', false);
  const timed = await other.timed(household(), H.iso(at('2026-10-02', 4.5)), shot('2026-10-02', 4.5), P);
  const right = list => closings(list).every(row => JSON.stringify(row).includes(second ? '"amount":2588,' : '"amount":2678,'));
  return { running: out[0], finished: out[1], timed, saved: [closings(shared).length, closings(own).length], right: right(shared) && right(own) };
}
const SETTLED = [['the link alone', () => null], ['the name of the bill in the plan', bill => 'bill paid: Invented ' + bill], ['the same as an item note', bill => 'item: Invented ' + bill],
  ['a name nobody knows', bill => 'bill paid: ' + bill + ' west coast'], ['its name in capitals after another line', bill => 'autopay\nbill paid: INVENTED ' + bill.toUpperCase()]];
const HELD = [['the name of another bill', () => 'bill paid: Invented Gym Club', 1828], ['its own name and another bill', bill => 'bill paid: Invented ' + bill + '\nitem: Invented Gym Club'],
  ['the name of the other late bill, that no rule knows', bill => 'bill paid: Invented ' + (bill === 'power' ? 'stream' : 'power')], ['the name of a card minimum', () => 'bill paid: MBNA minimum'],
  ['the name of a card', () => 'bill paid: MBNA'], ['another bill by its payee', () => 'bill paid: Fit Studio West'],
  ['another bill by the payee its rule knows', () => 'bill paid: Phone West Ltd']];
const tests = [
  ...SETTLED.map(([name, note]) => ['paid: ' + name, async () => {
    const r = await play(note);
    assert.deepEqual([r.running.surplus, r.running.paid, r.running.left, r.running.named], [1888, [true, true], [0, 0], 'Invented power'], 'running');
    assert.deepEqual([r.finished.surplus, r.finished.paid, r.finished.left], [2678, [true, true], [0, 0]], 'finished');
    assert.deepEqual([r.timed, r.saved, r.right], ['appended', [1, 1], true], 'both saves');
  }]),
  ...HELD.map(([name, note, hand = 1888]) => ['held: ' + name, async () => {
    const r = await play(note);
    assert.deepEqual([r.running.surplus, r.running.paid, r.running.left], [hand, [false, false], [60, 30]], 'running');
    assert.deepEqual([r.finished.surplus, r.finished.paid], [hand, [false, false]], 'finished');
    assert.deepEqual([r.timed, r.saved], ['history-closing-incomplete', [0, 0]], 'nothing saved');
  }]),
  // Two debits with the link, each bill twice: the second one is ordinary spending, 60 on Bills and 30 on the card, inside the Budget while
  // the period runs. Finished: 2,678 - 90 = 2,588.
  ...[['its deposit is told apart by the note', () => null, bill => 'bill paid: ' + bill + ' deposit'], ['the name of the bill goes before one nobody knows', bill => 'bill paid: Invented ' + bill, bill => 'bill paid: ' + bill + ' deposit'],
    ['no name goes before the name of the bill', () => null, bill => 'bill paid: Invented ' + bill]].map(([name, note, second]) => ['two debits: ' + name, async () => {
    const r = await play(note, true, second);
    assert.deepEqual([r.running.surplus, r.running.paid, r.running.left], [1888, [true, true], [0, 0]], 'running');
    assert.deepEqual([r.finished.surplus, r.finished.paid], [2588, [true, true]], 'finished');
    assert.deepEqual([r.timed, r.saved, r.right], ['appended', [1, 1], true], 'both saves');
  }]),
  ['two debits without a note, or with two unknown names: nothing settles', async () => {
    for (const note of [() => null, bill => 'bill paid: ' + bill + ' deposit']) {
      const r = await play(note, true, note);
      assert.deepEqual([r.running.surplus, r.running.paid, r.finished.surplus, r.finished.paid], [1888, [false, false], 1888, [false, false]]);
      assert.deepEqual([r.timed, r.saved], ['history-closing-incomplete', [0, 0]]);
    }
  }],
  ['held: a name nobody knows, and no link', async () => {
    const r = await play(bill => 'bill paid: ' + bill + ' west coast', false);
    assert.deepEqual([r.running.paid, r.finished.paid], [[false, false], [false, false]]);
  }],
];
(async () => {
  await driver.ready;
  await play(() => null).catch(() => {}); // the first use loads every module, and that reading is dropped
  let failed = 0;
  for (const [name, run] of tests) {
    if (process.argv[2] && !name.includes(process.argv[2])) continue;
    try { await run(); console.log('  PASS  ' + name); } catch (error) { failed++; console.log('  FAIL  ' + name + '\n' + (error.stack || error)); }
  }
  console.log(failed ? failed + ' failed' : 'a note beside the link: all passed');
  driver.close();
  process.exit(failed ? 1 : 0);
})();
