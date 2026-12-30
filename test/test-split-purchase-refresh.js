'use strict';
// #2801. A purchase split in Lunch Money leaves the list and its parts take its place. The refresh read that as a lost purchase and kept
// the old picture. It is replaced, not lost, when the parts name it, stand on its account and day and add up to it to the cent.
// Invented figures; the real refresh controller, worker and observation memory run in this process (test/lib/test-admission-b-world.js).
//
// By hand: pay 1,400. Groceries planned 300, Restaurants planned 100, both already above plan, so every cent moves Surplus.
//   before the split   Groceries 290 + 60 = 350, Restaurants 150       Surplus 1,400 - 350 - 150 = 900
//   60 into 30 and 30  Groceries 290 + 30 = 320, Restaurants 150 + 30  Surplus 1,400 - 320 - 180 = 900
const { A, B, id, at, world, tx, observe, worker, controller, cases, Memory, advise, active } = require('./lib/test-admission-b-world');
const { check, done } = cases();
const T = (time, day = 14) => `2026-10-${day}T${time}:00.000Z`;
const SHOWN = 'eligible-for-display', REFUSED = 'rejected-before-display';
const EAT = 'Restaurants', FOOD = 'Groceries', CASH = 'chequing-a';
const ORIGINAL = 704;

// rows: [id, amount, category, fields]. `fields.on`: the account; the day is October 11 unless `fields.date` says another.
async function read(rows, time, edit = () => {}) {
  const w = world({ date: time.slice(0, 10), plan: 300 });
  w.budget.push({ id: 'restaurants', label: 'Restaurants', class: 'discretionary', plannedPayday: 100, confidence: 'confirmed', from: [EAT] });
  for (const [row, amount, category, { on = A, date = '2026-10-11', pending = false, ...fields } = {}] of [
    [601, 290, FOOD, { on: B }], [602, 150, EAT, { on: B }], ...rows]) {
    tx(w, on, amount, { date, category, pending }, { id: row, ...fields });
  }
  edit(w);
  const o = observe(w, p => { p.fetchedAt = time; });
  return { o, r: await worker(o), time };
}
const part = (row, amount, category = FOOD, fields = {}) => [row, amount, category, { split_parent_id: ORIGINAL, ...fields }];
const NUMBER = { plaidTransactionId: 'invented-bank-704' }; // the bank's own number; the ledger gives none to the parts
const whole = (fields = NUMBER) => [ORIGINAL, 60, FOOD, fields];
function figures(data) {
  const v = active(advise(JSON.parse(JSON.stringify(data)))), rows = Object.fromEntries(v.budgetProgress.household.actual.evidence.map(row => [row.id, row.spent]));
  return [rows.groceries, rows.restaurants, v.stackSummary.surplus.amount];
}
const show = async (c, x, who) => { at(x.time); const p = await c.page(x.r, x.o.canonical, who); return [...figures(p.data), p.admission]; };
const open = async x => { at(x.time); const c = controller(x.o); await c.page(x.r); return c; };
const after = async (first, rows) => show(await open(first), await read(rows, T('18:05')));

