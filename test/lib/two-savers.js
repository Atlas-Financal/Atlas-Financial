'use strict';
/* One bare invented household for what a finished pay period is saved with (#2781): pay 2,000 on the first day of each period and nothing else,
 * no Budget, bills or minimums. Two servers read the same bank through the real refresh; one saves after each refresh, the other by its timer
 * only. Each has its own archive (test/lib/refresh-household). Periods Dec 4 to 17, Dec 18 to 31, Jan 1 to 14. */
process.env.REFRESH_HOUSEHOLD_START = '2026-12-04';
const path = require('node:path');
const { H, at, rowsFor } = require('./refresh-household/scenario');
const { addDays } = require('../../public/forecast');

const identity = { schema: H.identity.schema, billPaymentPayees: [], rules: [{ eventId: 'payroll', payeePattern: 'Invented Employer', atlasAccountId: 'chequing-a', direction: 'credit' }] };
const driver = require('./refresh-household/driver')(path.join(__dirname, '..', '..'), { identity });
driver.setMap(H.accountMap);
const PERIODS = [['2026-12-04', '2026-12-17'], ['2026-12-18', '2026-12-31'], ['2027-01-01', '2027-01-14']].map(([start, end]) => ({ start, end }));
// The periods the timer can meet; the results are of the first three.
const ENDED = [...PERIODS, { start: '2027-01-15', end: '2027-01-28' }, { start: '2027-01-29', end: '2027-02-11' }, { start: '2027-02-12', end: '2027-02-25' }];
const DEC = PERIODS[1], JAN = PERIODS[2];
const canonical = () => {
  const data = H.canonical(), plan = data.plan;
  plan.income = [{ ...plan.income[0], amount: 2000 }];
  for (const category of plan.budget.categories) category.plannedPayday = 0;
  Object.assign(plan, { bills: [], obligations: [] });
  return data;
};
const row = (acct, date, dollars, more = {}) => ({ acct, date, cents: Math.round(dollars * 100), from: at(date, 8), ...more });
const PAY = ['2026-12-04', '2026-12-18', '2027-01-01', '2027-01-15', '2027-01-29', '2027-02-12'].map(date => row('chequing-a', date, -2000, { cat: 'Payroll', payee: 'Invented Employer', from: at(date, 0) }));
const saved = session => PERIODS.map(period => {
  const record = session.rows.map(item => JSON.parse(item.record).content).filter(item => item.kind === 'closing' && item.period.start === period.start).at(-1);
  return record ? { amount: record.publication.closeStackSurplus?.amount ?? null, final: record.closingState === 'complete-at-capture' } : null;
});

/* Plays `rows` over `days`. Each day the household's page is refreshed at noon (`visits`: which days; the timer's server too), and just after midnight the
 * timer tries the period that ended last. Returns for both savers what December and January are saved with, the day December was first saved,
 * the page's own December figure per day, what the timer's log said, and the notes of both logs per day. `restart`: days on which both servers start anew.
 * `accounts`: accounts that stopped delivering; `dropped`: their rows are no longer listed.
 * `feedless`: accounts without any sync field. `forget`: days on which the kept picture is lost. `unsaved`: no save before that day, so the archive is empty until then. `mode`: how the bank answers the refresh of a day (test/lib/refresh-household/driver.js). */
async function play(rows, { days, visits = () => true, timerVisits = visits, restart = [], synced, accounts, dropped = false, feedless = [], forget = [], mode = () => 'ok', unsaved } = {}) {
  const all = rowsFor({ rows: () => [...PAY, ...rows], drop: () => true }), books = [{ rows: [], picture: null }, { rows: [], picture: null }], [refreshed, timed] = books.map(shared => driver.session(shared));
  const step = (date, hour) => {
    const now = at(date, hour), bank = H.snapshot(all, synced ? Math.min(now - 60000, synced(date, hour)) : now - 60000);
    // Accounts with a last sync of their own: { account: time }, and what they have shown until then.
    for (const [acct, last] of Object.entries(accounts?.(date, hour) || {})) {
      const id = H.ACCT[acct], old = H.snapshot(all, last), own = bank.accounts.findIndex(row => row.id === id);
      bank.accounts[own] = old.accounts.find(row => row.id === id);
      bank.transactions = [...bank.transactions.filter(row => row.plaid_account_id !== id), ...(dropped ? [] : old.transactions.filter(row => row.plaid_account_id === id))];
    }
    for (const acct of feedless) for (const key of ['last_fetch', 'last_import', 'plaid_last_successful_update', 'updated_at']) delete bank.accounts.find(row => row.id === H.ACCT[acct])[key];
    return [canonical(), H.iso(now), bank];
  };
  const page = {}, first = {}, said = {}, notes = { refresh: {}, timer: {} };
  const note = (saver, session, date) => { if (!first[saver] && saved(session)[1]?.final) first[saver] = date; };
  for (const date of days) {
    if (forget.includes(date)) for (const shared of books) shared.picture = null;
    if (restart.includes(date)) { refreshed.restart(); timed.restart(); }
    const ended = ENDED.filter(period => period.end < date).at(-1);
    if (ended && !(date < unsaved)) { said[date] = await timed.timed(...step(date, 0.1), ended); notes.timer[date] = timed.notes.at(-1); }
    note('timer', timed, date);
    if (timerVisits(date)) await timed.refresh(...step(date, 12), mode(date), false);
    if (visits(date)) {
      const { data, cap } = await refreshed.refresh(...step(date, 12), mode(date), !(date < unsaved));
      notes.refresh[date] = cap.at(-1)?.note || null;
      page[date] = driver.advise(data).payPeriodViews.find(view => view.start === DEC.start)?.stackSummary?.surplus?.amount ?? null;
    }
    note('refresh', refreshed, date);
  }
  return { refresh: saved(refreshed), timer: saved(timed), first, page, said, notes, servers: { refresh: refreshed, timer: timed } };
}
const span = (from, to) => { const out = []; for (let day = from; day <= to; day = addDays(day, 1)) out.push(day); return out; };
// A first throwaway reading loads the engine.
const ready = async () => { await driver.ready; await driver.session().refresh(canonical(), H.iso(at('2026-12-05', 9)), H.snapshot(rowsFor({ rows: () => PAY, drop: () => true }), at('2026-12-05', 8)), 'ok', false); };
// The household and its bank at one moment, for a test that leads its own server.
const step = (rows, date, hour) => { const now = at(date, hour); return [canonical(), H.iso(now), H.snapshot(rowsFor({ rows: () => [...PAY, ...rows], drop: () => true }), now - 60000)]; };
module.exports = { session: shared => driver.session(shared), step, H, at, row, play, span, ready, close: () => driver.close(), DEC, JAN, addDays };
