'use strict';

// The hand-kept journal of one invented household, Oct 23 2026 to Jan 15 2027.
//
// This file uses NO Atlas code. It is written the way a person keeps a chequebook: what moved, from where, to where,
// on what day, and why. Amounts are cents. Everything is invented.
//
// `expected(day)` is what the page should say that evening, worked out from the lines below by the owner's money rules:
//
//   Surplus = Income - Bills - Mortgage - Budget - Credit - card payments nobody can name yet
//     Income    planned pay until the deposit posts, then the posted amount. Small deposits count when they land.
//     Bills     every bill due in the period: planned amount until paid, then what it really cost, nothing left owing.
//               The phone bill always comes in two pieces, so the rest is held until the second piece arrives.
//     Budget    one pot: the larger of total budgeted and total spent, while the period is open. Once it has ended, what was
//               spent and nothing more: the unspent part is let go (docs/PRIVATE_PERIOD_HISTORY.md, "What a captured close
//               is, and what it is not": "Once the period has ended, Forecast deducts what was actually spent").
//     Credit    for each card, the larger of (its purchases plus interest and fees this period) and its minimum, less what
//               Budget already counts (its purchases, and a fee the ledger files as spending). A minimum paid from Savings
//               is given back.
//               Money counts when it leaves (the owner, Dec 21): on a card being paid down, whatever Bills paid it this
//               period counts this period. A minimum paid in an earlier period counted there and is not held again when due.
//     Unnamed   a card payment with no note lowers Surplus in full until the note arrives.
//     Line      a line of credit payment reads like a transfer between own accounts; only its note calls it a payment. It is
//               never neutral: it lowers Surplus once, in full, in the period it leaves, with or without the note.
//     Closed    a saved close keeps what the page said on its last evening, except that the unspent Budget is let go. A name, a
//               note or a bill piece that arrives later changes nothing in it; the money counts in the period it leaves. Only a
//               late purchase is added (see closed()).
//   Tagged goal purchases are paid by Savings, so they are in the goal and not in Budget.
//
// HAND at the bottom is typed by hand from the lines, not computed. test/release-replay/run.js checks the two agree
// before Atlas is started, so a slip in either is caught without Atlas having a say.

// SETTLED BY THE OWNER, Dec 21: true. "If the account that we're judging for a surplus or deficit has money that leaves it,
// then it should count towards that surplus or deficit."
// A pay-down card's minimum is 55.00 and the household pays 175.00 from Bills with a note.
//   true   the whole 175.00 comes off Surplus
//   false  only the 55.00 minimum does
// This one line flips it; the hand totals for period 4 hold both answers.
const EXTRA_PAYMENT_LOWERS_SURPLUS = true;

const DAY = 86400000;
const addDays = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);

const OPENING = '2026-10-22'; // balances at the end of this day; the journal starts the next morning
const PERIODS = [
  { n: 1, start: '2026-10-23', end: '2026-11-05' },
  { n: 2, start: '2026-11-06', end: '2026-11-19' },
  { n: 3, start: '2026-11-20', end: '2026-12-03' },
  { n: 4, start: '2026-12-04', end: '2026-12-17' },
  { n: 5, start: '2026-12-18', end: '2026-12-31' },
  { n: 6, start: '2027-01-01', end: '2027-01-14' },
  { n: 7, start: '2027-01-15', end: '2027-01-28' }, // its first day only
];
const LAST_DAY = '2027-01-15'; // one more payday morning, to see period 6 close and its early minimum not held again
const BEFORE = { start: '2026-10-09', end: '2026-10-22' }; // never saved; only its sweep is known

// What each account holds, or each card owes, at the opening.
const OPEN = {
  bills: 90000, spend: 2000, second: 5000, savings: 150000,
  travel: 0, cashback: 0, emerald: 180000, triangle: 210000, amazon: 260000, line: 900000,
};
const OWED = new Set(['travel', 'cashback', 'emerald', 'triangle', 'amazon', 'line']);

const TARGETS = { Groceries: 40000, Restaurants: 12000, Fuel: 10000, Household: 8000, Pets: 10000 }; // 800.00 a period
const TARGET_CHANGE = { from: '2027-01-05', Groceries: 45000 }; // Groceries 400 -> 450, so 850.00 for period 6
const targetsOn = day => (day >= TARGET_CHANGE.from ? { ...TARGETS, Groceries: TARGET_CHANGE.Groceries } : TARGETS);

const GOALS = [ // paid for in date order
  { id: 'trip', label: 'Invented trip', due: '2026-11-30', amount: 90000 },
  { id: 'tires', label: 'Invented tires', due: '2027-01-30', amount: 60000 },
  { id: 'camera', label: 'Invented camera', due: '2027-03-31', amount: 70000 },
];

const PAY = { main: 190000, mid: 125000, end: 130000 }; // main every second Friday; second pay on the 15th and month end
// Second pay planned in each period (none falls in period 6).
const SECOND_DUE = { 1: ['end', '2026-10-31'], 2: ['mid', '2026-11-15'], 3: ['end', '2026-11-30'], 4: ['mid', '2026-12-15'], 5: ['end', '2026-12-31'], 7: ['mid', '2027-01-15'] };

const BILLS = { // planned amount; day of month, or every payday
  mortgage: { amount: 110000, every: 'payday' }, gym: { amount: 2450, every: 'payday' },
  streaming: { amount: 1899, day: 2 }, phone: { amount: 8800, day: 3, pieces: 2 }, gas: { amount: 9600, day: 10 },
  internet: { amount: 7500, day: 17 }, hydro: { amount: 14000, day: 19 }, insurance: { amount: 14200, day: 26 }, water: { amount: 6400, day: 28 },
};
const MINIMUMS = { // card: amount, day of month due
  line: { amount: 7000, day: 1 }, travel: { amount: 2500, day: 8 }, emerald: { amount: 5500, day: 9 },
  cashback: { amount: 3000, day: 14 }, triangle: { amount: 4500, day: 15 }, amazon: { amount: 6000, day: 17 },
};

