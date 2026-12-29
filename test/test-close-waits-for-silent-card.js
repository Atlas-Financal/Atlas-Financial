'use strict';
// #2492: a card's bank link stood still over the end of a pay period. The period is not saved before the card has answered on a later day.
// Real refresh, both savers (after a refresh, and timed), an archive in memory only. Invented: pay 1,000 a period, Budget 100, groceries of 150
// from the everyday account, 35 on the card on October 15. Period October 9 to 22. By hand 1,000 - 150 - 35 = 815; with the 64 of
// October 20, which the silent card hands over only when it answers, 751.
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.join(__dirname, '..');
require('../scripts/scoped-card-admission');
const identity = { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [],
  rules: [{ eventId: 'payroll', payeePattern: 'Invented Employer', atlasAccountId: 'chequing-a', direction: 'credit' }] };
const driver = require('./lib/refresh-household/driver')(root, { identity });

const START = '2026-09-11', OCT = { start: '2026-10-09', end: '2026-10-22' }, NOV = { start: '2026-10-23', end: '2026-11-05' };
const CASH = { 'chequing-a': 1001, 'chequing-b': 1002, savings: 1003 }, CARDS = { travelvisa: 2001, cashback: 2002 };
const CATEGORIES = { Groceries: 501, Payroll: 507, Transfer: 508, 'Credit Card Payment': 515 };
const mapped = (ids, collection, atlasRole) => Object.entries(ids).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection, id }, atlasRole }));
driver.setMap({ schema: 'atlas-provider-account-map/v1', provider: 'lunchmoney', scope: 'live',
  mappings: [...mapped(CASH, 'cash', 'household-cash'), ...mapped(CARDS, 'debts', 'revolving-credit')] });
const canonical = () => ({ meta: { asOf: START, title: 'Invented household' }, accounts: [], revolvingExtra: [],
  debts: Object.keys(CARDS).map(id => ({ id, label: 'Invented ' + id, structure: 'Revolving', secured: false, balance: 500, pending: 0, rate: 0,
    limit: 8000, statementCloseDay: 14, evidenceDate: START })),
  plan: { opening: { asOf: START, representedEvents: [] }, windowDays: 28, defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
    startingCash: { breakdown: Object.keys(CASH).map(id => ({ id, label: 'Invented ' + id, value: 5000, evidenceDate: START, confidence: 'confirmed' })) },
    income: [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: START, amount: 1000, confidence: 'confirmed' }],
    bills: [], obligations: [], commitments: [], groups: [], funding: { options: [] },
    cardPurchaseCoverage: { rule: 'aggregate-per-card-per-pay-period', payDownOnly: [],
      opening: { asOf: START, confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } },
    budget: { categories: [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 100, confidence: 'confirmed', from: ['Groceries'] }] } } });

// `from`: the first day the bank lists the row; `gone`: the day it no longer does.
const row = (acct, date, amount, more) => ({ acct, date, amount, payee: 'Invented Shop', cat: 'Groceries', ...more });
const EVERY = [...['2026-09-11', '2026-09-25', '2026-10-09', '2026-10-23', '2026-11-06'].map(day => row('chequing-a', day, -1000, { payee: 'Invented Employer', cat: 'Payroll' })),
  ...['2026-09-14', '2026-09-28', '2026-10-12'].map(day => row('chequing-b', day, 150)), row('travelvisa', '2026-10-15', 35)];