(async () => {
  const BEFORE = [350, 150, 900], SPLIT = [320, 180, 900];
  const first = await read([whole()], T('18:00'));
  check('before the split', await show(controller(first.o), first), [...BEFORE, SHOWN]);
  const two = [part(711, 30), part(712, 30, EAT)];

  { // One session through all of it: split, a new purchase, split otherwise, undone
    const c = await open(first);
    check('split in two', await show(c, await read(two, T('18:05'))), [...SPLIT, SHOWN]);
    check('the next reading with a new purchase of 25', await show(c, await read([...two, [720, 25, FOOD]], T('18:10'))), [345, 180, 875, SHOWN]);
    check('split a second time, 45 and 15', await show(c, await read([part(713, 45), part(714, 15, EAT), [720, 25, FOOD]], T('18:15'))), [360, 165, 875, SHOWN]);
    check('undone', await show(c, await read([whole(), [720, 25, FOOD]], T('18:20'))), [375, 150, 875, SHOWN]);
    check('then really gone', await show(c, await read([[720, 25, FOOD]], T('18:25'))), [375, 150, 875, REFUSED]);
  }
  check('split in three', await after(first, [part(711, 30), part(712, 10.01, EAT), part(713, 19.99, EAT)]), [...SPLIT, SHOWN]);
  check('with a new purchase of 25 in the same reading', await after(first, [...two, [720, 25, FOOD]]), [345, 180, 875, SHOWN]);
  // A part filed as a transfer is no spending, but the money has left: Groceries 290 + 40 = 330, Surplus 1,400 - 330 - 150 - 20 = 900.
  check('one part filed as a transfer', await after(first, [part(711, 40), part(712, 20, 'Transfers')]), [330, 150, 900, SHOWN]);
  { // A part tagged for a goal is paid from Savings: Groceries 290 + 30 = 320, Surplus 1,400 - 320 - 150 = 930.
    const goal = w => {
      w.savingsPool = {}; w.tags = [{ id: 201, name: 'Invented trip' }];
      w.commitments = [{ id: 'trip', label: 'Invented trip', date: '2026-12-10', amount: 400, confidence: 'confirmed', sinkingFund: true }];
      w.links = [{ tagId: 201, goalRef: { kind: 'commitment', id: 'trip' }, occurrenceDate: '2026-12-10', effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' }];
    };
    const rows = [part(711, 30), part(712, 30, FOOD, { tag_ids: [201] })], split = await read(rows, T('18:05'), goal);
    check('one part tagged for a goal: a fresh server', await show(controller(split.o), split), [320, 150, 930, SHOWN]);
    check('one part tagged for a goal', await show(await open(await read([whole()], T('18:00'), goal)), split), [320, 150, 930, SHOWN]);
  }
  // Money back from the same shop after the split: Groceries 320 - 20 = 300, Surplus 1,400 - 300 - 180 = 920.
  check('split, and 20 back from the shop', await after(first, [...two, [721, -20, FOOD]]), [300, 180, 920, SHOWN]);
  for (const [name, fields] of [['cash, with the bank\'s number', { ...NUMBER, on: CASH }], ['cash, entered by hand', { on: CASH }], ['a card, entered by hand', {}]]) {
    const start = await read([whole(fields)], T('18:00'));
    const on = fields.on ? { on: fields.on } : {};
    check('split: ' + name, await after(start, [part(711, 30, FOOD, on), part(712, 30, EAT, on)]), [...SPLIT, SHOWN]);
  }
  { // A pending purchase, split while it is pending
    const start = await read([whole({ ...NUMBER, pending: true })], T('18:00'));
    const c = await open(start);
    check('pending: setup', await show(c, await read([whole({ ...NUMBER, pending: true })], T('18:02'))), [...BEFORE, SHOWN]);
    check('pending: split', await show(c, await read([part(711, 30, FOOD, { pending: true }), part(712, 30, EAT, { pending: true })], T('18:05'))), [...SPLIT, SHOWN]);
    check('pending: the bank posts it whole', await show(c, await read([[705, 60, FOOD, { plaidTransactionId: 'invented-bank-705', plaidPendingTransactionId: NUMBER.plaidTransactionId, date: '2026-10-12' }]], T('18:10'))),
      [...BEFORE, SHOWN]);
  }
  { // A saved picture after a restart knows what was split
    let c = await open(first);
    let saved = JSON.parse(JSON.stringify(c.mem.exportClear()));
    c = controller(first.o); c.mem.restoreClear(saved); c.mem.confirmRestored(id);
    check('restart, then the split', await show(c, await read(two, T('18:05'))), [...SPLIT, SHOWN]);
    saved = JSON.parse(JSON.stringify(c.mem.exportClear()));
    c = controller(first.o); c.mem.restoreClear(saved); c.mem.confirmRestored(id);
    check('restart, then undone', await show(c, await read([whole()], T('18:10'))), [...BEFORE, SHOWN]);
  }
  { // A card whose bank has not answered since: its rows of before are kept, but never beside their own parts
    const quiet = w => { w.accounts.find(row => row.id === A).raw.plaid_last_successful_update = '2026-10-13T12:00:00.000Z'; };
    const c = await open(await read([whole()], T('18:00'), quiet));
    check('silent card: split', await show(c, await read(two, T('18:05'), quiet)), [...SPLIT, SHOWN]);
    check('silent card: the next reading', await show(c, await read(two, T('18:10'), quiet)), [...SPLIT, SHOWN]);
  }
  // Not proved: the old picture stays, as for any purchase that is gone.
  for (const [name, rows] of Object.entries({
    'gone': [],
    'one part missing': [part(711, 30)],
    'parts a cent short': [part(711, 30), part(712, 29.99, EAT)],
    'a part on another account': [part(711, 30), part(712, 30, EAT, { on: B })],
    'both parts on another account': [part(711, 30, FOOD, { on: B }), part(712, 30, EAT, { on: B })],
    'a part on another day': [part(711, 30), part(712, 30, EAT, { date: '2026-10-12' })],
    'both parts on another day': [part(711, 30, FOOD, { date: '2026-10-12' }), part(712, 30, EAT, { date: '2026-10-12' })],
    'parts of another purchase': [part(711, 30, FOOD, { split_parent_id: 705 }), part(712, 30, EAT, { split_parent_id: 705 })],
    'the same amounts, but no parts': [[711, 30, FOOD], [712, 30, EAT]],
  })) check('refused: ' + name, await after(first, rows), [...BEFORE, REFUSED]);
  // A reading that is lower than the page was always taken (TL D1), whatever is missing in it. It proves nothing: the 60 stays lost.
  check('parts a cent over: taken as lower, not as a split', await after(first, [part(711, 30), part(712, 30.01, EAT)]), [320, 180.01, 899.99, SHOWN]);
  { // Two purchases gone, one of them split: the other is still lost
    const start = await read([whole(), [703, 10, FOOD]], T('18:00'));
    check('refused: another purchase gone beside a split', await after(start, two), [360, 150, 890, REFUSED]);
    const c = await open(await read([...two], T('18:00')));
    check('refused: one part gone', await show(c, await read([two[0]], T('18:05'))), [...SPLIT, REFUSED]);
  }
  done();
})().catch(error => { console.error(error); process.exitCode = 1; });