// ------------------------------------------------------------------ the lines
const LINES = [];
let id = 700100;
const add = (d, what, amount, from, to, more = {}) => LINES.push({ id: id += 2, d, what, amount, from, to, ...more });
const buy = (d, amount, from, cat, more) => add(d, 'buy', amount, from, null, { cat, ...more });
const bill = (d, name, amount, due, more) => add(d, 'bill', amount, 'bills', null, { bill: name, due, ...more });
const topup = (d, amount, more) => add(d, 'move', amount, 'bills', 'spend', more);
const sweep = (d, amount) => add(d, 'move', amount, 'bills', 'savings', { sweep: true });
const payCard = (d, amount, to, more) => add(d, 'cardpay', amount, 'bills', to, more);
const trip = (d, amount, from) => add(d, 'buy', amount, from, null, { cat: 'Travel', goal: 'trip' });
const secondPay = (d, amount, period, moved) => {
  add(d, 'pay', amount, null, 'second', { who: 'second', period });
  add(moved, 'move', amount, 'second', 'bills', { salaryMove: true });
};

// Period 1. Oct 23 to Nov 5
add('2026-10-23', 'pay', 190000, null, 'bills', { who: 'main', period: 1 });
bill('2026-10-23', 'mortgage', 110000, '2026-10-23');
bill('2026-10-23', 'gym', 2450, '2026-10-23');
sweep('2026-10-23', 31000);
buy('2026-10-23', 8420, 'travel', 'Groceries');
topup('2026-10-24', 4000);
buy('2026-10-26', 6135, 'spend', 'Groceries', { say: 'bought Saturday, posts Monday' });
buy('2026-10-26', 3840, 'spend', 'Restaurants', { say: 'bought Sunday, posts Monday; the account ends the day below zero' });
topup('2026-10-27', 6000);
buy('2026-10-27', 5710, 'cashback', 'Fuel');
buy('2026-10-28', 4500, 'spend', 'Pets');
bill('2026-10-28', 'insurance', 14200, '2026-10-26');
topup('2026-10-28', 4000);
topup('2026-10-28', 4000, { say: 'same amount, same day' });
bill('2026-10-29', 'water', 6400, '2026-10-28');
buy('2026-10-29', 9675, 'travel', 'Groceries');
buy('2026-10-30', 2830, 'cashback', 'Household');
secondPay('2026-10-30', 130000, 1, '2026-11-02');
topup('2026-10-31', 6000, { toSeen: '2026-11-01', say: 'one side shows a day before the other' });
buy('2026-11-01', 5215, 'travel', 'Restaurants', { pendingUntil: '2026-11-03' });
buy('2026-11-01', 4025, 'cashback', 'Groceries');
payCard('2026-11-02', 10000, 'travel');
payCard('2026-11-02', 10000, 'cashback', { say: 'same amount, same day, other card' });
payCard('2026-11-02', 7000, 'line', { minimum: true });
topup('2026-11-03', 4000);
buy('2026-11-03', 7390, 'spend', 'Groceries');
bill('2026-11-03', 'phone', 5000, '2026-11-03');
payCard('2026-11-03', 5500, 'emerald', { minimum: true, due: '2026-11-09', say: 'due next period, paid in this one' });
bill('2026-11-04', 'phone', 3800, '2026-11-03');
payCard('2026-11-04', 5000, 'travel');
bill('2026-11-05', 'streaming', 1899, '2026-11-02');
buy('2026-11-05', 4460, 'spend', 'Restaurants');

// Period 2. Nov 6 to Nov 19
add('2026-11-06', 'pay', 190000, null, 'bills', { who: 'main', period: 2 });
bill('2026-11-06', 'mortgage', 110000, '2026-11-06');
bill('2026-11-06', 'gym', 2450, '2026-11-06');
sweep('2026-11-06', 105000);
topup('2026-11-06', 20000);
buy('2026-11-06', 13245, 'travel', 'Groceries');
buy('2026-11-06', 6480, 'cashback', 'Fuel');
buy('2026-11-07', 8810, 'spend', 'Groceries');
buy('2026-11-08', 3210, 'travel', 'Household');
bill('2026-11-10', 'gas', 7120, '2026-11-10', { knownFrom: '2026-11-12', say: 'less than the 96.00 planned; linked two days later' });
buy('2026-11-10', 4125, 'spend', 'Restaurants');
payCard('2026-11-10', 15000, 'cashback', { named: '2026-11-12', toSeen: '2026-11-12', say: 'the card shows it only when the note arrives' });
buy('2026-11-11', 11860, 'cashback', 'Groceries', { pendingUntil: '2026-11-12' });
add('2026-11-12', 'deposit', 1500, null, 'spend', { period: 2 });
buy('2026-11-12', 12999, 'travel', 'Pets');
buy('2026-11-13', -3210, 'travel', 'Household', { say: 'the Nov 8 purchase came back; nothing links the two' });
payCard('2026-11-13', 4500, 'triangle', { minimum: true });
topup('2026-11-13', 10000);
buy('2026-11-14', 7635, 'cashback', 'Restaurants');
buy('2026-11-15', 9720, 'travel', 'Groceries');
buy('2026-11-16', 10845, 'spend', 'Household');
payCard('2026-11-16', 6000, 'amazon', { minimum: true });
secondPay('2026-11-16', 125300, 2, '2026-11-17');
bill('2026-11-17', 'internet', 7500, '2026-11-17');
add('2026-11-17', 'buy', 7500, 'bills', null, { cat: 'Unexplained', say: 'e-transfer out, no note' });
buy('2026-11-18', 8315, 'cashback', 'Groceries');
bill('2026-11-19', 'hydro', 14000, '2026-11-19', { say: 'the day before payday' });
payCard('2026-11-19', 10000, 'travel', { named: '2026-11-21', toSeen: '2026-11-21', say: 'the note arrives in the next period, and so does the card side' });

