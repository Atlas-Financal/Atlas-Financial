'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');

// The same invented inputs can run against the read-only live checkout.
const root = process.env.ATLAS_BILL_TEST_ROOT || path.resolve(__dirname, '..');
const fromCheckout = createRequire(path.join(root, 'package.json'));
const H = fromCheckout('./test/acceptance/harness');
const F = fromCheckout('./public/forecast');
const History = fromCheckout('./scripts/private-period-history');
const Pg = fromCheckout('./scripts/private-period-history-postgres');
const Live = fromCheckout('./scripts/live-plan');
const Memory = fromCheckout('./scripts/server-observation-memory');
const Observer = fromCheckout('./scripts/provider-observe');

const CHRISTMAS = '2026-12-18';
const NEW_YEAR = '2027-01-01';
const REOPEN = '2026-12-29';
const WEEKEND = 'same-day-or-weekend-next-business-day';
const PAYEE = 'Invented utility';
const compareLive = Boolean(process.env.ATLAS_BILL_TEST_ROOT);

function bill(id, due, amount = 120, rule = {}, more = {}) {
  return { id, label: `Invented ${id}`, amount, frequency: 'monthly', day: Number(due.slice(-2)),
    confidence: 'confirmed', payee: PAYEE, rule: { postingDateRule: WEEKEND, ...rule }, ...more };
}

function paid(date, amount = 120, extra = {}) {
  return { date, amount, account: 'chequing-a', category: 'Utilities', payee: PAYEE, ...extra };
}

function previousPayment(bill, start) {
  const due = new Date((bill.anchor || start.slice(0, 7) + '-' + String(bill.day).padStart(2, '0')) + 'T00:00:00Z');
  if (bill.frequency === 'biweekly') {
    return paid(F.addDays(bill.anchor, -14), bill.amount, { payee: bill.payee, category: 'Mortgage' });
  }
  due.setUTCMonth(due.getUTCMonth() - (bill.frequency === 'quarterly' ? 3 : 1));
  return paid(due.toISOString().slice(0, 10), bill.amount, { payee: bill.payee, account: bill.account || 'chequing-a' });
}

const mortgage = {
  id: 'mortgage', debtId: 'mortgage', effect: 'payment', label: 'Invented mortgage', frequency: 'biweekly',
  anchor: NEW_YEAR, amount: 300, confidence: 'confirmed', payingAccount: 'chequing-a', payee: 'Invented lender',
};

function world(start, asOf, bills, rows, previous = []) {
  const w = H.baseWorld(asOf);
  const mortgageWorld = bills.includes(mortgage);
  w.income = [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: start < CHRISTMAS ? start : CHRISTMAS,
    amount: mortgageWorld ? 2000 : 1500, confidence: 'confirmed' }];
  w.budget = w.budget.slice(0, 1);
  w.budget[0].plannedPayday = mortgageWorld ? 200 : 400;
  w.coverage.truncated = false;
  w.pendingCoverage.truncated = false;
  w.bills = bills.filter(row => row !== mortgage);
  if (mortgageWorld) {
    w.obligations = [mortgage];
    w.debts = [{ id: 'mortgage', label: mortgage.label, structure: 'Amortizing', secured: true,
      balance: 250000, pending: 0, rate: 0.05, limit: null, interestTreatment: 'paid-in-payment' }];
    w.identityRules.push({ eventId: mortgage.id, payeePattern: mortgage.payee, direction: 'debit',
      atlasAccountId: mortgage.payingAccount, postingDateRule: WEEKEND });
    w.categories.push({ id: 513, name: 'Mortgage' });
  }
  w.windowStart = F.addDays(start, -14);
  const payday = date => paid(date, -w.income[0].amount, { category: 'Payroll', payee: 'Invented employer' });
  w.transactions = [payday(start), paid(start, w.budget[0].plannedPayday, { account: 'chequing-b', category: 'Groceries', payee: 'Invented grocer' }),
    ...rows, payday(F.addDays(start, 14))].filter(row => row.date <= asOf).map((row, index) => H.lm({ id: 640000 + index, ...row }));
  const history = previous.length ? previous : bills.map(row => previousPayment(row, start));
  w.amountHistory = { transactions: history.map((row, index) => H.lm({ id: 630000 + index, ...row })) };
  return w;
}

