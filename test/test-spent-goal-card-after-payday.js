'use strict';
/* #2515: the Savings card of a goal whose day is over says Completed after payday too (owner, 2027-01-01), with the same Goal and Spent as its sheet.
 * Invented household, pay period Dec 18 to 31. The trip of Dec 30 costs 300 and is paid from Savings on Dec 21, with its tag. By hand:
 * 300 spent of 300 on its card on Dec 29, on Jan 2 and on Jan 16. The card said that until payday and printed a dash from Jan 1 on.
 * It is Completed whether or not it was wholly spent. A goal still open prints what it did before. Real refresh, real save, real page.
 * `node test/test-spent-goal-card-after-payday.js` */
process.env.REFRESH_HOUSEHOLD_START = '2026-12-18';
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.resolve(__dirname, '..'), { identity });
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');

function household(due, goalOf = 300) {
  const map = structuredClone(H.accountMap), model = H.canonical(), day = { trip: due, gifts: '2027-03-10' };
  for (const link of map.savingsLinks.links) link.occurrenceDate = day[link.goalRef.id];
  for (const goal of model.plan.commitments) Object.assign(goal, { date: day[goal.id], sinkingFund: true, ...(goal.id === 'trip' ? { amount: goalOf } : {}) });
  driver.setMap(map);
  return model;
}
async function seen(due, spent, days, goalOf) {
  const model = household(due, goalOf), session = driver.session(), out = {};
  const rows = rowsFor({ rows: () => [{ id: 9103, acct: 'savings', date: '2026-12-21', cents: Math.round(spent * 100), cat: 'Travel', payee: 'Invented airline', tag: 801, from: at('2026-12-21', 8) }] });
  for (const day of ['2026-12-28', ...days]) {
    const now = at(day, 12), { data } = await session.refresh(structuredClone(model), H.iso(now), H.snapshot(rows, now - 600000), 'ok', true);
    if (day === '2026-12-28') continue; // the first reading after a start
    for (const innerWidth of [390, 1280]) {
      const page = await loadStackPage({ data, globals: { innerWidth } });
      page.selectPeriod(page.context().recommendation.payPeriodViews.find(view => view.timelineRole === 'current').start);
      const card = page.blockHtml('cards').match(/<li[^>]*data-stack-sheet="savings:commitment:trip"[\s\S]*?<\/li>/)[0];
      const sheet = stripMarkup(page.sandbox.StackSheet.html(page.context(), 'savings:commitment:trip'));
      const said = [stripMarkup(card).replace(/\s+/g, ' ').replace('Invented trip ', '').trim(), /Goal (\S+)/.exec(sheet)[1], /Spent (\S+)/.exec(sheet)[1]];
      if (out[day]) assert.deepEqual(said, out[day], day + ': phone and computer print the same');
      out[day] = said;
    }
  }
  return out;
}

(async () => {
  await driver.ready;
  const days = ['2026-12-29', '2027-01-02', '2027-01-16'], before = ['Dec 30, 2026 Spent $300 spent of $300', '$300', '$300'], after = ['✓ Completed $300 spent of $300', '$300', '$300'];
  assert.deepEqual(await seen('2026-12-30', 300, days), { [days[0]]: before, [days[1]]: after, [days[2]]: after }, 'its day is over, wholly spent');
  assert.deepEqual((await seen('2026-12-30', 320.5, ['2027-01-02']))['2027-01-02'], ['✓ Completed $320.50 spent of $300', '$300', '$320.50'], 'more than its Goal');
  // The Goal has its cents, as on the sheet and on the card before payday, and none when there are none: 300.50, 299.99, 300 (above).
  for (const [amount, text] of [[300.5, '$300.50'], [299.99, '$299.99']]) {
    assert.deepEqual(await seen('2026-12-30', amount, days.slice(0, 2), amount),
      { [days[0]]: ['Dec 30, 2026 Spent ' + text + ' spent of ' + text, text, text], [days[1]]: ['✓ Completed ' + text + ' spent of ' + text, text, text] }, 'a Goal of ' + text);
  }
  // Its day is over and it is not wholly spent: Completed, 120 of 300. Its day is still to come: as before.
  assert.deepEqual((await seen('2026-12-30', 120, ['2027-01-02']))['2027-01-02'], ['✓ Completed $120 spent of $300', '$300', '$120'], 'not wholly spent');
  assert.deepEqual((await seen('2027-02-20', 300, ['2027-01-02']))['2027-01-02'], ['Feb 20, 2027 Spent $300 spent of $300', '$300', '$300'], 'still open, wholly spent');
  assert.deepEqual((await seen('2027-02-20', 120, ['2027-01-02']))['2027-01-02'], ['Feb 20, 2027 ✓ Funded $120 spent of $300', '$300', '$120'], 'still open');
  console.log('11 readings on phone and computer passed');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => driver.close());