// Period 3. Nov 20 to Dec 3
add('2026-11-20', 'pay', 190000, null, 'bills', { who: 'main', period: 3, newDescription: true });
bill('2026-11-20', 'mortgage', 110000, '2026-11-20');
bill('2026-11-20', 'gym', 2450, '2026-11-20');
sweep('2026-11-20', 48000);
topup('2026-11-20', 15000);
buy('2026-11-20', 9130, 'travel', 'Groceries');
buy('2026-11-21', 5475, 'spend', 'Groceries');
buy('2026-11-22', 6005, 'cashback', 'Fuel');
trip('2026-11-23', 12000, 'travel');
trip('2026-11-23', 4850, 'travel');
trip('2026-11-23', 6225, 'travel');
trip('2026-11-23', 9560, 'spend');
topup('2026-11-24', 25000);
trip('2026-11-24', 3540, 'travel');
trip('2026-11-24', 18000, 'travel');
trip('2026-11-24', 2275, 'travel');
trip('2026-11-24', 6400, 'spend');
trip('2026-11-24', 7800, 'spend');
trip('2026-11-25', 7150, 'travel');
trip('2026-11-25', 7200, 'travel');
trip('2026-11-25', 5000, 'spend');
bill('2026-11-26', 'insurance', 14200, '2026-11-26');
secondPay('2026-11-26', 133740, 3, '2026-11-27');
add('2026-11-27', 'cardpay', 61240, 'savings', 'travel', { goal: 'trip', say: 'the eight trip purchases on the card' });
add('2026-11-27', 'move', 28760, 'savings', 'bills', { goal: 'trip', say: 'the four trip purchases on debit' });
buy('2026-11-27', 3680, 'spend', 'Restaurants');
buy('2026-11-28', 10240, 'cashback', 'Groceries');
bill('2026-11-30', 'water', 6400, '2026-11-28');
topup('2026-11-30', 10000);
buy('2026-11-30', 6215, 'spend', 'Pets');
payCard('2026-11-30', 10000, 'travel');
payCard('2026-11-30', 10000, 'cashback');
payCard('2026-12-01', 7000, 'line', { minimum: true, noted: '2026-12-02', say: 'the note arrives a day later; the money has gone either way' });
buy('2026-12-01', 4790, 'spend', 'Groceries', { recat: ['2026-12-21', 'Restaurants'] });
bill('2026-12-02', 'streaming', 1899, '2026-12-02');
bill('2026-12-02', 'phone', 5000, '2026-12-03');
buy('2026-12-02', 3333, 'travel', 'Household', { lateNote: '2026-12-21' });
buy('2026-12-03', 2995, 'cashback', 'Restaurants');

// Period 4. Dec 4 to Dec 17
add('2026-12-04', 'pay', 190000, null, 'bills', { who: 'main', period: 4 });
bill('2026-12-04', 'mortgage', 110000, '2026-12-04');
bill('2026-12-04', 'gym', 2450, '2026-12-04');
bill('2026-12-04', 'phone', 3800, '2026-12-03', { say: 'the second piece, after payday' });
sweep('2026-12-04', 110000);
buy('2026-12-04', 14020, 'travel', 'Groceries');
buy('2026-12-04', 6640, 'cashback', 'Fuel');
topup('2026-12-05', 15000);
buy('2026-12-05', 7510, 'spend', 'Groceries');
buy('2026-12-06', 8825, 'cashback', 'Restaurants');
buy('2026-12-07', 14995, 'travel', 'Pets');
add('2026-12-07', 'interest', 2318, 'emerald', null, { say: 'inside the 55.00 minimum, so it holds nothing more' });
buy('2026-12-08', 6100, 'spend', 'Household');
payCard('2026-12-08', 5500, 'emerald', { minimum: true, automatic: true });
add('2026-12-09', 'reversed', 5500, 'emerald', 'bills', { minimum: true, say: 'the automatic minimum bounced back' });
buy('2026-12-09', 12735, 'cashback', 'Groceries');
secondPay('2026-12-10', 125000, 4, '2026-12-11');
payCard('2026-12-10', 20000, 'travel');
payCard('2026-12-10', 15000, 'cashback');
bill('2026-12-11', 'gas', 10475, '2026-12-10', { ledgerSaysMissing: true });
buy('2026-12-11', 7260, 'travel', 'Restaurants');
payCard('2026-12-11', 2000, 'triangle', { minimum: true });
topup('2026-12-12', 10000);
buy('2026-12-12', 5850, 'spend', 'Pets');
payCard('2026-12-13', 5500, 'emerald', { minimum: true });
payCard('2026-12-14', 12000, 'emerald', { say: 'extra, on top of the minimum' });
payCard('2026-12-14', 2500, 'triangle', { minimum: true });
buy('2026-12-14', 12000, 'cashback', 'Yearly fee');
buy('2026-12-15', 6430, 'travel', 'Groceries');
buy('2026-12-16', 4110, 'cashback', 'Groceries', { fromSeen: '2026-12-20', say: 'the ledger shows it after the period closed' });
payCard('2026-12-17', 6000, 'amazon', { minimum: true, say: 'the day before payday' });

