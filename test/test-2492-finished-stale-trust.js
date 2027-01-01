'use strict';
// #2492: an unsaved finished period with a dated, still-short card feed must not present its known figures as fully current.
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
  const timer = driver.session(), refresh = driver.session(), page = {}, statuses = {}, saved = { timer: {}, refresh: {} }, archiveBytes = {};
  const read = (data, period) => { const v=driver.advise(data).payPeriodViews.find(view=>view.start===period.start); const c=v?.stackSummary?.credit?.lines?.find(x=>x.id==='travelvisa');
    return {surplus:v?.stackSummary?.surplus?.amount,trust:v?.stackSummary?.surplus?.trust,budget:v?.budgetHold,budgetTrust:v?.budgetHoldTrust,card:c?.spent?.amount,cardTrust:c?.spent?.trust,cardDay:c?.activity?.asOf,saved:!!v?.capturedClose}; };
  const note = (session, who, day) => {
    for (const [name, period] of [['october', OCT], ['november', NOV]]) {
      const closes = session.rows.map(item => JSON.parse(item.record).content).filter(item => item.kind === 'closing' && item.period.start === period.start);
      assert.ok(closes.length < 2, 'saved once');
      if (closes.length) { const text=JSON.stringify(closes[0]); const key=who+name; if(archiveBytes[key]) assert.equal(text,archiveBytes[key],key+' immutable'); else archiveBytes[key]=text; }
      if (closes.length) saved[who][name] ||= [day, closes[0].publication.closeStackSurplus?.amount ?? null, closes[0].closingState, closes[0].publication.closeStackSurplus?.trust, closes[0].publication.budgetHoldTrust];
    }
  };
  for (const session of [timer, refresh]) for (const day of ['2026-10-10', '2026-10-16', '2026-10-22']) await session.refresh(...step(day, 12), 'ok', false);
  for (const day of days) {
    const timed = await timer.timed(...step(day, 8), day > NOV.end ? NOV : OCT);
    note(timer, 'timer', day);
    await timer.refresh(...step(day, 11), 'ok', false);
    const { data, cap } = await refresh.refresh(...step(day, 12));
    statuses[day]={timed,refresh:cap.map(x=>x.closing)};
    note(refresh, 'refresh', day);
    page[day.slice(5)] = read(data, OCT);
    if (day === '2026-10-25') { timer.restart(); refresh.restart(); }
  }
  return { page, saved, statuses };
}

(async()=>{await driver.ready; const BACK={travelvisa:['2026-10-16','2026-10-27']};
assert.deepEqual(snapshot(EVERY,'2026-10-23',8,BACK),snapshot([...EVERY,unseen('2026-10-27')],'2026-10-23',8,BACK),'the hidden and quiet cases have identical provider input at save');
const cases = {};
for (const [name, rows, stale] of [
['hidden', [unseen('2026-10-27')],BACK],
['quiet',[],BACK],
['fresh-clock-short',[unseen('2026-10-27')],{travelvisa:['2026-10-16','2026-10-23']}]
]) {
const p=await play(rows,stale,Array.from({length:15},(_,i)=>new Date(Date.parse('2026-10-23T00:00:00Z')+i*864e5).toISOString().slice(0,10)));cases[name]=p; console.log(JSON.stringify({name,handOctober:rows.length?751:815,handNovember:1000,...p}));}
for (const name of ['hidden','quiet']) {
  const p=cases[name], expected=name==='hidden'?751:815;
  for (const day of ['10-23','10-24','10-25','10-26']) {
    const row=p.page[day]; assert.equal(row.surplus,815,name+' '+day+' amount');
    assert.equal(row.budget,185,name+' '+day+' budget');
    assert.equal(row.card,35,name+' '+day+' card');
    assert.equal(row.saved,false,name+' '+day+' unsaved');
    assert.equal(row.trust,'estimated',name+' '+day+' surplus trust');
    assert.equal(row.budgetTrust,'estimated',name+' '+day+' budget trust');
  }
  assert.equal(p.page['10-27'].surplus,expected,name+' catch-up');
  for (const who of ['timer','refresh']) {
    assert.deepEqual(p.saved[who].october.slice(0,4),['2026-11-01',expected,'complete-at-capture','calculated'],name+' '+who+' close');
    assert.equal(p.saved[who].november[1],1000,name+' '+who+' next close');
  }
}
const fresh=cases['fresh-clock-short']; assert.equal(fresh.page['10-23'].trust,'calculated','fresh stamp cannot prove the missing row');
for (const who of ['timer','refresh']) assert.equal(fresh.saved[who].october[1],815,who+' indistinguishable input');
console.log('PASS #2492 finished display trust and both unchanged savers');
await driver.close();})().catch(e=>{console.error(e);driver.close();process.exitCode=1});
