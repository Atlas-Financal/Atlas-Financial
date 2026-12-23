'use strict';

// One invented household for the details a finished pay period keeps. The feed, the settings and the clock are the launch
// test's own (test/release-replay/world.js); only the journal of what moved is this one. Amounts are cents.
//
// HAND is worked out by hand from the lines. It uses no Atlas code.
//
// Loaded with --require inside the refresh worker too, so the worker reads this journal and never a private file.
const path = require('node:path');

const DAY = 86400000;
const addDays = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);

const OPENING = '2026-10-22';
const PERIODS = [
  { n: 1, name: 'A', start: '2026-10-23', end: '2026-11-05' }, // saved by the code before this change
  { n: 2, name: 'B', start: '2026-11-06', end: '2026-11-19' }, // its second pay never came
  { n: 3, name: 'C', start: '2026-11-20', end: '2026-12-03' }, // a purchase of Dec 2 reaches the ledger on Dec 6
  { n: 4, name: 'D', start: '2026-12-04', end: '2026-12-17' }, // the open one
];
const OPEN = { bills: 120000, spend: 6000, second: 4000, savings: 80000,
  travel: 0, cashback: 0, emerald: 90000, triangle: 50000, amazon: 40000, line: 300000 };
const OWED = new Set(['travel', 'cashback', 'emerald', 'triangle', 'amazon', 'line']);
const TARGETS = { Groceries: 30000, Restaurants: 8000, Fuel: 7000, Household: 5000, Pets: 4000 };
const targetsOn = day => ({ ...TARGETS, Groceries: day >= '2026-12-05' ? 36000 : day >= '2026-11-24' ? 32000 : 30000 });
const GOALS = [
  { id: 'roof', label: 'Invented roof', due: '2027-03-31', amount: 400000 },
  { id: 'piano', label: 'Invented piano', due: '2027-09-30', amount: 300000 },
];
const PAY = { main: 200000, mid: 90000, end: 95000 };
const BILLS = {
  mortgage: { amount: 90000, every: 'payday' }, gym: { amount: 2000, every: 'payday' }, streaming: { amount: 1500, day: 2 },
  gas: { amount: 8000, day: 10 }, internet: { amount: 6000, day: 17 }, insurance: { amount: 11000, day: 26 }, water: { amount: 4500, day: 28 },
};
const MINIMUMS = {
  line: { amount: 4000, day: 1 }, travel: { amount: 2500, day: 8 }, emerald: { amount: 3500, day: 9 },
  cashback: { amount: 2000, day: 14 }, triangle: { amount: 3000, day: 15 }, amazon: { amount: 3000, day: 17 },
};

const LINES = [];
let id = 710100;
const add = (d, what, amount, from, to, more = {}) => LINES.push({ id: id += 2, d, what, amount, from, to, ...more });
const buy = (d, amount, from, cat, more) => add(d, 'buy', amount, from, null, { cat, ...more });
const bill = (d, name, due = d) => add(d, 'bill', BILLS[name].amount, 'bills', null, { bill: name, due });
const topup = (d, amount) => add(d, 'move', amount, 'bills', 'spend');
const sweep = (d, amount) => add(d, 'move', amount, 'bills', 'savings', { sweep: true });
const payCard = (d, amount, to, more) => add(d, 'cardpay', amount, 'bills', to, more);
const payday = (d, period, swept) => {
  add(d, 'pay', PAY.main, null, 'bills', { who: 'main', period });
  bill(d, 'mortgage'); bill(d, 'gym'); sweep(d, swept);
};
const secondPay = (d, amount, period, moved) => {
  add(d, 'pay', amount, null, 'second', { who: 'second', period });
  add(moved, 'move', amount, 'second', 'bills', { salaryMove: true });
};

payday('2026-10-23', 1, 50000);
buy('2026-10-24', 12010, 'travel', 'Groceries');
topup('2026-10-26', 12000);
bill('2026-10-26', 'insurance');
buy('2026-10-27', 5240, 'cashback', 'Fuel');
bill('2026-10-28', 'water');
buy('2026-10-29', 8815, 'spend', 'Groceries');
secondPay('2026-10-30', 95000, 1, '2026-11-02');
buy('2026-11-01', 4525, 'travel', 'Restaurants');
payCard('2026-11-02', 10000, 'travel');
payCard('2026-11-02', 5000, 'cashback');
payCard('2026-11-02', 4000, 'line', { minimum: true });
bill('2026-11-02', 'streaming');
buy('2026-11-04', 3110, 'spend', 'Household');