// Period 5. Dec 18 to Dec 31
add('2026-12-18', 'pay', 190000, null, 'bills', { who: 'main', period: 5 });
bill('2026-12-18', 'mortgage', 110000, '2026-12-18');
bill('2026-12-18', 'gym', 2450, '2026-12-18');
bill('2026-12-18', 'internet', 7500, '2026-12-17', { say: 'due the last day of period 4, posts on payday' });
sweep('2026-12-18', 54000);
buy('2026-12-18', 7020, 'spend', 'Groceries', { fromSeen: '2026-12-19', say: 'the spending account is a day behind' });
buy('2026-12-19', 11890, 'travel', 'Groceries');
topup('2026-12-19', 10000);
buy('2026-12-20', 4775, 'cashback', 'Restaurants');
add('2026-12-20', 'interest', 1240, 'triangle', null, { fromSeen: '2026-12-28', say: 'typed in by hand eight days later' });
buy('2026-12-21', 5000, 'travel', 'Fuel', { hold: true, goneFrom: '2026-12-23', say: 'a hold that drops' });
bill('2026-12-21', 'hydro', 13360, '2026-12-19');
buy('2026-12-22', 3960, 'spend', 'Household');
buy('2026-12-23', 5320, 'travel', 'Fuel', { say: 'the real charge, under a new number' });
buy('2026-12-24', 9510, 'cashback', 'Groceries');
buy('2026-12-27', 3125, 'spend', 'Restaurants');
bill('2026-12-28', 'water', 6400, '2026-12-28');
payCard('2026-12-28', 15000, 'travel');
payCard('2026-12-28', 15000, 'cashback');
bill('2026-12-29', 'insurance', 14200, '2026-12-26');
buy('2026-12-29', 8400, 'travel', 'Pets');
buy('2026-12-30', 5845, 'cashback', 'Groceries');
secondPay('2026-12-30', 130000, 5, '2026-12-31');
add('2026-12-31', 'pay', 190000, null, 'bills', { who: 'main', period: 6, early: '2027-01-01' });

// Period 6. Jan 1 to Jan 14 (Jan 1 is a holiday, so the automatic debits post on Monday Jan 4)
sweep('2027-01-01', 100000);
buy('2027-01-01', 6610, 'travel', 'Groceries');
buy('2027-01-01', 4990, 'cashback', 'Fuel');
topup('2027-01-02', 10000);
buy('2027-01-03', 2740, 'spend', 'Restaurants');
bill('2027-01-03', 'phone', 5000, '2027-01-03');
bill('2027-01-04', 'mortgage', 110000, '2027-01-01');
bill('2027-01-04', 'gym', 2450, '2027-01-01');
bill('2027-01-04', 'streaming', 1899, '2027-01-02');
payCard('2027-01-04', 7000, 'line', { minimum: true });
bill('2027-01-05', 'phone', 3800, '2027-01-03');
buy('2027-01-05', 8165, 'spend', 'Groceries');
buy('2027-01-07', 4520, 'travel', 'Household');
add('2027-01-08', 'cardpay', 5500, 'savings', 'emerald', { minimum: true, say: 'this minimum is paid from Savings' });
buy('2027-01-09', 5880, 'cashback', 'Restaurants');
topup('2027-01-10', 8000);
bill('2027-01-11', 'gas', 9600, '2027-01-10');
payCard('2027-01-11', 2500, 'triangle', { minimum: true, due: '2027-01-15', say: 'due next period, first piece' });
buy('2027-01-11', 3600, 'spend', 'Pets');
payCard('2027-01-12', 10000, 'travel');
payCard('2027-01-12', 10000, 'cashback');
buy('2027-01-13', 10935, 'travel', 'Groceries');
payCard('2027-01-14', 2000, 'triangle', { minimum: true, due: '2027-01-15', say: 'second piece, the day before payday' });

// Jan 15: the next payday. No sweep this time, so period 6 keeps its own surplus.
add('2027-01-15', 'pay', 190000, null, 'bills', { who: 'main', period: 7 });
bill('2027-01-15', 'mortgage', 110000, '2027-01-15');
bill('2027-01-15', 'gym', 2450, '2027-01-15');

// ------------------------------------------------------------------ arithmetic
const sum = (rows, f = r => r.amount) => rows.reduce((total, row) => total + f(row), 0);
const periodOf = day => PERIODS.find(p => day >= p.start && day <= p.end) || null;
const seenFrom = line => line.fromSeen || line.d;
const seenTo = line => line.toSeen || line.d;
const sideSeen = (line, side, day) => (side === 'from' ? seenFrom(line) : seenTo(line)) <= day && !(line.goneFrom && line.goneFrom <= day);
const counts = (line, day) => sideSeen(line, line.from ? 'from' : 'to', day);

// What the bank shows for one account that evening. A pending charge has not moved the bank's balance yet.
function balance(account, day) {
  let cents = OPEN[account];
  const sign = OWED.has(account) ? -1 : 1;
  for (const line of LINES) {
    if (line.hold || (line.pendingUntil && line.pendingUntil > day)) continue;
    if (line.to === account && sideSeen(line, 'to', day)) cents += sign * line.amount;
    if (line.from === account && sideSeen(line, 'from', day)) cents -= sign * line.amount;
  }
  return cents;
}

const dueIn = (period, dayOfMonth) => {
  for (let day = period.start; day <= period.end; day = addDays(day, 1)) if (Number(day.slice(8)) === dayOfMonth) return day;
  return null;
};