function view(data, asOf, start) {
  const read = F.recommend(data.plan, asOf, { ...data.plan.defaults, debts: data.debts || [],
    currentPeriodActuals: data.liveOverlay.currentPeriodActuals, representedEvents: data.liveOverlay.representedEvents,
    periodHistory: data.periodHistory }).payPeriodViews.find(period => period.start === start);
  assert.ok(read, `period ${start}`);
  return [read.stackSummary.surplus.amount, read.bills.filter(row => (row.kind === 'bill' || row.id === 'mortgage')
    && row.status === 'PAID').map(row => row.id).sort()];
}

function page(w, start) {
  const { data, error } = H.dataOf(w);
  assert.equal(error, null);
  return view(data, w.asOf, start);
}

function captureInput(w) {
  H.productionOpening(w);
  const payload = H.rawPayload(w, { captureCash: true });
  return { data: H.canonicalOf(w, H.planOf(w)), payload, accountMap: H.accountMapOf(w, { captureCash: true }),
    identity: H.identityOf(w), periods: [] };
}

// Every household below goes through the server's own check too, at the end of this file.
const households = [];

function everywhere(start, asOf, bills, rows, surplus, ids, previous = [], following, settledClose = true, running = [surplus, ids]) {
  for (const day of [asOf, F.addDays(start, 14)]) households.push([start, day, bills, rows, previous]);
  H.resetCaptures();
  assert.deepEqual(page(world(start, asOf, bills, rows, previous), start), running, 'running');
  const next = F.addDays(start, 14);
  assert.deepEqual(page(world(start, next, bills, rows, previous), start), [surplus, ids], 'finished');
  const closing = H.capturedRecords().find(record => record.content.kind === 'closing' && record.content.period.start === start);
  const input = captureInput(world(start, next, bills, rows, previous));
  const now = () => new Date(Date.parse(input.payload.fetchedAt) + 60000);
  const timer = Pg.project(History.captureClosing(input, { now }));
  if (!settledClose) {
    assert.equal(closing?.content.closingState, 'provisional', 'provisional refresh save');
    assert.equal(timer.content.closingState, 'provisional', 'provisional timer save');
    assert.equal(closing.content.publication.closeStackSurplus?.amount, undefined, 'no settled figure in refresh save');
    assert.equal(timer.content.publication.closeStackSurplus?.amount, undefined, 'no settled figure in timer save');
    return;
  }
  assert.equal(closing?.content.publication.closeStackSurplus?.amount, surplus, 'refresh save');
  assert.equal(timer.content.publication.closeStackSurplus?.amount, surplus, 'timer save');
  if (following !== undefined) {
    const nextWorld = world(start, next, bills, rows, previous);
    const restarted = H.dataOf(nextWorld);
    assert.equal(restarted.error, null);
    for (const record of [closing, timer]) {
      const reopened = { ...restarted.data, periodHistory: [JSON.parse(JSON.stringify(record))] };
      assert.equal(view(reopened, next, start)[0], surplus, 'reopened save');
      assert.equal(view(reopened, next, next)[0], following, 'following period');
    }
  }
}

const closed = bill('water', '2026-12-25');
const second = rule => bill('second', REOPEN, 200, { settlesWhen: 'two-leg-sum', sameAccountSplitLegs: true, ...rule });

test('a payment on the closed due date keeps the reopening payment in spending', () => {
  // 1500 - 400 - 120 paid - 120 ordinary spending.
  const due = '2026-12-28';
  everywhere(CHRISTMAS, REOPEN, [bill('water', due)], [paid(due), paid(REOPEN)], 860, ['water']);
});

test('a partial payment of another bill keeps its ordinary due date', () => {
  const part = bill('second', REOPEN, 200, { settlesWhen: undefined, lunchMoneyItemNames: ['Invented second'] });
  // The incumbent note assigns the actual 120 to the second bill. The closed bill still reserves 120.
  H.resetCaptures();
  assert.deepEqual(page(world(CHRISTMAS, REOPEN, [closed, part], [paid(REOPEN, 120, { notes: 'bill paid: Invented second' })]), CHRISTMAS),
    [860, ['second']]);
});