payday('2026-11-06', 2, 120000);
buy('2026-11-07', 14020, 'travel', 'Groceries');
buy('2026-11-09', 4890, 'cashback', 'Fuel');
payCard('2026-11-09', 3500, 'emerald', { minimum: true });
bill('2026-11-10', 'gas');
topup('2026-11-10', 9000);
buy('2026-11-11', 7500, 'spend', 'Groceries');
add('2026-11-12', 'deposit', 1200, null, 'spend', { period: 2 });
payCard('2026-11-12', 15000, 'travel');
payCard('2026-11-13', 6000, 'cashback');
payCard('2026-11-13', 3000, 'triangle', { minimum: true });
buy('2026-11-14', 6030, 'travel', 'Restaurants');
buy('2026-11-16', 2215, 'cashback', 'Pets');
payCard('2026-11-16', 3000, 'amazon', { minimum: true });
bill('2026-11-17', 'internet');

payday('2026-11-20', 3, 30000);
buy('2026-11-21', 21000, 'travel', 'Groceries');
buy('2026-11-25', 6110, 'cashback', 'Fuel');
bill('2026-11-26', 'insurance');
secondPay('2026-11-27', 94800, 3, '2026-11-30');
buy('2026-11-28', 3545, 'travel', 'Household');
bill('2026-11-30', 'water', '2026-11-28');
payCard('2026-11-30', 20000, 'travel');
payCard('2026-11-30', 5000, 'cashback');
payCard('2026-11-30', 10000, 'emerald');
payCard('2026-12-01', 4000, 'line', { minimum: true });
topup('2026-12-01', 4000);
buy('2026-12-01', 4320, 'spend', 'Restaurants');
bill('2026-12-02', 'streaming');
buy('2026-12-02', 2730, 'cashback', 'Groceries', { fromSeen: '2026-12-06' });

payday('2026-12-04', 4, 70000);
buy('2026-12-05', 9900, 'travel', 'Groceries');

const seenFrom = line => line.fromSeen || line.d;
const seenTo = line => line.toSeen || line.d;
function balance(account, day) {
  const sign = OWED.has(account) ? -1 : 1;
  return LINES.reduce((cents, line) => cents + (line.to === account && seenTo(line) <= day ? sign * line.amount : 0)
    - (line.from === account && seenFrom(line) <= day ? sign * line.amount : 0), OPEN[account]);
}

// By hand, as each period stood at its close. A null is a dash.
const HAND = {
  A: { surplus: 120000, total: 295000, budgetSpent: 33700 },
  B: { surplus: 30000, main: 200000, second: null, other: 1200, credit: 9500, savings: 250000, target: 54000, budgetSpent: 34655,
    cards: { travel: [20050, 15000], cashback: [7105, 6000], emerald: [0, 3500], triangle: [0, 3000], amazon: [0, 3000], line: [0, 0] } },
  C: { surplus: 70000, main: 200000, second: 94800, other: 0, credit: 14000, savings: 280000, target: 56000, budgetSpent: 34975,
    cards: { travel: [24545, 20000], cashback: [6110, 5000], emerald: [0, 10000], triangle: [0, 0], amazon: [0, 0], line: [0, 4000] } },
};
// The Dec 2 purchase of 27.30 on Cash Back, seen from Dec 6.
const LATE = { from: '2026-12-06', card: 'cashback', spent: 8840, budgetSpent: 37705, was: 34975 };

module.exports = { OPENING, PERIODS, OPEN, OWED, TARGETS, targetsOn, GOALS, PAY, BILLS, MINIMUMS, LINES, HAND, LATE, addDays, seenFrom, seenTo, balance };

// The launch test's world reads its journal by name; here that name is this file.
const REPLAY = path.join(__dirname, '..', 'release-replay');
const journal = path.join(REPLAY, 'journal.js');
if (!require.cache[journal]) {
  require.cache[journal] = { id: journal, filename: journal, path: REPLAY, loaded: true, children: [], paths: [], exports: module.exports };
  require(path.join(REPLAY, 'world.js'));
}