function expected(day, period = periodOf(day), purchasesSeen = day) {
  const upTo = day > period.end ? period.end : day;
  const inPeriod = line => line.d >= period.start && line.d <= period.end;
  const lines = LINES.filter(line => counts(line, line.what === 'buy' ? purchasesSeen : day));
  // A payment outside the bill's past payments and more than 10% off its plan is not that bill until the ledger says so.
  const notYetKnown = line => line.what === 'bill' && line.knownFrom > day;

  // Income
  const main = sum(lines.filter(l => l.what === 'pay' && l.who === 'main' && l.period === period.n)) || PAY.main;
  const secondDue = SECOND_DUE[period.n];
  const second = secondDue ? sum(lines.filter(l => l.what === 'pay' && l.who === 'second' && l.period === period.n)) || PAY[secondDue[0]] : 0;
  const other = sum(lines.filter(l => l.what === 'deposit' && l.period === period.n));

  // Bills due in the period, by the period they are due in
  const bills = {};
  for (const [name, term] of Object.entries(BILLS)) {
    const due = term.every === 'payday' ? period.start : dueIn(period, term.day);
    if (!due) continue;
    const pieces = lines.filter(l => l.what === 'bill' && l.bill === name && l.due === due && !notYetKnown(l));
    const paid = sum(pieces);
    const settled = pieces.length >= (term.pieces || 1);
    bills[name] = { due, paid, left: settled ? 0 : term.amount - paid, amount: settled ? paid : term.amount };
  }
  const mortgage = bills.mortgage.amount;
  const billRows = Object.fromEntries(Object.entries(bills).filter(([name]) => name !== 'mortgage'));
  const billTotal = sum(Object.values(billRows));
  const billPaid = sum(Object.values(billRows), r => r.paid);

  // Budget: one pot
  // Money that left with nothing to say what it was for is spending until it is known.
  const spending = lines.filter(l => ((l.what === 'buy' && !l.goal) || notYetKnown(l)) && inPeriod(l))
    .map(l => (l.what === 'bill' ? { ...l, cat: 'Unexplained' } : l));
  const spentBy = {};
  for (const line of spending) spentBy[line.cat] = (spentBy[line.cat] || 0) + line.amount;
  const spent = sum(spending);
  const targets = targetsOn(upTo);
  const target = sum(Object.values(targets), cents => cents);
  const budget = Math.max(target, spent);

  // Credit
  const credit = {}, minimums = {}, charged = {}; // charged: all the card was used for, goal purchases and interest included
  let unnamed = 0;
  for (const card of OWED) {
    const term = MINIMUMS[card];
    const dueDay = dueIn(period, term.day);
    const paidEarlier = sum(LINES.filter(l => l.what === 'cardpay' && l.to === card && l.minimum && l.due === dueDay && l.d < period.start));
    const minimum = dueDay ? Math.max(0, term.amount - paidEarlier) : 0;
    const paid = lines.filter(l => l.what === 'cardpay' && l.to === card && inPeriod(l) && !l.goal && (!l.named || l.named <= day));
    const back = sum(lines.filter(l => l.what === 'reversed' && l.from === card && inPeriod(l)));
    const fromChequing = sum(paid.filter(l => l.from !== 'savings')) - back;
    const fromSavings = sum(paid.filter(l => l.from === 'savings'));
    const bought = sum(spending.filter(l => l.from === card));
    const interest = sum(lines.filter(l => l.what === 'interest' && l.from === card && inPeriod(l)));
    const daily = card === 'travel' || card === 'cashback';
    let held = Math.max(bought + interest, minimum) - fromSavings;
    // What left Bills counts when it left. A daily card's payments repay purchases Budget has already counted.
    const left = EXTRA_PAYMENT_LOWERS_SURPLUS ? fromChequing : sum(paid.filter(l => l.from !== 'savings' && l.minimum)) - back;
    if (!daily) held = Math.max(held, left);
    held -= bought;
    credit[card] = Math.max(0, held);
    minimums[card] = { due: minimum, paid: Math.min(minimum, fromChequing + fromSavings) };
    charged[card] = { spent: sum(lines.filter(l => (l.what === 'buy' || l.what === 'interest') && l.from === card && inPeriod(l))), 
      paidBack: sum(lines.filter(l => l.what === 'cardpay' && l.to === card && inPeriod(l) && (!l.named || l.named <= day))) - back }; // the goal's own payment too
    unnamed += sum(lines.filter(l => l.what === 'cardpay' && l.to === card && inPeriod(l) && l.named && l.named > day));
  }
  const creditTotal = sum(Object.values(credit), cents => cents);

  const income = main + second + other;
  const surplus = income - billTotal - mortgage - budget - creditTotal - unnamed;
  return { period, income: { main, second, other, total: income }, bills: { rows: billRows, total: billTotal, paid: billPaid }, mortgage,
    budget: { target, targets, spent, spentBy, line: budget }, credit: { cards: credit, minimums, charged, total: creditTotal, unnamed }, surplus };
}

// What a closed period's page says on any later day: its last evening with the unspent Budget let go, plus a purchase that
// reached the ledger late. `surplus` is the period's own; the page shows the payday sweep instead when there was one.
function closed(period, day) {
  const e = expected(period.end, period, day), { line, spent } = e.budget;
  return { ...e, budget: { ...e.budget, line: spent }, surplus: e.surplus + line - spent };
}

// What a closed period shows as its Surplus: the sweep made on the next payday. With no sweep, the surplus it closed with.
function closedSurplus(period, day) {
  const swept = LINES.filter(l => l.sweep && l.d === addDays(period.end, 1) && l.d <= day);
  if (swept.length) return sum(swept);
  return period.n ? closed(period, period.end).surplus : null;
}

// Savings, poured into the goals in date order. A finished goal claims nothing more.
function savings(day) {
  const stock = balance('savings', day);
  let left = stock;
  const goals = {};
  for (const goal of GOALS) {
    const spent = sum(LINES.filter(l => l.what === 'buy' && l.goal === goal.id && counts(l, day)));
    const need = Math.max(0, goal.amount - spent);
    const set = Math.min(need, left);
    left -= set;
    goals[goal.id] = { goal: goal.amount, spent, funded: spent + set, done: spent >= goal.amount };
  }
  // Goal purchases another account paid for and Savings has not repaid yet are owed, so that money is not free either.
  const bought = sum(LINES.filter(l => l.what === 'buy' && l.goal && counts(l, day))), repaid = sum(LINES.filter(l => l.what !== 'buy' && l.goal && l.from === 'savings' && counts(l, day)));
  return { stock, goals, unallocated: left - (bought - repaid) };
}