for (const [leg, expected] of [[80, 780], [83, 777]]) {
  test(`an ordinary pair of 120 and ${leg} keeps both legs`, () => {
    // 1500 - 400 - 120 held for water - the actual settled pair.
    everywhere(CHRISTMAS, REOPEN, [closed, second()], [paid(REOPEN), paid(REOPEN, leg)], expected, ['second']);
  });
}

test('a second row with the same provider ID and no matching payee cannot prove a split', () => {
  // Conflicting provider evidence withholds the figure and neither bill is marked paid.
  H.resetCaptures();
  const rows = [paid(REOPEN, 120, { id: 641000 }), paid(REOPEN, 4, { id: 641000, payee: 'Unrelated shop' })];
  assert.deepEqual(page(world(CHRISTMAS, REOPEN, [closed, second({ singleLegSettles: true })], rows), CHRISTMAS), [null, []]);
});

test('two same-account rows totaling the plan without split permission leave the 120 free', () => {
  // 1500 - 400 - 120 paid for water - 200 held for the second bill - 80 still spending.
  H.resetCaptures();
  assert.deepEqual(page(world(CHRISTMAS, REOPEN, [closed, second({ sameAccountSplitLegs: false })],
    [paid(REOPEN), paid(REOPEN, 80)]), CHRISTMAS), [700, ['water']]);
});

test('equal bills on the closed date and reopening date use the ordinary reopening-date bill', () => {
  everywhere(CHRISTMAS, REOPEN, [closed, bill('second', REOPEN)], [paid(REOPEN)], 860, ['second']);
});

test('a New Year bill paid on Monday counts once through both saves', () => {
  everywhere(NEW_YEAR, '2027-01-04', [bill('water', NEW_YEAR)], [paid('2027-01-04')], 980, ['water']);
});

test('a bill with its previous payment before the opening replays without the extended history', () => {
  const bills = [bill('water', NEW_YEAR, 120, { settlesWhen: undefined })];
  const previous = [paid('2026-12-01')];
  const w = world(NEW_YEAR, '2027-01-04', bills, [paid('2027-01-04')], previous);
  const input = captureInput(w);
  const observed = Live.fromObservation(input);
  assert.ok(observed.report.billPieces, 'only the extended history can prove the merchant');
  const payload = Memory.sourceInputs({ ...input.payload, provider: 'lunchmoney', accounts: input.payload.plaid_accounts,
    billPieces: observed.report.billPieces, billPaymentHistory: observed.report.billPaymentHistory });
  assert.equal(Object.hasOwn(payload, 'amountHistory'), false);
  const replayed = Live.fromObservation({ ...input, payload });
  assert.deepEqual(replayed.data, observed.data);
  everywhere(NEW_YEAR, w.asOf, bills, [paid(w.asOf)], 980, ['water'], previous);
});

test('the server can lose its in-memory reading and acquire the same bill again after restart', async t => {
  const date = '2027-01-04';
  const w = world(NEW_YEAR, date, [bill('water', NEW_YEAR, 120, { settlesWhen: undefined })],
    [paid(date)], [paid('2026-12-01')]);
  const input = captureInput(w);
  const readFileSync = fs.readFileSync;
  const existsSync = fs.existsSync;
  t.mock.method(fs, 'existsSync', file => file === Observer.DEFAULT_IDENTITY || existsSync(file));
  t.mock.method(fs, 'readFileSync', (file, ...args) => file === Observer.DEFAULT_IDENTITY
    ? JSON.stringify(input.identity) : readFileSync(file, ...args));
  t.mock.method(Observer, 'loadLiveAccountMap', () => input.accountMap);
  t.mock.method(Observer, 'resolveLiveCredential', async () => ({ token: 'invented-test-token' }));
  const payload = { ...input.payload, provider: 'lunchmoney', accounts: input.payload.plaid_accounts };
  const acquire = t.mock.method(Observer, 'fetchLunchMoneyLive', async () => structuredClone(payload));
  const env = { ATLAS_LIVE_OVERLAY: 'live' };
  let first;
  const before = await Live.applyForServer(input.data, env, { onObservation(value) { first = value; } });
  assert.ok(first.qualified && first.evidence, 'server retained replayable evidence');
  assert.deepEqual(view(before, date, NEW_YEAR), [980, ['water']]);
  const liveModule = fromCheckout.resolve('./scripts/live-plan');
  delete require.cache[liveModule];
  const restarted = fromCheckout('./scripts/live-plan');
  const after = await restarted.applyForServer(input.data, env, { evidence: JSON.parse(JSON.stringify(first.evidence)) });
  assert.deepEqual(after, before, 'replay after restarting the reader');
  assert.equal(acquire.mock.callCount(), 1);
  let cold;
  const afterColdStart = await restarted.applyForServer(input.data, env, { onObservation(value) { cold = value; } });
  assert.ok(cold.qualified && cold.evidence, 'fresh reading after losing memory is replayable too');
  assert.deepEqual(afterColdStart, before);
  assert.equal(acquire.mock.callCount(), 2);
});

