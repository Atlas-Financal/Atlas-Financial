'use strict';
// TL D104/D107 (F1). A purchase seen earlier in the pay period and then missing from a complete reading refuses that
// reading, so a feed fault cannot raise Surplus. Card holds do vanish for good, though, and the refusal then froze the page
// for the rest of the period. It now ends when (a) the complete newer reading shows more spent and a Surplus that is not
// higher, or (b) that purchase has been missing from every complete reading for 24 hours. Invented figures; the real
// refresh controller, worker and observation memory run in this process (test/lib/test-admission-b-world.js).
const { A, id, at, world, tx, observe, worker, controller, view, cases, Memory, advise, active } = require('./lib/test-admission-b-world');
const { check, done } = cases();
const T = (day, time) => `2026-10-${day}T${time}.000Z`;
const START = T(14, '18:00:00');
const S = spent => 1400 - Math.max(400, spent); // income 1,400, Budget allowance 400
const SHOWN = 'eligible-for-display', REFUSED = 'rejected-before-display';

// buys: { providerRowId: amount }. A foreign-currency row makes the reading incomplete; `plan` is the Budget allowance.
async function read(buys, time, { incomplete = false, plan = 400 } = {}) {
  const w = world({ date: time.slice(0, 10), plan });
  for (const [row, amount] of Object.entries(buys)) tx(w, A, amount, {}, { id: Number(row) });
  if (incomplete) tx(w, A, 60, {}, { id: 95900, currency: 'usd' });
  const o = observe(w, p => { p.fetchedAt = time; });
  return { o, r: await worker(o), time };
}
const figures = data => { const v = active(advise(JSON.parse(JSON.stringify(data)))); return [v.budgetProgress.household.actual.amount, v.stackSummary.surplus.amount]; };
const show = async (c, x) => { at(x.time); const p = await c.page(x.r, x.o.canonical); return [...figures(p.data), p.admission]; };
const open = async x => { at(x.time); const c = controller(x.o); await c.page(x.r); return c; };

