'use strict';
/* #2722: one planned bill that is charged in two parts on two days, each part under its own Lunch Money recurring item. The rule is
 * the committed one of the household's phone bill (its item ids are only names here); shops, amounts and days are invented.
 * Both parts are the bill, at what was charged; one part alone leaves the rest of the plan held; an unlinked charge of the same
 * company is spending. Read from the page while the period runs, from the page after it, and from the closes that the refresh
 * and the timer save. By hand: 2,000 pay - 320 groceries = 1,680 before the bill; planned bill 100, parts 70 and 25, so
 * 1,680 - 95 = 1,585 with both parts and 1,680 - 100 = 1,580 while one is missing. `node test/test-bill-two-parts-two-items.js` */
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadStackPage } = require('./lib/budget-page-harness');
const { accountMap: fixtures, canonical: fixturePlan, day, dstr, D, snapshot } = require('./lib/refresh-household/house');
const committed = require('../docs/connectivity/transaction-identity.json').rules
  .filter(rule => rule.eventId === 'bell' && rule.atlasAccountId === 'chequing-a');

const BILLS = 'chequing-a', COMPANY = 'Bell Mobility', PLAN = 100, BIG = 70, SMALL = 25;
const [BIG_ITEM, SMALL_ITEM] = committed[0].lunchMoneyRecurringIds || ['9900201', '9900202'];
const START = '2027-01-15', END = '2027-01-28', DUE = '2027-01-15', NEXT = '2027-01-29';
const rules = [{ eventId: 'payroll', direction: 'credit', atlasAccountId: BILLS, payeePattern: 'Invented Employer' }, ...committed];
const root = path.join(__dirname, '..');
const gitEnvironment = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)$/.test(key)));
const driver = require('./lib/refresh-household/driver')(root, {
  identity: { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [], rules } });
Object.assign(process.env, gitEnvironment);
const cash = [BILLS, 'chequing-b', 'savings'], ids = [...cash, 'travelvisa'];
driver.setMap({ schema: fixtures.schema, provider: fixtures.provider, scope: fixtures.scope,
  mappings: fixtures.mappings.filter(row => ids.includes(row.canonical.id)).map(row => ({ ...row,
    atlasRole: cash.includes(row.canonical.id) ? 'household-cash' : 'revolving-credit' })) });

const shifted = (date, days) => dstr(day(date) + days);
const time = (date, hour) => day(date) * D + (hour + 8) * 3600000;
const row = (date, acct, amount, cat, payee, fields = {}) => ({ date, acct, cents: Math.round(amount * 100), cat, payee, from: time(date, 0), ...fields });
const charge = (date, amount, item, fields = {}) => row(date, BILLS, amount, 'Misc', COMPANY, { oname: 'BELL MOBILITY', raw: item ? { recurring_id: item } : {}, ...fields });
const big = (date, fields) => charge(date, BIG, BIG_ITEM, fields), small = (date, fields) => charge(date, SMALL, SMALL_ITEM, fields);
// The two months before, in two parts, as the household's bank does it.
const PAST = [big('2026-11-17'), small('2026-11-26'), big('2026-12-17'), small('2026-12-26')];

const canonical = () => {
  const start = '2026-11-06';
  return { meta: { asOf: start, title: 'Invented household' }, accounts: [], revolvingExtra: [],
    debts: fixturePlan().debts.filter(debt => ids.includes(debt.id)).map(debt => ({ ...debt, evidenceDate: start })),
    plan: { opening: { asOf: start, representedEvents: [] }, windowDays: 60, defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
      startingCash: { breakdown: cash.map(id => ({ id, label: 'Invented ' + id, value: id === BILLS ? 6000 : 1500, evidenceDate: start, confidence: 'confirmed' })) },
      income: [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: start, amount: 2000, confidence: 'confirmed' }],
      bills: [{ id: 'bell', label: 'Invented phone', day: 15, frequency: 'monthly', amount: PLAN, payingAccount: BILLS, confidence: 'estimated', budgetCategory: 'telecom' }],
      obligations: [], commitments: [], groups: [], funding: { options: [] },
      cardPurchaseCoverage: { rule: 'aggregate-per-card-per-pay-period', payDownOnly: [],
        opening: { asOf: start, confirmed: true, currency: 'cad', fundingAccountId: BILLS, purchases: [] } },
      budget: { categories: [
        { id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 320, confidence: 'confirmed', from: ['Groceries'] }] } } };
};
async function page(data, start) {
  const shown = await loadStackPage({ data, build: 'invented-release-build' });
  assert.equal(shown.status(), 'rendered');
  assert.equal(shown.selectPeriod(start), start);
  const view = shown.context().recommendation.payPeriodViews.find(period => period.start === start);
  const bill = view.bills.find(entry => entry.id === 'bell');
  return [view.stackSummary?.surplus?.amount ?? null, bill?.actual ?? 0, bill?.remaining ?? 0];
}
const saved = (session, start) => session.rows.map(record => JSON.parse(record.record).content)
  .findLast(content => content.kind === 'closing' && content.period.start === start)?.publication.closeStackSurplus?.amount ?? null;