const JANUARY = '2027-01-15';
const ordinaryWeekend = '2027-01-16';
const ordinaryMonday = '2027-01-18';
const reopeningMonday = '2027-01-04';
const noRoll = { postingDateRule: undefined };
const exactNote = { lunchMoneyItemNames: ['Invented water'] };
const recurring = { lunchMoneyRecurringIds: ['7001'] };

// Each expected figure starts with 1500 pay and 400 groceries. A paid bill
// takes its actual amount once. A due bill reserves 120 on top of spending.
const neighbours = [
  ...['25', '26'].map(day => [`Dec ${day} to first open day`, CHRISTMAS, `2026-12-${day}`, REOPEN, 980, 860]),
  ...['27', '28'].map(day => [`Dec ${day} to first open day`, CHRISTMAS, `2026-12-${day}`, REOPEN, 980, 980]),
  ...['25', '26', '27'].map(day => [`Dec ${day} to day after reopening`, CHRISTMAS, `2026-12-${day}`, '2026-12-30', 860, 860]),
  ['Dec 28 to day after reopening', CHRISTMAS, '2026-12-28', '2026-12-30', 980, 980],
  ['Dec 25 one day early', CHRISTMAS, '2026-12-25', '2026-12-24', 980, 980],
  ['Dec 26 one day early', CHRISTMAS, '2026-12-26', '2026-12-25', 980, 980],
  ['Dec 27 one day early', CHRISTMAS, '2026-12-27', '2026-12-26', 980, 980],
  ['Dec 28 one day early', CHRISTMAS, '2026-12-28', '2026-12-27', 980, 980],
  ['Jan 1 to first open day and payday on the closure', NEW_YEAR, NEW_YEAR, reopeningMonday, 980, 860],
  ['Jan 2 to first open day', NEW_YEAR, '2027-01-02', reopeningMonday, 980, 980],
  ['Jan 3 to first open day', NEW_YEAR, '2027-01-03', reopeningMonday, 980, 980],
  ['Jan 1 one day after reopening', NEW_YEAR, NEW_YEAR, '2027-01-05', 860, 860],
  ['Jan 1 one day early across the period boundary', NEW_YEAR, NEW_YEAR, '2026-12-31', 980, 980],
  ['Jan 2 one day after reopening', NEW_YEAR, '2027-01-02', '2027-01-05', 860, 860],
  ['Jan 2 one day early', NEW_YEAR, '2027-01-02', NEW_YEAR, 980, 980],
  ['Jan 3 one day after reopening', NEW_YEAR, '2027-01-03', '2027-01-05', 980, 980],
  ['Jan 3 one day early', NEW_YEAR, '2027-01-03', '2027-01-02', 980, 980],
  ['ordinary January weekend', JANUARY, ordinaryWeekend, ordinaryMonday, 980, 980],
  ['ordinary January weekend a day late', JANUARY, ordinaryWeekend, '2027-01-19', 860, 860],
  ['same payee in the wrong account', CHRISTMAS, '2026-12-25', REOPEN, 860, 860, {}, { account: 'chequing-b' }],
  ['same payee for 47 of fuel', CHRISTMAS, '2026-12-25', REOPEN, 933, 933, {}, { amount: 47, category: 'Fuel' }],
  ['same payee without next-business-day rule', CHRISTMAS, '2026-12-25', REOPEN, 860, 860, noRoll],
  ['holiday payment with a native recurring link', CHRISTMAS, '2026-12-25', REOPEN, 980, 980, recurring, { raw: { recurring_id: 7001 } }],
  ['holiday payment with the exact item note', CHRISTMAS, '2026-12-25', REOPEN, 980, 980, exactNote, { notes: 'bill paid: Invented water' }],
  ['quarterly bill on New Year', NEW_YEAR, NEW_YEAR, reopeningMonday, 980, 860, {}, {}, { frequency: 'quarterly', anchor: NEW_YEAR }],
];