(async () => {
  const first = await read({ 95501: 50 }, START);
  const gone = time => read({}, time);

  { // (a) the released hold: 50 gone, 200 bought since. The page moves on, and the next reading too.
    const c = await open(first);
    check('a: hold gone, 200 bought', await show(c, await read({ 95502: 200 }, T(14, '18:05:00'))), [200, S(200), SHOWN]);
    check('a: and 100 more', await show(c, await read({ 95502: 200, 95503: 100 }, T(14, '18:10:00'))), [300, S(300), SHOWN]);
  }
  { // (a) needs strictly more spent, and a Surplus that is not higher
    const c = await open(first);
    check('a: same amount spent is not enough', await show(c, await read({ 95502: 50 }, T(14, '18:05:00'))), [50, S(50), REFUSED]);
    const richer = await read({ 95502: 200 }, T(14, '18:06:00'), { plan: 250 });
    check('a: setup, that reading alone has a higher Surplus', figures(richer.r.data), [200, 1400 - 250]);
    check('a: more spent with a higher Surplus stays out', await show(c, richer), [50, S(50), REFUSED]);
  }
  { // (b) nothing in its place: 24 hours from the first complete reading without it, by the readings' own times
    const c = await open(first);
    check('b: first missing', await show(c, await gone(T(14, '18:05:00'))), [50, S(50), REFUSED]);
    check('b: 23 h 59 min', await show(c, await gone(T(15, '18:04:00'))), [50, S(50), REFUSED]);
    check('b: 24 h', await show(c, await gone(T(15, '18:05:00'))), [0, S(0), SHOWN]);
    check('b: stays released', await show(c, await gone(T(15, '18:10:00'))), [0, S(0), SHOWN]);
  }
  { // (b) a purchase that comes back starts a new clock if it goes again
    const c = await open(first);
    await show(c, await gone(T(14, '18:05:00')));
    check('return: shown again', await show(c, await read({ 95501: 50 }, T(15, '12:30:00'))), [50, S(50), SHOWN]);
    check('return: gone again', await show(c, await gone(T(15, '14:00:00'))), [50, S(50), REFUSED]);
    check('return: 24 h after the first loss only', await show(c, await gone(T(15, '18:30:00'))), [50, S(50), REFUSED]);
    check('return: 24 h after the second loss', await show(c, await gone(T(16, '14:00:00'))), [0, S(0), SHOWN]);
  }
  { // (b) each purchase has its own clock
    const c = await open(await read({ 95501: 50, 95502: 60 }, START));
    await show(c, await read({ 95502: 60 }, T(14, '18:05:00')));
    await show(c, await gone(T(15, '14:00:00')));
    check('two purchases: only the first is past 24 h', await show(c, await gone(T(15, '18:05:00'))), [110, S(110), REFUSED]);
    check('two purchases: both are', await show(c, await gone(T(16, '14:00:00'))), [0, S(0), SHOWN]);
  }
  { // (b) an incomplete reading neither starts, ends nor resets the clock
    const partial = await read({}, T(14, '18:05:00'), { incomplete: true });
    check('incomplete: setup', Memory.completeTransactionCohort(partial.r.data), false);
    let c = await open(first);
    await show(c, partial);
    check('incomplete: did not start the clock', (await show(c, await gone(T(15, '18:05:00'))))[2], REFUSED);
    c = await open(first);
    await show(c, await gone(T(14, '18:05:00')));
    await show(c, await read({ 95501: 50 }, T(15, '12:30:00'), { incomplete: true }));
    check('incomplete: did not reset it', await show(c, await gone(T(15, '18:05:00'))), [0, S(0), SHOWN]);
  }
  { // Spending already above the allowance: Surplus cannot rise before the 24 hours are over
    const c = await open(await read({ 95501: 200, 95502: 300 }, START));
    const lost = time => read({ 95502: 300 }, time);
    check('over: refused', await show(c, await lost(T(14, '18:05:00'))), [500, S(500), REFUSED]);
    check('over: 23 h 59 min', await show(c, await lost(T(15, '18:04:00'))), [500, S(500), REFUSED]);
    check('over: 24 h', await show(c, await lost(T(15, '18:05:00'))), [300, S(300), SHOWN]);
  }
  { // An unknown Surplus (Budget amount never set) on either side never satisfies (a); (b) still ends the refusal
    const more = await read({ 95502: 200 }, T(14, '18:05:00')), late = await read({ 95502: 200 }, T(15, '18:05:00'));
    const blind = x => { const data = structuredClone(x.r.data); data.plan.budget.categories[0].plannedPayday = null; return data; };
    const ask = (c, x, data = x.r.data) => c.mem.lostPurchases(x.o.context, id, data, x.time, null).length;
    let c = await open(first);
    check('unknown: control, both known', ask(c, more), 0);
    c = await open(first);
    check('unknown: the new reading', [ask(c, more, blind(more)), ask(c, late, blind(late))], [1, 0]);
    c = await open(first);
    const held = c.mem.readDisplay(first.o.context);
    const saved = { ...structuredClone(held), data: blind(first) };
    c = controller(first.o); c.mem.restoreClear(saved); c.mem.confirmRestored(id);
    check('unknown: the served picture', [ask(c, more), ask(c, late)], [1, 0]);
  }
  { // A restart loses the clock. With the saved picture restored the refusal starts again, so it ends later, never earlier.
    let c = await open(first);
    await show(c, await gone(T(14, '18:05:00')));
    const saved = c.mem.exportClear();
    c = controller(first.o); c.mem.restoreClear(saved); c.mem.confirmRestored(id);
    check('restart, picture restored: still refused', await show(c, await gone(T(15, '14:00:00'))), [50, S(50), REFUSED]);
    check('restart: 24 h after the loss, not after the restart', await show(c, await gone(T(15, '18:05:00'))), [50, S(50), REFUSED]);
    check('restart: 24 h after the first reading since', await show(c, await gone(T(16, '14:00:00'))), [0, S(0), SHOWN]);
    // With no saved picture nothing is held, so nothing is refused: unchanged by this rule.
    c = controller(first.o);
    check('restart, no picture: the reading is shown', await show(c, await gone(T(15, '14:00:00'))), [0, S(0), SHOWN]);
  }
  done();
})().catch(error => { console.error(error); process.exitCode = 1; });
