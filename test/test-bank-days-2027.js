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

const exactNote = { lunchMoneyItemNames: ['Invented water'] };
const recurring = { lunchMoneyRecurringIds: ['7001'] };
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

test('incumbent ordinary and federal bill dates unchanged', () => {
  const rows = [
    ['ordinary weekend', '2027-01-29','2027-02-06','2027-02-08',{},{},[[980,['water']],[980,['water']]]],
    ['federal new year unproved','2027-01-01','2027-01-01','2027-01-04',{},{},[[980,[]],[860,[]]]],
    ['federal new year proved','2027-01-01','2027-01-01','2027-01-04',exactNote,{notes:'bill paid: Invented water'},[[980,['water']],[980,['water']]]],
    ['federal Good Friday unproved','2027-03-26','2027-03-26','2027-03-29',{},{},[[980,[]],[860,[]]]],
  ];
  for (const [name,start,due,posted,rule,evidence,want] of rows) {
    const b=[bill('water',due,120,rule)], tx=[paid(posted,120,evidence)];
    H.resetCaptures();
    const current=page(world(start,posted,b,tx),start), next=F.addDays(start,14), finished=page(world(start,next,b,tx),start);
    assert.deepEqual([current,finished],want,name);
    console.log('CONTROL',name,JSON.stringify([current,finished]));
  }
});

// A debit already allocated on an ordinary due day is never freed again by the new fallback.
test('provincial second payment is not hidden by reopening',()=>{
 const start='2027-02-12',due='2027-02-13',posted='2027-02-16',note={notes:'bill paid: Invented water'};
 everywhere(start,posted,[bill('water',due,120,exactNote)],[paid(due,120,note),paid(posted,120,note)],860,['water']);
});