for (const [name, start, due, posted, right, live, rule, details, schedule] of neighbours) {
  test(`neighbour: ${name}`, () => {
    const finished = compareLive ? live : right;
    const running = finished === 860 && ['Dec 26 to first open day', 'Dec 27 to day after reopening',
      'Jan 2 one day after reopening', 'ordinary January weekend a day late',
      'Jan 1 to first open day and payday on the closure', 'quarterly bill on New Year'].includes(name) ? 980 : finished;
    const ids = finished === 980 ? ['water'] : [];
    everywhere(start, posted > due ? posted : due, [bill('water', due, 120, rule, schedule)],
      [paid(posted, 120, details)], finished, ids, [], 1100, true, [running, ids]);
  });
}

test('neighbour: pending over the closure posts without a bank link', () => {
  H.resetCaptures();
  const pending = paid(reopeningMonday, 120, { id: 641050, pending: true });
  const posted = paid(reopeningMonday, 120, { id: 641051 });
  const bills = [bill('water', NEW_YEAR)];
  const expected = compareLive ? 860 : 980;
  assert.equal(page(world(NEW_YEAR, reopeningMonday, bills, [pending]), NEW_YEAR)[0], 980, 'first pending evidence');
  const ids = compareLive ? [] : ['water'];
  everywhere(NEW_YEAR, F.addDays(reopeningMonday, 1), bills, [posted], expected, ids, [], 1100, true, [980, ids]);
});

test('neighbour: two bills inside the same closure share no payment', () => {
  const bills = [closed, bill('second', '2026-12-26')];
  everywhere(CHRISTMAS, REOPEN, bills, [paid(REOPEN)], 740, [], [], 1100);
});

test('neighbour: two noted 60 payments straddle the closure', () => {
  const due = '2026-12-25';
  const bills = [bill('water', due, 120, { ...exactNote, settlesWhen: undefined })];
  const note = { notes: 'bill paid: Invented water' };
  everywhere(CHRISTMAS, REOPEN, bills, [paid(due, 60, note), paid(REOPEN, 60, note)], 980, ['water'], [], 1100);
});

for (const [name, extra, surplus] of [['alone', [], 1500],
  ['beside an ordinary payment of the same amount', [paid(reopeningMonday, 300, { payee: 'Invented shop' })], 1200]]) {
  test(`New Year mortgage posted on reopening ${name}`, () => {
    // 2000 pay less 200 groceries and 300 mortgage, with a further 300 for the separate debit.
    const installment = paid(reopeningMonday, 300, { payee: mortgage.payee, category: 513 });
    everywhere(NEW_YEAR, reopeningMonday, [mortgage], [installment, ...extra], surplus, ['mortgage']);
  });
}

// A pending payment may still change or go: until it posts, the bill of a closed day stays due and every figure is as before this rule.
test('a pending payment dated the first open day does not close a period that ends inside the closure', () => {
  // Period December 12 to 25, bill of 100 due on the 25th, read on the 26th: 1500 - 400 - 100 still due = 1000. The saved period keeps it.
  const start = '2026-12-12', next = '2026-12-26', bills = [bill('water', '2026-12-25', 100)];
  H.resetCaptures();
  const early = world(start, next, bills, []);
  early.transactions.push(H.lm({ id: 641060, ...paid(REOPEN, 120, { pending: true }) }));
  assert.deepEqual(page(early, start), [1000, []]);
  const closing = H.capturedRecords().find(record => record.content.kind === 'closing' && record.content.period.start === start);
  assert.equal(closing.content.closingState, 'complete-at-capture');
  assert.equal(closing.content.publication.closeStackSurplus.amount, 1000);
  for (const amount of [120, 100, 140, null]) {
    const { data, error } = H.dataOf(world(start, REOPEN, bills, amount ? [paid(REOPEN, amount, { id: 641061 })] : []));
    assert.equal(error, null);
    const reopened = { ...data, periodHistory: [JSON.parse(JSON.stringify(closing))] };
    assert.deepEqual(view(reopened, REOPEN, start), [1000, []], 'then ' + (amount || 'gone'));
    // 1500 - 400: the payment belongs to the bill of the period before.
    assert.equal(view(reopened, REOPEN, next)[0], 1100, 'the period after, then ' + (amount || 'gone'));
  }
});

