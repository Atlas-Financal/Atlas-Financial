'use strict';
// A refresh with nothing new worked a whole recommendation out on the server's own thread, for two figures the held picture had already.
// Now they stay with the picture. Counted through the real refresh and the real memory: none for a reading that changed nothing, one for
// each thing that did change or could have, and Forecast is asked again after a failure. Then the claim behind it: the lists of ended
// periods and the time of the check move neither figure, also where the Surplus is withheld. Only what an ended period waits for does: the running
// one holds nothing of it (the one card rule), so those lists are part of the question. Invented figures only.
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.REFRESH_HOUSEHOLD_START = '2026-09-18';
const root = path.join(__dirname, '..');
const Fixture = require('./fixtures/budget-surface-data');
const H = require('./lib/refresh-household/house'), G = require('./lib/refresh-household/gen');
const driver = require('./lib/refresh-household/driver')(root, { identity: H.identity });
driver.setMap(H.accountMap);
const Forecast = driver.F, Memory = require('../scripts/server-observation-memory');
const own = Forecast.recommend, cycle = Forecast.spendingCycle;
let count = 0, fails = false;
Forecast.recommend = function (...args) { count++; if (fails) throw new Error('invented'); return own.apply(this, args); };
const counted = run => { count = 0; run(); return count; };

function heldPictures() {
  const payload = { ...Fixture.payload(), tags: [] };
  const publish = (memory, data, minutes = 0) => {
    const at = new Date(Date.parse(payload.fetchedAt) + minutes * 60000).toISOString(), copy = structuredClone(data);
    copy.liveOverlay.fetchedAt = at;
    return counted(() => {
      memory.publish('invented', { schema: Memory.SCHEMA, payload: { ...payload, fetchedAt: at } },
      { data: copy, context: {}, credentialSource: 'env', checkedAt: at, householdAccountId: '7', lastBudgetAccountId: '7' });
      // Asked after the publication, by whoever has Forecast at hand (refresh-engine.js).
      const waiting = memory.waiting();
      if (waiting) waiting.settle(Memory.figuresFor(waiting.question));
    });
  };
  const data = Fixture.served(), memory = Memory.create();
  let without = 0;
  assert.equal(publish(memory, data), 1, 'the first picture is asked about once');
  assert.equal(publish(memory, data, 5), 0, 'nothing new');
  assert.equal(publish(memory, data, 10), 0, 'nothing new again');
  for (const [what, change] of [
    ['a purchase', d => { d.liveOverlay.currentPeriodActuals.transactions[1].amount += 0.01; }],
    ['the plan', d => { d.plan.defaults.targetBuffer++; }],
    ['the card hold', d => { d.liveOverlay.scopedCardRefresh = true; }],
    ['a plan on hold, which withholds the Surplus', d => { d.liveOverlay.operatingPlan = 'unavailable'; }],
    ['a saved close, whose time is compared with the check', d => { d.periodHistory = [{ kind: 'closing' }]; }],
  ]) {
    const held = Memory.create(), changed = structuredClone(data);
    publish(held, data);
    change(changed);
    assert.equal(publish(held, changed, 5), 1, what + ' is asked about');
    if (!Number.isFinite(figures(changed)[0])) without++;
    if (!changed.periodHistory) assert.equal(publish(held, changed, 10), 0, what + ', and nothing new after it');
  }
  assert.ok(without > 0, 'one of them has no Surplus');
  const question = (closedPeriods, paydayTransferReadAt, more) => ({ plan: data.plan, asOf: data.meta.asOf,
    options: { closedPeriods, paydayTransferReadAt, periodHistory: null, ...more } });
  const lists = end => ({ missing: { end, refs: ['invented'] } }), start = cycle(data.plan, data.meta.asOf).start;
  const same = (a, b, later) => Memory.sameActiveQuestion(a, b, later);
  assert.equal(same(question(undefined, 'a'), question(lists(Forecast.addDays(start, -1)), 'a')), true, 'lists of ended periods');
  assert.equal(same(question(undefined, 'a'), question(lists(start), 'a')), false, 'a list that names the running period');
  for (const waits of [{ cardWaits: [{ end: Forecast.addDays(start, -1), card: 'invented' }] }, { waitsOver: [Forecast.addDays(start, -1)] }, { unsavedEnds: [Forecast.addDays(start, -1)] },
    { waitingPaymentFigures: [{ end: Forecast.addDays(start, -1), amount: null }] }]) {
    assert.equal(same(question(undefined, 'a'), question(waits, 'a')), false, 'an ended period waits: ' + Object.keys(waits));
    assert.equal(same(question(waits, 'a'), question(structuredClone(waits), 'a')), true, 'and the same wait asks nothing new');
  }
  assert.equal(same(question(undefined, 'a'), question(undefined, 'b')), false, 'another reading');
  assert.equal(same(question(undefined, 'a'), question(undefined, 'b'), true), true, 'the same reading, checked again');
  const closes = { periodHistory: [{ kind: 'closing' }] };
  assert.equal(same(question(undefined, 'a', closes), question(undefined, 'b', closes), true), false, 'its time is compared with a saved close');
  const failed = Memory.create();
  fails = true;
  assert.equal(publish(failed, data), 1);
  fails = false;
  assert.ok(publish(failed, data, 5) >= 1, 'a failed answer is not kept');
  assert.equal(publish(failed, data, 10), 0);
  // Whatever goes wrong while the two questions are compared, Forecast is asked as before.
  let asked = 0;
  Forecast.spendingCycle = function (...args) {
    if (/sameActiveQuestion/.test(new Error().stack)) { asked++; throw new Error('invented'); }
    return cycle.apply(this, args);
  };
  assert.equal(publish(failed, data, 15), 1);
  assert.ok(asked > 0, 'the comparison was reached');
  Forecast.spendingCycle = cycle;
}

