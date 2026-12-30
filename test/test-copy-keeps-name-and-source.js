'use strict';

// #2741, second part: the server works every reading out again from its own copy and keeps it only when both are the same (scripts/live-plan.js).
// The copy lacked the name of a reviewed Lunch Money item (its payee) and who wrote a payment (its source), so these readings were refused.
// Every household, name and amount below is invented. Pay 2000, Budget 400 (all of it bought); hand sums stand beside each figure.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { isDeepStrictEqual } = require('node:util');

const H = require('./acceptance/harness');
const F = require('../public/forecast');
const Live = require('../scripts/live-plan');
const Memory = require('../scripts/server-observation-memory');
const Observer = require('../scripts/provider-observe');

const START = '2027-01-01', DAYS = ['2027-01-07', '2027-01-09', '2027-01-14'], CARD = { providerAccountId: 9004, account: 'card-a', category: 'Utilities' };
const CHARGE = 'Invented radio', DUE = ['2026-11-06', '2026-12-06', '2027-01-06'];

// An item of 15 a month on the card. `payee`: its name as given in Lunch Money; `criteria`: the name its rule looks for.
const item = ({ payee, criteria = null, ...more }) => ({ providerId: '8801', description: 'Private words', status: 'reviewed', unavailableFields: [],
  criteria: { startDate: DUE[0], endDate: null, granularity: 'month', quantity: 1, anchorDate: DUE[0], currency: 'cad', payee: criteria, amount: '15.0000', plaidAccountId: '9004', manualAccountId: null },
  overrides: { ...(payee ? { payee } : {}), notes: 'Private words', categoryId: '5' }, createdBy: '1', source: 'manual', ...more });
const charges = DUE.map(date => ({ ...CARD, date, amount: 15, payee: CHARGE, notes: 'bill verified', raw: { recurring_id: 8801 } }));
const fee = (source, credit) => [
  { ...CARD, date: '2027-01-03', amount: 120, payee: 'Invented fee', notes: 'bill paid: Invented fee', raw: { original_name: 'ANNUAL FEE', source: 'plaid' } },
  { ...CARD, date: '2027-01-05', amount: -credit, payee: 'Credit', raw: { original_name: 'ANNUAL FEE REVERSAL', ...(source === undefined ? {} : { source }) } }];
const FEE = { id: 'fee', label: 'Invented fee', amount: 120, frequency: 'yearly', month: 1, day: 3, jointCash: false, confidence: 'confirmed', payee: 'Invented fee', payingAccount: 'card-a', account: 'card-a',
  rule: { originalNamePattern: 'ANNUAL FEE', lunchMoneyItemNames: ['Invented fee'] } };

function world(asOf, { rows, bills = [], reviewed }) {
  const w = H.baseWorld(asOf);
  w.income = [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: START, amount: 2000, confidence: 'confirmed' }];
  w.budget = [{ ...w.budget[0], plannedPayday: 400 }];
  w.coverage.truncated = w.pendingCoverage.truncated = false;
  w.accounts.push({ id: 'card-a', providerId: 9004, role: 'revolving-credit', collection: 'debts', label: 'Invented card', value: 500 });
  w.debts = [{ id: 'card-a', label: 'Invented card', structure: 'Revolving', balance: 500, rate: 0, limit: 5000 }];
  w.windowStart = F.addDays(START, -60);
  w.bills.push(...bills);
  const all = [...rows, { account: 'chequing-b', date: '2027-01-03', amount: 400, category: 'Groceries', payee: 'Invented grocer' }];
  for (let day = F.addDays(START, -56); day <= asOf; day = F.addDays(day, 14)) all.push({ account: 'chequing-a', date: day, amount: -2000, category: 'Payroll', payee: 'Invented employer' });
  all.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  w.transactions = all.filter(row => row.date >= w.windowStart && row.date <= asOf).map((row, index) => H.lm({ id: 700001 + index, ...row }));
  H.productionOpening(w);
  const plan = H.planOf(w), data = H.canonicalOf(w, plan), payload = H.rawPayload(w, { captureCash: true });
  data.meta.asOf = plan.opening.asOf = START;
  for (const row of plan.startingCash.breakdown) row.evidenceDate = START;
  if (reviewed) {
    const found = w.transactions.filter(tx => tx.recurring_id === 8801).map(tx => ({ date: tx.date, transactionId: tx.id }));
    payload.recurringItems = { status: 'read', read: { unexpectedPaginationEvidence: false, requestedWindow: { startDate: w.windowStart, endDate: '2027-01-31', providerDefault: false },
      items: [{ ...reviewed, matches: { expectedOccurrenceDates: DUE, foundTransactions: found, missingTransactionDates: DUE.filter(day => !found.some(row => row.date === day)) } }] } };
  }
  return { data, payload, accountMap: H.accountMapOf(w, { captureCash: true }), identity: H.identityOf(w) };
}