test('the New Year mortgage stays due while its payment is pending and is paid once it has posted', () => {
  // 2000 - 200 - 300 = 1500, whether the 300 is still held for the mortgage or has paid it.
  const row = { payee: mortgage.payee, category: 513 };
  assert.deepEqual(page(world(NEW_YEAR, reopeningMonday, [mortgage], [paid(reopeningMonday, 300, { ...row, id: 641070, pending: true })]), NEW_YEAR), [1500, []]);
  everywhere(NEW_YEAR, F.addDays(reopeningMonday, 1), [mortgage], [paid(reopeningMonday, 300, { ...row, id: 641071 })], 1500, ['mortgage']);
});

test('a grocery purchase filed to Budget cannot pay a closed-day bill by merchant alone', () => {
  // 1500 - (400 + 120) groceries - 120 still due.
  everywhere(CHRISTMAS, REOPEN, [closed], [paid(REOPEN, 120, { category: 'Groceries' })], 860, []);
});

test('a matched card repayment cannot also pay a closed-day bill', () => {
  // 1500 - 400 groceries - 120 still due - 120 paid out to the card.
  const debit = paid(REOPEN, 120, { notes: 'card payment: Invented card' });
  const receipt = paid(REOPEN, -120, { providerAccountId: 9004, account: 'card-a', payee: 'PAYMENT - THANK YOU' });
  const w = world(CHRISTMAS, REOPEN, [closed], [debit, receipt]);
  w.accounts.push({ id: 'card-a', providerId: 9004, role: 'revolving-credit', collection: 'debts', label: 'Invented card', value: 500 });
  w.debts = [{ id: 'card-a', label: 'Invented card', structure: 'Revolving', balance: 500, rate: 0, limit: 2000 }];
  assert.deepEqual(page(w, CHRISTMAS), [860, []]);
});

test('a later equal unlinked credit leaves the reopened bill due once the credit is observed', () => {
  const creditDay = '2026-12-30';
  // 1500 - 400 groceries - 120 paid + 120 back - 120 still due, as if nothing had been paid. One purchase has the credit's payee, account and
  // category, so it gives that payment back (#2785, the owner's answer of Dec 5). Before that rule the credit counted nothing: 860. The bill stays due.
  everywhere(CHRISTMAS, creditDay, [closed], [paid(REOPEN), paid(creditDay, -120)], 980, []);
});

// The server works each reading out again from its own copy and keeps it only when both are the same, also in their order (live-plan.js). A bill that
// a closed day moved is found by another path in the copy, so it must not matter which path found it, nor what other bill was paid off its day.
const phone = bill('phone', '2026-12-05', 70, { postingDateRule: undefined, payeePattern: 'Invented phone', lunchMoneyRecurringIds: ['7009'],
  linkedFrom: '2026-10-09', requiredPostingEvidence: 'posted' }, { payee: 'Invented phone' });
const phonePaid = date => paid(date, 70, { payee: phone.payee, raw: { recurring_id: 7009 } });