// ------------------------------------------------------------------ typed by hand, last evening of each period (Jan 15 for period 7)
const HAND = {
  // income 1,900.00 + 1,300.00; bills 24.50 + 142.00 + 64.00 + 18.99 + 88.00; spent 622.00 is under 800.00
  // line of credit 70.00, and Emerald's Nov 9 minimum of 55.00 left Bills on Nov 3: 125.00
  // 3,200.00 - 337.49 = 2,862.51; - 1,100.00 = 1,762.51; - 800.00 = 962.51; - 125.00 = 837.51
  1: { income: 320000, bills: 33749, mortgage: 110000, spent: 62200, budget: 80000, credit: 12500, unnamed: 0, surplus: 83751 },
  // income 1,900.00 + 1,253.00 + 15.00; bills 24.50 + 71.20 + 75.00 + 140.00; spent 1,015.34 is over 800.00
  // Triangle 45.00 + Amazon 60.00 = 105.00 (Emerald's 55.00 counted in period 1); the Nov 19 payment of 100.00 has no note yet
  // 3,168.00 - 310.70 = 2,857.30; - 1,100.00 = 1,757.30; - 1,015.34 = 741.96; - 105.00 = 636.96; - 100.00 = 536.96
  // On its first day, Nov 6: 1,900.00 + 1,250.00 - (24.50 + 96.00 + 75.00 + 140.00) - 1,100.00 - 800.00 - 105.00 = 809.50
  2: { income: 316800, bills: 31070, mortgage: 110000, spent: 101534, budget: 101534, credit: 10500, unnamed: 10000, surplus: 53696 },
  // income 1,900.00 + 1,337.40; bills 24.50 + 142.00 + 64.00 + 18.99 + 88.00 (38.00 of the phone still to come)
  // spent 518.63 is under 800.00; the 900.00 trip is Savings' own; line of credit 70.00
  // 3,237.40 - 337.49 - 1,100.00 - 800.00 - 70.00
  // The line of credit payment, by day (LINE_DAYS below). Every bill counts at its planned amount, 337.49 in all.
  //   Nov 30, not paid yet:       70.00 held for the minimum.  3,237.40 - 337.49 - 1,100.00 - 800.00 - 70.00 = 929.91
  //   Dec 1, paid, no note yet:   the same 70.00 has left, once: not 0.00 (neutral), not 140.00 (held and unnamed). 929.91
  //   Dec 2, the note arrives:    nothing moves. 929.91.  The line owes 8,930.00 on Nov 30 and 8,860.00 on both days
  3: { income: 323740, bills: 33749, mortgage: 110000, spent: 51863, budget: 80000, credit: 7000, unnamed: 0, surplus: 92991 },
  // income 1,900.00 + 1,250.00; bills 24.50 + 104.75 + 75.00; spent 1,023.65 (the 41.10 of Dec 16 is not in the ledger yet)
  // Emerald: interest 23.18 is under the 55.00 minimum, so 55.00; paid 55.00 - 55.00 + 55.00 + 120.00 = 175.00
  // Triangle 45.00, Amazon 60.00
  // switch on:  175.00 + 45.00 + 60.00 = 280.00;  3,150.00 - 204.25 - 1,100.00 - 1,023.65 - 280.00 = 542.10
  // switch off:  55.00 + 45.00 + 60.00 = 160.00;  3,150.00 - 204.25 - 1,100.00 - 1,023.65 - 160.00 = 662.10
  4: { income: 315000, bills: 20425, mortgage: 110000, spent: 102365, budget: 102365, unnamed: 0,
    ...(EXTRA_PAYMENT_LOWERS_SURPLUS ? { credit: 28000, surplus: 54210 } : { credit: 16000, surplus: 66210 }) },
  // income 1,900.00 + 1,300.00 (the 1,900.00 of Dec 31 is January's); bills 24.50 + 133.60 + 142.00 + 64.00; spent 598.45
  // Triangle: nothing bought, interest 12.40, no minimum due in these days, nothing of it in Budget: 12.40
  // 3,200.00 - 364.10 - 1,100.00 - 800.00 - 12.40
  5: { income: 320000, bills: 36410, mortgage: 110000, spent: 59845, budget: 80000, credit: 1240, unnamed: 0, surplus: 92350 },
  // income 1,900.00; bills 24.50 + 18.99 + 88.00 + 96.00; spent 474.40 is under 850.00
  // line of credit 70.00; Emerald: larger of 0.00 charged and 55.00 minimum, less the 55.00 Savings paid: 0.00
  // Triangle's Jan 15 minimum left Bills early in two pieces, 25.00 + 20.00: 45.00. Credit 70.00 + 45.00 = 115.00
  // 1,900.00 - 227.49 = 1,672.51; - 1,100.00 = 572.51; - 850.00 = -277.49; - 115.00 = -392.49
  6: { income: 190000, bills: 22749, mortgage: 110000, spent: 47440, budget: 85000, credit: 11500, unnamed: 0, surplus: -39249 },
  // Its first day, Jan 15. Planned: income 1,900.00 + 1,250.00; bills 24.50 + 75.00 + 140.00 + 142.00 + 64.00 = 445.50
  // Triangle's 45.00 was paid last period, so 0.00; Amazon 60.00
  // 3,150.00 - 445.50 = 2,704.50; - 1,100.00 = 1,604.50; - 850.00 = 754.50; - 60.00 = 694.50
  7: { income: 315000, bills: 44550, mortgage: 110000, spent: 0, budget: 85000, credit: 6000, unnamed: 0, surplus: 69450 },
};