async function play(charges, close) {
  const rows = ['2026-12-18', '2027-01-01', START, NEXT, '2027-02-12'].flatMap(date => [row(date, BILLS, -2000, 'Payroll', 'Invented Employer'),
    row(shifted(date, 1), 'chequing-b', 320, 'Groceries', 'Invented Market')]).concat(PAST, charges).map((entry, i) => ({ id: 880100 + i, ...entry }));
  const feed = (date, hour) => [canonical(), new Date(time(date, hour)).toISOString(), snapshot(rows, time(date, hour) - 600000)];
  const refresh = driver.session(), timer = driver.session();
  for (const session of [refresh, timer]) await session.refresh(...feed(START, 11), 'ok', false);
  const middle = await page((await refresh.refresh(...feed('2027-01-20', 12), 'ok', false)).data, START);
  const running = await page((await refresh.refresh(...feed(END, 12), 'ok', false)).data, START);
  await timer.refresh(...feed(END, 12), 'ok', false);
  const finishedData = (await refresh.refresh(...feed(close, 12))).data;
  const finished = await page(finishedData, START), next = await page(finishedData, NEXT);
  await timer.refresh(...feed(close, 12), 'ok', false);
  await timer.timed(...feed(close, 13), { start: START, end: END });
  return { middle, running, finished, refresh: saved(refresh, START), timer: saved(timer, START), next: next[0] };
}

const both = 1585, held = 1580, PAID = [both, 95, 0], NEW = 1680;
const all = (reading, amount = reading[0]) => ({ running: reading, finished: reading, refresh: amount, timer: amount, next: NEW });
const cases = [
  ['the large part first, the small one nine days later', [big('2027-01-17'), small('2027-01-26')], { middle: [held, 70, 30], ...all(PAID) }],
  ['the small part first', [small('2027-01-17'), big('2027-01-26')], { middle: [held, 25, 75], ...all(PAID) }],
  ['both parts on one day', [big('2027-01-17'), small('2027-01-17')], { middle: PAID, ...all(PAID) }],
  ['only the large part', [big('2027-01-17')], { middle: [held, 70, 30], ...all([held, 70, 30]) }],
  ['only the small part', [small('2027-01-17')], { middle: [held, 25, 75], ...all([held, 25, 75]) }],
  ['no part', [], { middle: [held, 0, 100], ...all([held, 0, 100]) }],
  ['the small part three days after the period', [big('2027-01-17'), small('2027-01-31')],
    { middle: [held, 70, 30], ...all([both, 70, 25], both), running: [held, 70, 30] }, '2027-01-31'],
  ['the small part still pending on the last day, posted the next', [big('2027-01-17'),
    small('2027-01-28', { pending: true, until: time(NEXT, 0), plaid: 'invented-hold' }), small('2027-01-28', { from: time(NEXT, 0), plaid: 'invented-post', pplaid: 'invented-hold' })],
    { middle: [held, 70, 30], ...all(PAID) }],
  ['another charge of the same company without a link', [big('2027-01-17'), small('2027-01-26'), charge('2027-01-19', 40)],
    { middle: [held - 40, 70, 30], ...all([both - 40, 95, 0]) }],
  ['that charge on the day of the large part', [big('2027-01-17'), small('2027-01-26'), charge('2027-01-17', 40)],
    { middle: [held - 40, 70, 30], ...all([both - 40, 95, 0]) }],
  ['both parts dearer than planned', [charge('2027-01-17', 90, BIG_ITEM), charge('2027-01-26', 30, SMALL_ITEM)],
    { middle: [held, 90, 10], ...all([1560, 120, 0]) }],
  // Money the company gives back is no payment and, until somebody sorts it, no income either: the page stays 25 low, never high.
  ['the company refunds the small part', [big('2027-01-17'), small('2027-01-24'), charge('2027-01-27', -SMALL)], { middle: [held, 70, 30], ...all(PAID) }],
  // A bank return is only undone where one earlier debit has its amount (returnedBillPairs). This part costs the same every month, so
  // the bill still reads paid, as any bill of a constant amount does.
  ['the bank returns the small part', [big('2027-01-17'), small('2027-01-24'), charge('2027-01-27', -SMALL, SMALL_ITEM, { oname: 'RETURNED ITEM NSF' })],
    { middle: [held, 70, 30], ...all(PAID) }],
  ['the large part charged twice under its link: both left the account', [big('2027-01-17'), small('2027-01-26'), big('2027-01-21')],
    { middle: [held, 70, 30], ...all([both - BIG, 165, 0]) }],
  // Lunch Money did not link the second part: it counts as spending and the rest of the plan stays held, so the page is low, never high.
  ['the small part without its link', [big('2027-01-17'), charge('2027-01-26', SMALL)], { middle: [held, 70, 30], ...all([held - SMALL, 70, 30]) }],
];
async function main() {
  await driver.ready;
  assert.equal(committed.length, 1);
  const failures = [], only = process.argv[2];
  for (const [name, charges, expected, close = NEXT] of cases) {
    if (only && !name.includes(only)) continue;
    const got = await play(charges, close);
    console.log(name, JSON.stringify(got));
    try { assert.deepEqual(got, expected); } catch { failures.push(name + ': expected ' + JSON.stringify(expected)); }
  }
  assert.deepEqual(failures, []);
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => driver.close());