const figures = data => {
  const view = own(data.plan, Forecast.budgetAsOf(data), Forecast.budgetRecommendInputs(data)).payPeriodViews.find(row => row.role === 'active');
  return [view.stackSummary.surplus.amount, view.budgetProgress.household.actual];
};
let known = 0, withheld = 0;
function listsMoveNothing(data) {
  const plain = figures(data), start = cycle(data.plan, data.meta.asOf).start, end = Forecast.addDays(start, -1);
  const before = { start: cycle(data.plan, end).start, end };
  if (Number.isFinite(plain[0])) known++; else withheld++;
  // The same reading has the same waits, whatever lists are added to it or taken from it.
  const { cardWaits, waitsOver, unsavedEnds, waitingPaymentFigures } = data.liveOverlay.closedPeriods || {};
  const waits = Object.fromEntries(Object.entries({ cardWaits, waitsOver, unsavedEnds, waitingPaymentFigures }).filter(([, list]) => list));
  for (const lists of [undefined, { missing: { end, refs: ['invented'] },
    readings: [{ ...before, asOf: end, amount: 12.34, budget: 5 }], reviews: [{ ...before, originalReadAt: 'x', rows: [] }],
    reads: [{ ...before, list: [{ asOf: start, at: 'x', unnamed: 700, rows: [['groceries', 99900]] }] }] }]) {
    const copy = structuredClone(data);
    copy.liveOverlay.closedPeriods = lists || Object.keys(waits).length ? { ...waits, ...lists } : undefined;
    copy.liveOverlay.fetchedAt = '2099-01-01T00:00:00.000Z';
    assert.deepEqual(figures(copy), plain);
  }
}

(async () => {
  await driver.ready;
  heldPictures();
  const at = (day, hour) => G.at(H.day(day), hour);
  const refresh = async (session, day, hour, rows, synced) => {
    count = 0;
    const got = await session.refresh(H.canonical(), H.iso(at(day, hour)), H.snapshot(rows, at(day, synced)), 'ok', false);
    for (let i = 0; i < 200; i++) await new Promise(resolve => setImmediate(resolve)); // what is asked once the page has its figures
    return { count, data: got.data, unchanged: got.logs.some(line => /"live-refresh-stages"/.test(line) && /"normalizeMs":null/.test(line)) };
  };
  const rows = G.generate(1, { mode: 'clean', buys: 1 }).events.flatMap(event => event.rows);
  // The first reading of a process loads modules, which reads as a changed program.
  await refresh(driver.session(), '2026-10-27', 11.1, rows, 11);
  const session = driver.session();
  await refresh(session, '2026-10-27', 11.2, rows, 11);
  await refresh(session, '2026-10-27', 11.4, rows, 11);
  const same = await refresh(session, '2026-10-27', 11.6, rows, 11);
  assert.deepEqual([same.unchanged, same.count], [true, 0], 'a refresh with nothing new makes no recommendation');
  for (const [seed, day] of [[1, '2026-10-16'], [2, '2026-10-24'], [3, '2026-10-30'], [4, '2026-11-08']]) {
    const mess = G.generate(seed, { mode: 'mess', buys: 1 }).events.flatMap(event => event.rows);
    const { data } = await refresh(driver.session(), day, 14, mess, 13.8);
    listsMoveNothing(data);
    const hold = structuredClone(data);
    hold.liveOverlay.scopedCardRefresh = true;
    hold.liveOverlay.operatingPlan = 'unavailable';
    listsMoveNothing(hold);
  }
  assert.ok(known >= 3 && withheld >= 3, `${known} readings with a Surplus, ${withheld} without`);
  driver.close();
  console.log('  PASS  A refresh with nothing new asks Forecast nothing, and every change, doubt or failure asks it as before');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