// The two workings agree, no account the household keeps in credit runs dry, and every line has one meaning.
// Typed by hand. Nov 2 and Jan 4 are the normal months, with the note from the start.
//   Nov 2: 3,200.00 (the second pay's 1,300.00 is in) - 337.49 - 1,100.00 - 800.00 - 70.00 = 892.51. The line owes 8,930.00
//   Jan 4: 1,900.00 - bills (24.50 + 18.99 + 88.00 + 96.00 = 227.49) - 1,100.00 - 800.00 (850.00 starts Jan 5)
//          - Credit (70.00 + Emerald's 55.00) = -352.49
//          The line owes 8,790.00
const LINE_DAYS = { '2026-11-02': [7000, 89251, 893000], '2026-11-30': [7000, 92991, 893000], '2026-12-01': [7000, 92991, 886000],
  '2026-12-02': [7000, 92991, 886000], '2027-01-04': [12500, -35249, 879000] };

// Gas, typed by hand. Its six past payments were all 96.00 and 71.20 is more than 10% under the plan, so on Nov 10 and 11 the
// bare 71.20 is not the gas bill: gas still holds 96.00, and the 71.20 is spending nobody has explained, inside the 800.00.
//   bills 24.50 + 96.00 + 75.00 + 140.00 = 335.50.  Credit 105.00, and 150.00 to a card not named until Nov 12
//   3,150.00 - 335.50 - 1,100.00 - 800.00 - 105.00 - 150.00 = 659.50
//   Nov 12, linked and named: income + 15.00; bills 310.70.  3,165.00 - 310.70 - 1,100.00 - 800.00 - 105.00 = 849.30
const GAS_DAYS = { '2026-11-10': [33550, 65950], '2026-11-11': [33550, 65950], '2026-11-12': [31070, 84930] };

// The closed pages, typed by hand: bills paid, all bills, unnamed, Travel paid back, Budget line, closing Savings, Surplus (the
// payday sweep; period 6 has none and keeps its own), and the period's own surplus, before any sweep.
// The Budget line of an ended period is what was spent (docs/PRIVATE_PERIOD_HISTORY.md, "What a captured close is, and what it
// is not"). Added up from the purchases above, by category; the own surplus is income - bills - 1,100.00 - spent - Credit - unnamed:
//   1  groceries 356.45 + restaurants 135.15 + fuel 57.10 + pets 45.00 + household 28.30 = 622.00, not the 800.00 budgeted
//      3,200.00 - 337.49 - 1,100.00 - 622.00 - 125.00 = 1,015.51
//   2  groceries 519.50 + restaurants 117.60 + fuel 64.80 + pets 129.99 + household 108.45 + unexplained 75.00 = 1,015.34
//      3,168.00 - 310.70 - 1,100.00 - 1,015.34 - 105.00 - 100.00 = 536.96
//   3  groceries 296.35 + restaurants 66.75 + fuel 60.05 + pets 62.15 + household 33.33 = 518.63, not 800.00
//      3,237.40 - 337.49 - 1,100.00 - 518.63 - 70.00 = 1,211.28
//   4  groceries 406.95 + restaurants 160.85 + fuel 66.40 + pets 208.45 + household 61.00 + the fee 120.00 = 1,023.65
//      3,150.00 - 204.25 - 1,100.00 - 1,023.65 - 280.00 = 542.10 (662.10 with the switch off); 41.10 less from Dec 20
//   5  groceries 342.65 + restaurants 79.00 + fuel 53.20 + pets 84.00 + household 39.60 = 598.45, not 800.00
//      3,200.00 - 364.10 - 1,100.00 - 598.45 - 12.40 = 1,125.05
//   6  groceries 257.10 + restaurants 86.20 + fuel 49.90 + pets 36.00 + household 45.20 = 474.40, not 850.00
//      1,900.00 - 227.49 - 1,100.00 - 474.40 - 115.00 = -16.89
// Also:
//   2  the Nov 19 payment stays unnamed 100.00 and Travel paid back 0.00, whatever Nov 21 says
//   3  phone 50.00 paid, 38.00 left: 24.50 + 142.00 + 64.00 + 18.99 + 50.00 = 299.49 of 337.49. The 38.00 leaves in period 4
//      Travel 612.40 from Savings for the trip + 100.00 = 712.40
//   4  internet not paid: 24.50 + 104.75 = 129.25 of 204.25. The 75.00 leaves in period 5
//      Budget 1,023.65, and 1,064.75 from Dec 20 with the late 41.10
const CLOSED = {
  1: [33749, 33749, 0, 15000, 62200, 181000, 105000, 101551], 2: [31070, 31070, 10000, 0, 101534, 286000, 48000, 53696],
  3: [29949, 33749, 0, 71240, 51863, 244000, 110000, 121128], 4: [12925, 20425, 0, 20000, 102365, 354000, 54000, EXTRA_PAYMENT_LOWERS_SURPLUS ? 54210 : 66210],
  5: [36410, 36410, 0, 15000, 59845, 408000, 100000, 112505], 6: [22749, 22749, 0, 10000, 47440, 502500, -1689, -1689],
};
const LATE = { period: 4, from: '2026-12-20', budget: 106475, was: 102365 };

