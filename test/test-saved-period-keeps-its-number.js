'use strict';
/* A saved pay period keeps the number it was saved with (#2718). Only a new or changed row of it corrects it on the page, and then all of it
 * together; a new version of the app alone changes nothing. The saved record is never rewritten. Through the real refresh, both savers and
 * restarts, in an invented household (test/lib/refresh-household).
 * By hand, the period Sep 18 to Oct 1: pay 3,100, bills 250, minimums 82, groceries 820. 3,100 - 250 - 82 - 820 = 1,948. A purchase of 150 on
 * a card was repaid from Bills with 150: 1,798, and the Budget is 820 + 150 = 970. When the shop gives the 150 back the purchase is
 * nothing, but the 150 has left Bills for the card: still 1,798, with a Budget of 820. Corrected by its Budget alone it would say 1,948.
 *   80 more in groceries, seen after the close: 1,718, and 80 more in the Budget. The card's own line says 150 throughout: that is what was sent.
 * `node test/test-saved-period-keeps-its-number.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
const Forecast = require('../public/forecast'), Cards = require('../public/forecast-card-period');
driver.setMap(H.accountMap);

const P = '2026-09-18', END = '2026-10-01';
const card = (id, date, cents, more) => ({ id, acct: 'travelvisa', date, cents, cat: 'Household', payee: 'Invented Store', from: at(date, 8), ...more });
const world = (cat, back, ...more) => rowsFor({ rows: () => [{ acct: 'chequing-b', date: '2026-09-25', cents: 82000, from: at('2026-09-25', 8) },
  card(9101, '2026-09-20', 15000, { cat }), card(9104, '2026-09-28', -15000, { cat, ...back }), ...more,
  { id: 9102, acct: 'chequing-a', date: '2026-09-22', cents: 15000, cat: 'Transfer', payee: 'TV123 TFR-TO C/C', notes: 'card payment: Travel Visa', from: at('2026-09-22', 8) },
  { id: 9103, acct: 'travelvisa', date: '2026-09-22', cents: -15000, cat: 'Transfer', payee: 'PAYMENT - THANK YOU', from: at('2026-09-22', 8) }] });
const more = day => ({ id: 9201, acct: 'chequing-b', date: END, cents: 8000, from: at(day, 8) });

// A hypothetical next version misclassifies the existing card purchase as
// not part of Budget, lifting the calculated period by 150. This is a
// coherent version-only change to the historical read, not a claim about
// any particular production rule. The raw bank rows do not change.
const ours = Forecast.cardActivityForDisplay;
function nextVersion(on) {
  Object.defineProperty(Forecast, 'cardActivityForDisplay', { configurable: true, enumerable: true, value: !on ? ours : (data, advice) => {
    const activity = ours(data, advice), whole = activity?.previousBudget?.whole;
    const original = activity?.previousBudget?.start === P && data.liveOverlay.currentPeriodActuals.transactions
      .find(tx => tx.date === '2026-09-20' && tx.amount === 150);
    const oldCredit = activity?.previousBudget?.start === P && data.liveOverlay.currentPeriodActuals.transactions
      .find(tx => tx.date === '2026-09-28' && tx.amount === -150 && tx.categoryLabel === 'Transfer' && tx.atlasAccountId === 'chequing-b');
    if (whole && oldCredit) {
      const grocery = whole.rows.find(one => one.id === 'groceries');
      grocery.spent -= 150; grocery.entries.push({ id: oldCredit.id, amount: -150 });
      if (whole.formula) { whole.formula.total += 15000; whole.formula.household -= 15000; }
      return activity;
    }
    const row = whole?.rows.find(one => one.entries.some(entry => entry.id === original?.id));
    if (!row || !original) return activity;
    row.spent -= original.amount;
    row.entries = row.entries.filter(entry => entry.id !== original.id);
    if (whole.formula) { whole.formula.total += 15000; whole.formula.household -= 15000; }
    for (const entry of whole.credit.rows) if (entry[0] === 'travelvisa') entry[2] = 0;
    return activity;
  } });
}
const noReturn = { from: at('2026-12-31', 8) };
const oldCredit = { id: 9191, acct: 'chequing-b', date: '2026-09-28', cents: -15000,
  cat: 'Transfer', payee: 'Invented own move', from: at('2026-09-28', 8) };

// Reads: [date, hour, what]: 'restart', 'next' (a restart on the next version), 'nosave' or 'timer' (the timed save, with a reading of its own), 'unsynced' (what the bank said a day before).
const SAVED = { refresh: [['2026-10-02', 7.5], ['2026-10-03', 12]], timer: [['2026-10-02', 7.5, 'nosave'], ['2026-10-02', 8, 'timer'], ['2026-10-03', 12]] };
async function play(rows, saver, reads) {
  const shared = { rows: [], picture: null }, session = driver.session(shared), out = [];
  const record = () => JSON.stringify(shared.rows.map(row => row.record).filter(text => JSON.parse(text).content.kind === 'closing' && JSON.parse(text).content.period.start === P));
  nextVersion(false);
  let saved = null; out.waterfall = [];
  for (const [date, hour, what] of [['2026-10-01', 20, 'nosave'], ...SAVED[saver], ...reads]) {
    const now = H.iso(at(date, hour)), bank = H.snapshot(rows, at(date, hour - (what === 'unsynced' ? 24 : 0)) - 600000);
    if (what === 'timer') { assert.equal(await session.timed(H.canonical(), now, bank, { start: P, end: END }), 'appended'); continue; }
    if (what === 'next') nextVersion(true);
    if (what === 'restart' || what === 'next') session.restart();
    const { data } = await session.refresh(H.canonical(), now, bank, 'ok', what !== 'nosave');
    const advice = driver.advise(data), view = advice.payPeriodViews.find(row => row.start === P);
    if (!view?.capturedClose) continue;
    saved ??= record();
    assert.equal(record(), saved, date + ': one saved record, never touched');
    const line = Cards.creditDisplayView(view).stackSummary.credit.lines.find(row => row.id === 'travelvisa').creditRow;
    out.push([date, view.stackSummary.surplus.amount, view.budgetHold, line.total]);
    out.waterfall.push([date, view.stackSummary.surplusCredit?.amount]);
    out.fuel = view.householdBudget.find(row => row.id === 'fuel').spent;
  }
  nextVersion(false);
  return out;
}
const DAYS = [['2026-10-05', 12], ['2026-10-06', 12], ['2026-10-07', 12, 'restart'], ['2026-10-16', 12], ['2026-11-01', 12]];
const onNext = DAYS.map((read, i) => (i ? read : [...read, 'next']));
// From `day` on the second hand figures, before it the first.
const same = (rows, first, day, then) => { assert.ok(rows.length > 5); for (const [date, ...figures] of rows) assert.deepEqual(figures, date < day ? first : then, date); };

const tests = {};
for (const saver of ['refresh', 'timer']) Object.assign(tests, {
  async [`saved by the ${saver}: a new version alone changes nothing`]() {
    const figures = [1798, 970, 150];
    same(await play(world('Household', noReturn), saver, onNext), figures, '', figures);
  },
  async [`saved by the ${saver}: a new rule starts counting an unchanged credit`]() {
    const figures = [1798, 970, 150];
    same(await play(world('Household', noReturn, oldCredit), saver, onNext), figures, '', figures);
  },
  async [`saved by the ${saver}: a purchase that comes in with the new version corrects the period, the new rule does not`]() {
    same(await play(world('Household', noReturn, more('2026-10-05')), saver, onNext), [1798, 970, 150], '2026-10-05', [1718, 1050, 150]);
  },
  async [`saved by the ${saver}: a return that comes in late corrects everything, once`]() {
    same(await play(world('Household', { from: at('2026-10-05', 8) }), saver, DAYS), [1798, 970, 150], '2026-10-05', [1798, 820, 150]);
  },
  async [`saved by the ${saver}: equal return and purchase arrive together`]() {
    const rows = await play(world('Household', { from: at('2026-10-05', 8) }, { ...more('2026-10-05'), cents: 15000 }), saver, DAYS);
    same(rows, [1798, 970, 150], '2026-10-05', [1648, 970, 150]);
    for (const [date, credit] of rows.waterfall) assert.equal(credit, date < '2026-10-05' ? 82 : 232, date + ': every waterfall deduction closes');
  },
  async [`saved by the ${saver}: a return and a purchase that come in late, on different days`]() {
    const rows = await play(world('Household', { from: at('2026-10-05', 8) }, more('2026-10-06')), saver, DAYS);
    for (const [date, ...figures] of rows) assert.deepEqual(figures, date < '2026-10-05' ? [1798, 970, 150] : date < '2026-10-06' ? [1798, 820, 150] : [1718, 900, 150], date);
  },
});
Object.assign(tests, {
  async 'a new version after a stale reading changes no saved figure'() {
    const reads = [['2026-10-04', 12, 'unsynced'], ...onNext];
    same(await play(world('Household', noReturn), 'timer', reads), [1798, 970, 150], '', [1798, 970, 150]);
  },
  async 'a purchase moved to another category, first seen in a picture newer than its list'() {
    const row = { id: 9201, acct: 'chequing-b', date: END, cents: 8000 }, moved = at('2026-10-06', 8);
    const rows = await play(world('Household', {}, { ...row, cat: 'Fuel', from: at(END, 8), until: moved }, { ...row, from: moved }), 'refresh',
      [['2026-10-05', 12], ['2026-10-07', 12, 'unsynced'], ['2026-10-08', 12, 'restart'], ['2026-10-09', 12], ['2026-10-10', 12]]);
    same(rows, [1718, 900, 150], '', [1718, 900, 150]);
    assert.equal(rows.fuel, 0, 'it is groceries now');
  },
  async 'a return that is known before the save stays in it'() {
    same(await play(world('Household'), 'refresh', DAYS), [1798, 820, 150], '', [1798, 820, 150]);
  },
});

(async () => {
  await driver.ready;
  let failures = 0, run = 0;
  for (const [name, test] of Object.entries(tests)) {
    if (process.argv[2] && !name.includes(process.argv[2])) continue;
    run++;
    try { await test(); console.log('PASS  ' + name); } catch (error) { failures++; console.log('FAIL  ' + name + '\n' + String(error.message).split('\n').slice(0, 24).join('\n')); }
  }
  assert.ok(run, 'a test by that name');
  console.log(failures ? `${failures} of ${run} FAILED` : `All ${run} passed`);
  process.exitCode = failures ? 1 : 0;
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => driver.close());