const unseen = (from, date = '2026-10-20', amount = 64, acct = 'travelvisa') => row(acct, date, amount, { from });
const at = (day, hour) => new Date(Date.parse(day + 'T00:00:00Z') + (hour + 7) * 3600000);
// `silent`: card -> [last day it answered, first day it answers again]; null: a card with no bank link at all.
function snapshot(rows, day, hour, silent) {
  const now = new Date(at(day, hour) - 600000);
  const seen = rows.map((item, i) => ({ id: 500001 + i, ...item })).filter(item => item.date <= day && !(day >= item.gone) && !(day < item.from));
  const moved = id => seen.filter(item => item.acct === id && !item.pending).reduce((sum, item) => sum + item.amount, 0);
  const account = (id, n, more) => {
    const gap = silent[id], still = gap && day > gap[0] && !(day >= gap[1]), when = (still ? at(gap[0], 12) : now).toISOString();
    return { id: n, name: 'Invented ' + id, display_name: 'Invented ' + id, currency: 'cad', institution_name: 'Invented Bank', balance_last_update: when,
      ...(gap === null ? {} : { last_fetch: when, plaid_last_successful_update: when }), status: 'active', ...more };
  };
  return { tags: [], recurring: [],
    categories: Object.entries(CATEGORIES).map(([name, id]) => ({ id, name, is_income: name === 'Payroll', exclude_from_totals: /Transfer|Payment/.test(name),
      exclude_from_budget: false, archived: false, is_group: false })),
    accounts: [...Object.entries(CASH).map(([id, n]) => account(id, n, { type: 'depository', subtype: 'checking', balance: (5000 - moved(id)).toFixed(2), limit: null })),
      ...Object.entries(CARDS).map(([id, n]) => account(id, n, { type: 'credit', subtype: 'credit card', balance: (500 + moved(id)).toFixed(2), limit: 8000 }))],
    transactions: seen.map(item => ({ id: item.id, date: item.date, amount: item.amount.toFixed(4), currency: 'cad', payee: item.payee, original_name: item.payee,
      notes: item.notes || null, category_id: CATEGORIES[item.cat], plaid_account_id: CASH[item.acct] || CARDS[item.acct], is_pending: item.pending === true,
      group_parent_id: null, status: 'reviewed', tag_ids: [], recurring_id: null,
      plaid_metadata: item.plaid ? { transaction_id: item.plaid, pending_transaction_id: item.replaces || null, pending: item.pending === true } : null })) };
}
const DAYS = ['2026-10-23', '2026-10-24', '2026-10-25', '2026-10-27', '2026-10-28', '2026-11-04', '2026-11-05', '2026-11-06'];
// What each saver stored, and on which day. The page is read once a day, and both servers restart on October 25.
async function play(rows, silent = {}, days = DAYS) {
  const all = [...EVERY, ...rows], step = (day, hour) => [canonical(), at(day, hour).toISOString(), snapshot(all, day, hour, silent)];
  const timer = driver.session(), refresh = driver.session(), page = {}, saved = { timer: {}, refresh: {} };
  const read = (data, period) => driver.advise(data).payPeriodViews.find(view => view.start === period.start)?.stackSummary?.surplus?.amount ?? null;
  const note = (session, who, day) => {
    for (const [name, period] of [['october', OCT], ['november', NOV]]) {
      const closes = session.rows.map(item => JSON.parse(item.record).content).filter(item => item.kind === 'closing' && item.period.start === period.start);
      assert.ok(closes.length < 2, 'saved once');
      if (closes.length) saved[who][name] ||= [day, closes[0].publication.closeStackSurplus?.amount ?? null, closes[0].closingState];
    }
  };
  for (const session of [timer, refresh]) for (const day of ['2026-10-10', '2026-10-16', '2026-10-22']) await session.refresh(...step(day, 12), 'ok', false);
  for (const day of days) {
    await timer.timed(...step(day, 8), day > NOV.end ? NOV : OCT);
    note(timer, 'timer', day);
    await timer.refresh(...step(day, 11), 'ok', false);
    const { data } = await refresh.refresh(...step(day, 12));
    note(refresh, 'refresh', day);
    page[day.slice(5)] = read(data, OCT);
    if (day === '2026-10-25') { timer.restart(); refresh.restart(); }
  }
  return { page, saved };
}
const FINAL = 'complete-at-capture', PAYDAY = ['2026-11-06', 1000, FINAL];
async function both(rows, silent, october, november = PAYDAY, days) {
  const played = await play(rows, silent, days), want = { october, ...(november ? { november } : {}) };
  assert.deepEqual(played.saved, { timer: want, refresh: want });
  return played.page;
}
const BACK = { travelvisa: ['2026-10-16', '2026-10-27'] };

const tests = {};
tests['a purchase behind the silence: both savers wait and save 751 the day the card answers'] = async () => {
  const page = await both([unseen('2026-10-27')], BACK, ['2026-10-27', 751, FINAL]);
  assert.deepEqual([page['10-25'], page['10-27'], page['11-06']], [815, 751, 751]);
};
tests['nothing behind it: the same figure as before, later'] = () => both([], BACK, ['2026-10-27', 815, FINAL]);
tests['every card answers on payday: saved on payday, as before'] = () => both([], {}, ['2026-10-23', 815, FINAL]);
tests['a card that last answered on the last day may miss that evening'] = () =>
  both([unseen('2026-10-24', '2026-10-22')], { travelvisa: ['2026-10-22', '2026-10-24'] }, ['2026-10-24', 751, FINAL]);