// A payment on an everyday card larger than what that card bought this period. Settled: a payment from Bills that repays
// purchases an earlier period already counted takes nothing off again. That holds only while the card still owes such
// purchases, so the self-check works out what each card carried into the period. Typed by hand:
//   Nov 30 and Dec 1: Travel bought 91.30 and was paid 100.00, so 8.70 more; it carried in 83.10 + 359.64 - 100.00 = 342.74.
//     Credit is the line of credit's 70.00.   Surplus 929.91
//   Dec 28 and 29: Cash Back bought 47.75 + 95.10 = 142.85 and was paid 150.00, so 7.15 more; it carried in
//     25.65 + 342.90 - 150.00 + 192.40 - 100.00 + 443.10 - 150.00 = 604.05.   Credit 12.40, Surplus 923.50
const REPAYS_EARLIER = {
  '2026-11-30': { card: 'travel', extra: 870, carried: 34274, credit: 7000, surplus: 92991 }, '2026-12-01': { card: 'travel', extra: 870, carried: 34274, credit: 7000, surplus: 92991 },
  '2026-12-28': { card: 'cashback', extra: 715, carried: 60405, credit: 1240, surplus: 92350 }, '2026-12-29': { card: 'cashback', extra: 715, carried: 60405, credit: 1240, surplus: 92350 },
};
// What an everyday card has bought and not repaid, goal purchases aside, over the days from..to.
const unrepaid = (card, day, from, to) => {
  const seen = LINES.filter(l => !l.goal && l.d >= from && l.d <= to && counts(l, day));
  return sum(seen.filter(l => l.what === 'buy' && l.from === card)) - sum(seen.filter(l => l.what === 'cardpay' && l.to === card && !(l.named > day)));
};

function selfCheck() {
  const problems = [];
  const same = (what, typed, got) => { if (String(typed) !== String(got)) problems.push(`${what}: typed ${typed}, worked out ${got}`); };
  for (const [day, typed] of Object.entries(GAS_DAYS)) { const e = expected(day); same('gas on ' + day, typed, [e.bills.total, e.surplus]); }
  for (const period of PERIODS.filter(p => p.end < LAST_DAY)) for (let day = addDays(period.end, 1); day <= LAST_DAY; day = addDays(day, 1)) {
    const e = closed(period, day), typed = [...CLOSED[period.n]];
    if (period.n === LATE.period && day >= LATE.from) { typed[4] = LATE.budget; typed[7] -= 4110; }
    same(`closed period ${period.n} on ${day}`, typed, [e.bills.paid, e.bills.total, e.credit.unnamed, e.credit.charged.travel.paidBack, e.budget.line,
      savings(period.end).stock, closedSurplus(period, day), e.surplus]);
  }
  for (const day of ['2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27']) same('unallocated on ' + day, 114000, savings(day).unallocated);
  for (const [day, typed] of Object.entries(REPAYS_EARLIER)) {
    const e = expected(day), { start } = periodOf(day);
    same('payment beyond this period on ' + day, [typed.extra, typed.carried, typed.credit, typed.surplus],
      [-unrepaid(typed.card, day, start, day), unrepaid(typed.card, day, '0000', addDays(start, -1)), e.credit.total, e.surplus]);
  }
  // The same on every other day: no everyday card is paid more than it owes for purchases. A payment counts once it is named; until
  // then it lowers Surplus in full. (Nov 10: 150.00 against 90.45 owed. Named on Nov 12, when 118.60 more makes 209.05 owed.)
  for (let day = PERIODS[0].start; day <= LAST_DAY; day = addDays(day, 1)) for (const card of ['travel', 'cashback'])
    if (unrepaid(card, day, '0000', day) < 0) problems.push(`${card} is paid more than it ever bought on ${day}`);
  for (const [day, [credit, surplus, owes]] of Object.entries(LINE_DAYS)) {
    const e = expected(day), got = [e.credit.total, e.surplus, balance('line', day)];
    if (e.credit.unnamed || String(got) !== String([credit, surplus, owes])) problems.push(`line of credit on ${day}: typed ${[credit, surplus, owes]}, worked out ${got}, unnamed ${e.credit.unnamed}`);
  }
  for (const period of PERIODS) {
    const e = expected(period.end, period), h = HAND[period.n];
    const got = { income: e.income.total, bills: e.bills.total, mortgage: e.mortgage, spent: e.budget.spent, budget: e.budget.line,
      credit: e.credit.total, unnamed: e.credit.unnamed, surplus: e.surplus };
    for (const key of Object.keys(h)) if (h[key] !== got[key]) problems.push(`period ${period.n} ${key}: typed ${h[key]}, worked out ${got[key]}`);
  }
  if (expected('2026-11-06').surplus !== 80950) problems.push('Nov 6 surplus: typed 80950, worked out ' + expected('2026-11-06').surplus);
  for (let day = PERIODS[0].start; day <= LAST_DAY; day = addDays(day, 1)) {
    for (const account of ['bills', 'second', 'savings']) if (balance(account, day) < 0) problems.push(`${day} ${account} is ${balance(account, day)}`);
  }
  const trips = sum(LINES.filter(l => l.goal === 'trip' && l.what === 'buy'));
  if (trips !== 90000 || LINES.filter(l => l.goal === 'trip' && l.what === 'buy').length !== 12) problems.push('the trip is not twelve purchases of 900.00');
  return problems;
}

module.exports = { EXTRA_PAYMENT_LOWERS_SURPLUS, OPENING, PERIODS, LAST_DAY, BEFORE, OPEN, OWED, TARGETS, TARGET_CHANGE, targetsOn, GOALS, PAY, SECOND_DUE, BILLS, MINIMUMS,
  LINES, HAND, LATE, addDays, periodOf, balance, expected, closed, closedSurplus, savings, selfCheck, seenFrom, seenTo };

if (require.main === module) {
  const problems = selfCheck();
  for (const p of problems) console.log('JOURNAL  ' + p);
  console.log(problems.length ? 'The journal does not agree with itself.' : 'The journal agrees with the hand totals in every period.');
  for (let day = OPENING; day <= LAST_DAY; day = addDays(day, 7))
    console.log(day, Object.keys(OPEN).map(a => a + ' ' + (balance(a, day) / 100).toFixed(2)).join('  '));
  process.exitCode = problems.length ? 1 : 0;
}
