'use strict';
/* The saved copy keeps the NO of the 200-day history too, so the reading can be saved.
 * A bill known by its shop's name, paid a few cents short: the live reading knows from the history that the shop sells other things as well, so
 * the size does not tell and the payment does not settle the bill (Amendment 3.1: a name alone is not known to pay). A saved copy never keeps
 * that history. Alone it saw only bill payments there and settled the bill; live and copy differed, and no saver kept anything.
 * Invented household, by hand: pay 1,000 every second Friday from Oct 9, Groceries 200 of 200 spent, "Invented hydro" 100 due the 14th; a hydro
 * item of 100, once, due Sep 15. Paid 100 on Oct 14 and Dec 14, 99.60 on Nov 14. In July the same shop took 30 for something else.
 *   Nov 20 to Dec 3: 1,000 - 200 = 800. Dec 4 to Dec 17: 1,000 - 100 - 200 = 700.
 *   Nov 14 is not settled, live or in the copy. Without the 30 in July it is settled at 99.60 in both, as before.
 * The real refresh in the real server (worker, memory, archive in memory) and the scheduled save. `node test/test-refused-bill-saved-reading.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const { using, monthly, paid, hydro, surplus, closesOf, NOVEMBER, DECEMBER, Atlas } = require('./test-undecided-bill-saved-reading');
const ONCE = { id: 'hydro-old', label: 'Invented hydro, old', amount: 100, frequency: 'once', date: '2026-09-15', confidence: 'confirmed', payee: 'Invented hydro' };
const ITEM = { lunchMoneyRecurringIds: ['7001'] }, OTHER = { lunchMoneyRecurringIds: ['7002'] };
const SUMMER = ['2026-07-14', '2026-08-14', '2026-09-14'].map(date => paid(date, 100)), ELSE = paid('2026-07-20', 30);
const SHORT = [paid('2026-10-14', 100), paid('2026-11-14', 99.6), paid('2026-12-14', 100)];
const shape = (more = {}) => ({ bills: [monthly('hydro', 14, 100, ITEM), ONCE], before: [...SUMMER, ELSE], since: SHORT, ...more });
const noes = evidence => (evidence.payload.billPieces || []).filter(row => /^(not-tied|other-day|sister|not-held):/.test(row.billId)).map(row => [row.billId, row.date, row.usual, row.paid, row.ids.length]);

for (const [name, world, october, both, no] of [
  ['the shop sold something else in July: the short payment settles nothing', shape(), ['hydro 2026-10-14'], ['hydro 2026-10-14', 'hydro 2026-12-14'], [['not-tied:hydro', '2026-11-14', null, null, 1]]],
  ['the same without it: the short payment settles the bill, as before', shape({ before: SUMMER }), ['hydro 2026-10-14', 'hydro 2026-11-14'], ['hydro 2026-10-14', 'hydro 2026-11-14', 'hydro 2026-12-14'], []],
]) {
  test('the server, ' + name, () => using(world, async it => {
    const store = Atlas.archive();
    let server = Atlas.server(it.base, store);
    const read = async (day, archive = true) => { const canonical = it.day(day); return (await server.read(day, { canonical, archive })).data; };
    const first = await read('2026-12-10');
    assert.deepEqual([hydro(first), await surplus(first, '2026-12-04')], [october, 700]);
    assert.deepEqual(closesOf(store), [['2026-11-20', 800]], 'the save after the refresh');
    it.fail(true);
    const failed = await read('2026-12-10', false);
    it.fail(false);
    assert.ok(failed.liveOverlay.retainedRefresh, 'a failed refresh shows the kept copy');
    assert.deepEqual([hydro(failed), await surplus(failed, '2026-12-04')], [october, 700]);
    server = Atlas.server(it.base, store); // a restart
    await read('2026-12-17'); // a close waits for a reading of its last day, as in every household
    const payday = await read('2026-12-18');
    assert.deepEqual([hydro(payday), closesOf(store)], [both, [['2026-11-20', 800], ['2026-12-04', 700]]], 'after a restart, once each');
    assert.doesNotMatch(JSON.stringify([first, failed, payday, Atlas.logged, server.codes]), /not-tied:|other-day:|billPieces/, 'nothing of the answer is served or logged');
  }));
  test('the copy and the scheduled save, ' + name, () => using(world, async it => {
    const live = await it.reading('2026-12-10');
    assert.ok(live.evidence, 'the reading is kept');
    assert.deepEqual([hydro(live.data), noes(live.evidence)], [october, no]);
    assert.equal(Object.hasOwn(live.evidence.payload, 'amountHistory'), false, 'the history itself is not kept');
    assert.deepEqual((await it.reading('2026-12-10', structuredClone(live.evidence))).data, live.data, 'the copy gives the same picture');
    assert.deepEqual([await it.scheduled('2026-12-10', NOVEMBER), await it.scheduled('2026-12-18', DECEMBER)], [['appended', 800], ['appended', 700]]);
  }));
}

// The other answers near it in which the history says no and the window alone would say yes. Each reading is kept and its copy says the same.
// A payment not known to pay counts beside the bill that stays due (Amendment 3.1): 1,000 - 200 - 100 and less the payment, in its own pay period.
const PAST = [paid('2026-10-14', 100), paid('2026-11-14', 100)], pending = (amount, date = '2026-12-14') => paid(date, amount, { pending: true });
const linked = (date, amount) => paid(date, amount, { raw: { recurring_id: 7001 } }), bank = ids => ({ raw: { plaid_metadata: JSON.stringify(ids) } });
const TRUST = { ...monthly('hydro', 14, 100, { ...ITEM, settlesWhen: 'schedule-trust-on-due' }), payingAccount: 'chequing-a' };
for (const [name, day, world, no, figure] of [
  ['paid short the day after', '2026-12-10', shape({ since: [SHORT[0], paid('2026-11-15', 99.6)] }), ['not-held:hydro 2026-11-14', 'not-tied:hydro 2026-11-14'], 700],
  ['paid in two pieces, one on the day and one three days later', '2026-12-10', shape({ bills: [monthly('hydro', 14, 100, ITEM)], since: [SHORT[0], paid('2026-11-14', 60), paid('2026-11-17', 40)] }), ['not-tied:hydro 2026-11-14'], 700],
  ['paid in full three days late, in the running period: not held on the bill', '2026-12-17', shape({ since: [...PAST, paid('2026-12-17', 100)] }), ['not-held:hydro 2026-12-14'], 600],
  ['a short payment still pending', '2026-12-15', shape({ since: [...PAST, pending(99.6)] }), ['not-tied:hydro 2026-12-14'], 600.4],
  // Dec 25, 2026: neither short debit settles the bill and no link joins them. 1000 - 200 - 100 - 99.60 - 99.60 = 500.80.
  ['two unlinked short debits on the same day', '2026-12-15', shape({ since: [...PAST, pending(99.6), paid('2026-12-14', 99.6)] }), ['not-tied:hydro 2026-12-14'], 500.8],
  ['a short debit with a ledger predecessor counts once beside the reserve', '2026-12-15', shape({ since: [...PAST,
    paid('2026-12-14', 99.6, { id: 691001, pending: true }),
    paid('2026-12-14', 99.6, { raw: { pending_transaction_id: 691001 } })] }), ['not-tied:hydro 2026-12-14'], 600.4],
  ['a posted and a pending piece, the shop sells nothing else: together they pay it, the posted piece alone does not', '2026-12-15',
    shape({ before: SUMMER, since: [...PAST, paid('2026-12-14', 60), pending(40)] }), ['not-tied:hydro 2026-12-14'], 700],
  ['a sister bill at the same shop paid this much in summer: it fits both and settles neither', '2026-12-10', { bills: [{ ...monthly('hydro', 14, 100, ITEM), firstDue: '2026-10-14' },
    monthly('water', 14, 104, OTHER)], before: SUMMER, since: [paid('2026-11-14', 100)] }, ['sister:hydro 2026-11-14'], 596],
  ['the same sister bill, paid the day after, its own payment of October linked', '2026-12-10', { bills: [{ ...monthly('hydro', 14, 100, ITEM), firstDue: '2026-10-14' },
    monthly('water', 14, 104, OTHER)], before: SUMMER, since: [linked('2026-10-14', 100), paid('2026-11-15', 100)] }, ['not-held:hydro 2026-11-14', 'sister:hydro 2026-11-14'], 596],
  ['a posted payment the bank links to its pending row', '2026-12-15', shape({ since: [...PAST, paid('2026-12-14', 99.6, { pending: true, ...bank({ transaction_id: 'invented-1' }) }),
    paid('2026-12-14', 99.6, bank({ transaction_id: 'invented-2', pending_transaction_id: 'invented-1' }))] }), ['not-tied:hydro 2026-12-14'], 600.4],
  ['pieces in the month the window begins in, one just before it', '2026-12-10', { bills: [monthly('hydro', 12, 100, ITEM)], before: [...['2026-07-12', '2026-08-12', '2026-09-12'].map(date => paid(date, 100)),
    paid('2026-10-07', 40), paid('2026-10-08', 40)], since: [paid('2026-10-12', 60), paid('2026-10-15', 40), paid('2026-11-12', 100)] }, ['not-tied:hydro 2026-10-12', 'other-day:hydro 2026-10-12'], 700],
  ['a bill its schedule settles, its payment known by the last amount paid', '2026-12-10', { bills: [TRUST], before: SUMMER, since: [paid('2026-11-15', 100)] }, [], 700],
]) test(name, () => using(world, async it => {
  const live = await it.reading(day);
  assert.ok(live.evidence, 'the reading is kept');
  assert.deepEqual(noes(live.evidence).map(row => row[0] + ' ' + row[1]).filter((row, i, all) => all.indexOf(row) === i).sort(), no);
  assert.deepEqual((await it.reading(day, structuredClone(live.evidence))).data, live.data, 'the copy gives the same picture');
  assert.equal(await surplus(live.data, '2026-12-04'), figure);
}));

test('an altered copy is refused, an older copy without the answer still opens', () => using(shape(), async it => {
  const day = '2026-12-10', live = await it.reading(day), mine = copy => copy.payload.billPieces.find(row => row.billId === 'not-tied:hydro');
  for (const [name, edit] of [
    ['the due date', row => { row.date = '2026-10-14'; }], ['the bill', row => { row.billId = 'not-tied:hydro-old'; }], ['settled instead of refused', row => { row.billId = 'hydro'; }],
    ['another question', row => { row.billId = 'not-held:hydro'; }], ['the payment', row => { row.ids = ['600004']; }], ['an amount', row => { row.paid = 100; }], ['the seal', row => { row.seal = 'a'.repeat(64); }],
    ['the payment\'s own amount', (row, copy) => { copy.payload.transactions.find(tx => String(tx.id) === row.ids[0]).amount = '99.00'; }],
  ]) {
    const copy = structuredClone(live.evidence); edit(mine(copy), copy);
    const { data, check } = await it.reading(day, copy);
    assert.deepEqual([data.liveOverlay.applied === true, check?.qualified === true], [false, false], 'refused after a change to ' + name);
  }
  const older = structuredClone(live.evidence);
  older.payload.billPieces = older.payload.billPieces.filter(row => row !== mine(older));
  assert.equal((await it.reading(day, older)).data.liveOverlay.applied, true);
}));

// The pending pass read a field that a reading without matched bills does not have, and the whole reading failed.
for (const [name, edit] of [['the ledger list came in incomplete', w => { w.coverage = { complete: false, hasMore: true }; }], ['no bill rule at all', w => { w.identityRules = []; }]]) {
  test(name + ', beside one pending purchase: it is read', () => {
    const w = H.baseWorld('2026-10-20');
    w.transactions.push(H.lm({ date: '2026-10-19', amount: 40, category: 'Restaurants', payee: 'Invented cafe', pending: true }));
    edit(w);
    const { error, packet } = H.dataOf(w);
    assert.equal(error, null);
    assert.deepEqual(packet.transactions.map(row => [row.date, row.amount]), [['2026-10-19', 40]]);
  });
}