tests['two silent cards: the last one counts'] = () => // 815 - 20 - 64 - 30 = 701
  both([row('cashback', '2026-10-13', 20), unseen('2026-10-27'), unseen('2026-10-28', '2026-10-19', 30, 'cashback')],
    { ...BACK, cashback: ['2026-10-16', '2026-10-28'] }, ['2026-10-28', 701, FINAL]);
tests['money back behind it counts as well'] = () => both([unseen('2026-10-27', '2026-10-20', -20)], BACK, ['2026-10-27', 835, FINAL]);
tests['a card kept by hand has no bank day and is not waited for'] = () => both([], { travelvisa: null }, ['2026-10-23', 815, FINAL]);
tests['a silent card nobody used is not waited for'] = () => both([], { cashback: ['2026-09-30'] }, ['2026-10-23', 815, FINAL]);
// The limit: the last day of the next period. That one waits for the same card too: it was used in the period before.
tests['a card that never answers again: saved as it stands on the last day of the next period'] = () =>
  both([], { travelvisa: ['2026-10-16'] }, ['2026-11-05', 815, FINAL], null);
tests['nobody reads on that day: the refresh saves it on the next payday'] = async () => {
  const { saved } = await play([], { travelvisa: ['2026-10-16'] }, DAYS.filter(day => day !== '2026-11-05'));
  assert.deepEqual(saved, { timer: {}, refresh: { october: ['2026-11-06', 815, FINAL] } });
};
// What the period holds on payday must not be lost to the wait.
const pending = (date, gone, more) => row('chequing-b', date, 80, { pending: true, gone, plaid: 'held', ...more });
tests['a pending purchase that posts in the next period: saved on payday with it, 815 - 80'] = () =>
  both([pending('2026-10-22', '2026-10-24'), row('chequing-b', '2026-10-23', 80, { from: '2026-10-24', plaid: 'new' })], BACK,
    ['2026-10-23', 735, FINAL], ['2026-11-06', 920, FINAL]);
tests['a hold on the silent card itself from its last days: saved on payday with it'] = () =>
  both([pending('2026-10-22', '2026-10-24', { acct: 'travelvisa' }), row('travelvisa', '2026-10-23', 80, { from: '2026-10-24', plaid: 'new' })],
    { travelvisa: ['2026-10-22', '2026-10-24'] }, ['2026-10-23', 735, FINAL], ['2026-11-06', 920, FINAL]);
tests['an older hold on the silent card posted long ago and does not stop the wait: 815 - 40 - 64'] = () =>
  both([pending('2026-10-16', '2026-10-27', { acct: 'travelvisa', amount: 40 }),
    row('travelvisa', '2026-10-17', 40, { from: '2026-10-27', plaid: 'new', replaces: 'held' }), unseen('2026-10-27')], BACK, ['2026-10-27', 711, FINAL]);
tests['a posted purchase the bank moves into the next period counts there, once: 751 and 920'] = () =>
  both([row('chequing-b', '2026-10-22', 80, { id: 7001, gone: '2026-10-24' }), row('chequing-b', '2026-10-23', 80, { id: 7001, from: '2026-10-24' }),
    unseen('2026-10-27')], BACK, ['2026-10-27', 751, FINAL], ['2026-11-06', 920, FINAL]);
tests['a posted purchase missing from the bank list for some days does not raise the page while the period waits'] = async () => {
  const page = await both([row('chequing-b', '2026-10-13', 80, { id: 7001, gone: '2026-10-24' }), row('chequing-b', '2026-10-13', 80, { id: 7001, from: '2026-10-27' }),
    unseen('2026-10-27')], BACK, ['2026-10-27', 671, FINAL]);
  assert.deepEqual([page['10-23'], page['10-24'], page['10-25'], page['10-27']], [735, 735, 735, 671]);
};

(async () => {
  await driver.ready;
  let failed = 0;
  for (const [name, test] of Object.entries(tests).filter(([name]) => !process.argv[2] || name.includes(process.argv[2]))) {
    try { await test(); console.log('ok - ' + name); }
    catch (error) { failed++; console.error('NOT OK - ' + name + '\n  ' + error.message.split('\n').slice(0, 40).join('\n  ')); }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})().catch(error => { console.error(error.stack); process.exit(1); });