test('the server keeps the reading of every household above, with a linked bill paid off its day beside it', async t => {
  let input;
  const { existsSync, readFileSync } = fs;
  t.mock.method(fs, 'existsSync', file => file === Observer.DEFAULT_IDENTITY || existsSync(file));
  t.mock.method(fs, 'readFileSync', (file, ...args) => file === Observer.DEFAULT_IDENTITY ? JSON.stringify(input.identity) : readFileSync(file, ...args));
  t.mock.method(Observer, 'loadLiveAccountMap', () => input.accountMap);
  t.mock.method(Observer, 'resolveLiveCredential', async () => ({ token: 'invented-test-token' }));
  t.mock.method(Observer, 'fetchLunchMoneyLive', async () => structuredClone({ ...input.payload, provider: 'lunchmoney', accounts: input.payload.plaid_accounts }));
  const env = { ATLAS_LIVE_OVERLAY: 'live' };
  const refused = [];
  let beside = 0;
  for (const [start, asOf, bills, rows, previous] of households) for (const order of ['as listed', 'turned round']) {
    const due = F.addDays(start, 4), paidOn = F.addDays(start, 1), before = F.addDays(due, -30);
    const w = world(start, asOf, [...bills, { ...phone, day: Number(due.slice(-2)) }], [...rows, phonePaid(paidOn)],
      [...(previous.length ? previous : bills.map(row => previousPayment(row, start))), phonePaid(before)]);
    w.windowStart = F.addDays(before, -10);
    w.transactions.push(H.lm({ id: 639000, ...phonePaid(before) }));
    if (order === 'turned round') w.transactions.reverse();
    input = captureInput(w);
    let kept;
    const fresh = await Live.applyForServer(input.data, env, { onObservation(value) { kept = value; } });
    const ids = fresh.liveOverlay.currentPeriodActuals.representedActuals.map(row => row.id);
    if (ids.includes('phone') && bills.some(row => ids.includes(row.id))) beside += 1;
    if (!kept.qualified || !kept.evidence) { refused.push([asOf, order, ids.join()]); continue; }
    const restarted = await Live.applyForServer(input.data, env, { evidence: JSON.parse(JSON.stringify(kept.evidence)) });
    assert.deepEqual(restarted, fresh, asOf + ' after a restart, rows ' + order);
  }
  assert.deepEqual(refused, [], 'readings the server refuses');
  assert.ok(beside > 20, 'most households hold both kinds of payment: ' + beside);
});

test('the bill of a closed day stands where its payment stands in the reading, as every other bill does', () => {
  const start = NEW_YEAR, bills = [bill('water', NEW_YEAR), { ...phone, day: 5 }];
  const settled = rows => {
    const w = world(start, '2027-01-12', bills, rows);
    w.windowStart = '2026-11-20';
    w.transactions.push(H.lm({ id: 639000, ...phonePaid('2026-12-05') }));
    const ids = H.dataOf(w).data.liveOverlay.currentPeriodActuals.representedActuals.map(row => row.id);
    assert.ok(ids.includes('payroll'));
    return ids.filter(id => id !== 'payroll');
  };
  const early = phonePaid('2027-01-02'), reopened = paid(reopeningMonday);
  // The phone payment of December 5 is the last row of the reading.
  assert.deepEqual(settled([early, reopened]), ['phone', 'water', 'phone']);
  assert.deepEqual(settled([reopened, early]), ['water', 'phone', 'phone']);
});

// #2568: the household's 2027 calendar extends only the reopening lane, not
// merchant inference. 1500 salary - 400 groceries - 120 bill = 980. An
// unproved second debit costs another 120, even before the period closes.
for (const [holiday, start, due, posted] of [
  ['Family Day', '2027-02-12', '2027-02-13', '2027-02-16'],
  ['BC Day', '2027-07-30', '2027-07-31', '2027-08-03'],
]) {
  for (const [name, rule, evidence, expected, ids] of [
    ['exact note', exactNote, { notes: 'bill paid: Invented water' }, 980, ['water']],
    ['recurring link', recurring, { raw: { recurring_id: 7001 } }, 980, ['water']],
    ['no proof', {}, {}, 860, []],
    ['wrong bill note', exactNote, { notes: 'bill paid: Invented other' }, 860, []],
  ]) test(`#2568 ${holiday}: ${name}`, () => {
    everywhere(start, posted, [bill('water', due, 120, rule)], [paid(posted, 120, evidence)], expected, ids);
  });
}

test('#2568 provincial reopening does not move a bill to a later pay period', () => {
  // With both grocery pools spent, unproved debit is spending in the later
  // period (980). A proved bill belongs to its original period (980; next 1100).
  // Anchor the fixture to an invented Monday payday, the holiday itself.
  const start = '2027-02-01', next = '2027-02-15', posted = '2027-02-16';
  for (const [note, expected, ids] of [[undefined, 980, []], ['bill paid: Invented water', 1100, ['water']]]) {
    H.resetCaptures();
    const w = world(start, posted, [bill('water', '2027-02-13', 120, exactNote)], [paid(posted, 120, { notes: note }),
      paid(next, 400, { account: 'chequing-b', category: 'Groceries', payee: 'Invented grocer' })]);
    w.income[0].anchor = start;
    const { data, error } = H.dataOf(w);
    assert.equal(error, null);
    assert.deepEqual(view(data, posted, start), [980, ids]);
    assert.deepEqual(view(data, posted, next), [expected, []]);
  }
});
