'use strict';
/* In a saved pay period the Bills head counts as paid exactly the bills with a check (owner, January 1, 2027), as while the period runs.
 * It also counted a bill settled on its due date by a standing rule, whose payment nobody saw: its own row says "Due".
 * Through the real refresh, the real save and the real page, in an invented household (test/lib/refresh-household), Sep 18 to Oct 1. By hand:
 *   insurance 95, seen paid on a card                check
 *   hydro 110, paid by a row that names it           check
 *   gym 45, settled by its schedule, never seen      Due
 *   club 30, not paid                                Due
 *   paid 95 + 110 = 205, of 205 + 45 + 30 = 280, before the save and after it
 *   Surplus: pay 2,400 and 700, less bills 280, card minimums 82 and groceries 820 = 1,918, before the save and after it
 * `node test/test-saved-bills-paid-with-check.js` */
const { test, before, after } = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity: house } = require('./lib/refresh-household/scenario');
const identity = structuredClone(house);
identity.rules = identity.rules.filter(rule => rule.eventId !== 'gym').concat({ eventId: 'gym', settlesWhen: 'schedule-trust-on-due' });
identity.rules.find(rule => rule.eventId === 'insurance').atlasAccountId = 'travelvisa';
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');
driver.setMap(H.accountMap);
const P = '2026-09-18';
const canonical = () => {
  const data = H.canonical(), bill = id => data.plan.bills.find(row => row.id === id);
  bill('insurance').payingAccount = 'travelvisa';
  data.plan.bills.push({ ...bill('gym'), id: 'club', label: 'Invented Book Club', payee: 'Invented Book Club', day: 25, amount: 30, firstDue: '2026-09-25' });
  return data;
};
const gone = ['Invented Gym Club', 'Invented Insurance Ltd'];
const ROWS = rowsFor({ drop: event => event.rows.some(row => gone.includes(row.payee) && row.date >= '2026-09-01'), rows: () => [
  { acct: 'chequing-b', date: '2026-09-25', cents: 82000, from: at('2026-09-25', 8) },
  { acct: 'travelvisa', date: '2026-10-01', cents: 9500, cat: 'Insurance', payee: 'Invented Insurance Ltd', notes: 'bill paid: Invented Insurance Ltd', from: at('2026-10-01', 8) }] });
const refresh = async (session, date, hour, save = false) => (await session.refresh(canonical(), H.iso(at(date, hour)), H.snapshot(ROWS, at(date, hour) - 60000), 'ok', save));
before(async () => { await driver.ready; await refresh(driver.session(), '2026-10-01', 9); }); // a process's first refresh has no bank reading
after(() => driver.close());

async function shown(data) {
  const page = await loadStackPage({ data, periods: [] });
  page.selectPeriod(P);
  const view = page.context().recommendation.payPeriodViews.find(item => item.start === P);
  const card = page.blockHtml('cards').match(/<details\b[^>]*data-stack-card="bills"[\s\S]*?<\/details>/)[0];
  const rows = [...card.matchAll(/<li\b[^>]*>[\s\S]*?<\/li>/g)].map(match => stripMarkup(match[0]).replace(/\s+/g, ' ').trim());
  return { saved: !!view.capturedClose, head: stripMarkup(card.split('</summary>')[0]).match(/\$[\d.,]+ \/ \$[\d.,]+/)?.[0],
    checked: rows.filter(text => text.includes('✓')).map(text => text.match(/Hydro|Insurance|Gym|Book/)[0]).sort(), due: rows.filter(text => /Due/.test(text)).length,
    surplus: view.stackSummary.surplus.amount };
}

test('the head of a saved period counts the bills with a check, as before the save', async () => {
  const session = driver.session();
  for (const [date, hour, save] of [['2026-10-01', 20], ['2026-10-05', 12, true]]) {
    const read = await refresh(session, date, hour, save), x = await shown(read.data);
    assert.deepEqual(x, { saved: !!save, head: '$205 / $280', checked: ['Hydro', 'Insurance'], due: 2, surplus: 1918 }, date + ' ' + JSON.stringify(read.cap));
  }
});