function server(t) {
  let input;
  const { existsSync, readFileSync } = fs;
  t.mock.method(fs, 'existsSync', file => file === Observer.DEFAULT_IDENTITY || existsSync(file));
  t.mock.method(fs, 'readFileSync', (file, ...args) => (file === Observer.DEFAULT_IDENTITY ? JSON.stringify(input.identity) : readFileSync(file, ...args)));
  t.mock.method(Observer, 'loadLiveAccountMap', () => input.accountMap);
  t.mock.method(Observer, 'resolveLiveCredential', async () => ({ token: 'invented-test-token' }));
  t.mock.method(Observer, 'fetchLunchMoneyLive', async () => structuredClone({ ...input.payload, provider: 'lunchmoney', accounts: input.payload.plaid_accounts }));
  const env = { ATLAS_LIVE_OVERLAY: 'live' };
  return async (day, household) => {
    input = world(day, household);
    let seen;
    const data = await Live.applyForServer(input.data, env, { onObservation(value) { seen = value; } });
    assert.equal(seen.qualified, true, 'the reading itself is good');
    const period = F.recommend(data.plan, F.budgetAsOf(data), F.budgetRecommendInputs(data)).payPeriodViews.find(row => row.start === START);
    const restarted = seen.evidence && await Live.applyForServer(input.data, env, { evidence: JSON.parse(JSON.stringify(seen.evidence)) });
    return { kept: Boolean(seen.evidence) && isDeepStrictEqual(restarted, data), surplus: period.stackSummary.surplus?.amount ?? null, copy: seen.evidence?.payload,
      own: data.plan.bills.find(bill => bill.id.startsWith('lm-recurring-'))?.label, reversal: data.liveOverlay.currentPeriodActuals.transactions.some(row => row.annualFeeReversalOf) };
  };
}

test('a reviewed item whose charge has another name is kept, under the item\'s own name', async t => {
  const read = server(t);
  for (const [reviewed, name] of [[item({ payee: 'Invented stream club' }), 'Invented stream club'], [item({ criteria: 'Invented stream club' }), 'Invented stream club'],
    [item({ payee: 'Invented one', criteria: 'Invented two' }), 'Invented one'], [item({ payee: CHARGE }), CHARGE], [item({}), CHARGE]]) for (const day of DAYS) {
    const got = await read(day, { rows: charges, reviewed });
    // 2000 - 400 - 15 = 1585.
    assert.deepEqual([got.kept, got.surplus, got.own], [true, 1585, name], name + ' on ' + day);
  }
});

test('a fee credit entered by hand is kept, and is still not taken for the bank\'s own reversal', async t => {
  const read = server(t);
  for (const [source, bank] of [['plaid', true], [undefined, true], [null, true], ['manual', false], ['csv', false], ['api', false]]) for (const credit of [120, 60]) for (const day of DAYS) {
    const got = await read(day, { rows: fee(source, credit), bills: [structuredClone(FEE)] });
    // 2000 - 400 - 120 = 1480; the credit on the card gives nothing back to this period by itself.
    assert.deepEqual([got.kept, got.surplus, got.reversal], [true, 1480, bank], source + ' ' + credit + ' on ' + day);
  }
});

test('the copy keeps the item\'s name and nothing else that is private about it', async t => {
  const { copy } = await server(t)(DAYS[0], { rows: charges, reviewed: item({ payee: 'Invented stream club' }) });
  const [kept] = copy.recurringItems.read.items;
  assert.deepEqual(kept.overrides, { payee: 'Invented stream club' });
  assert.deepEqual(Object.keys(kept).sort(), ['criteria', 'matches', 'overrides', 'providerId', 'status', 'unavailableFields']);
  assert.ok(!JSON.stringify(copy).includes('Private words'), 'no description and no note of the item');
  assert.deepEqual(Memory.sourceInputs(copy), copy, 'a copy of the copy is the same');
});

test('another name or another writer in the copy still refuses the reading', async t => {
  const read = server(t), { sourceInputs } = Memory;
  let change;
  t.mock.method(Memory, 'sourceInputs', payload => { const copy = sourceInputs(payload); change(copy); return copy; });
  change = () => {};
  const named = { rows: charges, reviewed: item({ payee: 'Invented stream club' }) }, credited = { rows: fee('manual', 120), bills: [structuredClone(FEE)] };
  assert.deepEqual([(await read(DAYS[1], named)).kept, (await read(DAYS[1], credited)).kept], [true, true]);
  change = copy => { copy.recurringItems.read.items[0].overrides.payee = 'Invented other'; };
  assert.equal((await read(DAYS[1], named)).kept, false);
  change = copy => { for (const row of copy.transactions) if (row.source === 'manual') row.source = 'plaid'; };
  assert.equal((await read(DAYS[1], credited)).kept, false);
});
