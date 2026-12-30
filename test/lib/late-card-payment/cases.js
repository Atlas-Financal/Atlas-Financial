'use strict';
/* The households of test-late-card-payment-*.js with every figure worked out by hand, before anything was played: money that left Bills for a card
 * comes off once, in the period it left; a saved period stays as it was saved, so what its record does not hold comes off in the running one.
 * hand = [ending, ended, running, finished, [after running, after finished]] (household.js). December's 40 is `late` where the ledger lists it only
 * after December was saved. `waits`: just as right, where a save waits for a pending row. null = not judged here: the figure is wrong for another reason, on main as well, and says so beside it. Invented figures only. */
const { pay, buy, BILLS, WEEKLY, SAVINGS, CARD, CARD2, PAY_DOWN, LOC } = require('./household');
const LATE = '2027-01-02', late = { from: LATE }, due = (...minimums) => ({ minimums }), nameless = (row, notes = null) => ({ ...row, notes });
const DAILY = Array.from({ length: 10 }, (_, i) => '2027-01-' + String(i + 1).padStart(2, '0')); // both savers try every day
const quiet = [800, 800], usual = [800, 800, 760, 760, quiet];
// A payment the ledger lists again on January 4 under a new id, as `next` says; the first row is gone from then on.
const again = (amount, next, date = '2026-12-28') => [...pay(CARD, amount, date, { until: '2027-01-04' }, { receipt: { until: null } }),
  { ...pay(CARD, amount, date, { id: 910001, from: '2027-01-04' })[0], ...next }];
const rows = [
  ['the save comes after the row', pay(CARD, 40, '2026-12-30', late), [800, 760, 800, 800, quiet], { saves: ['2027-01-02'] }],
  ['the save comes before the row', pay(CARD, 40, '2026-12-30', late), usual],
  ['the save comes before the row, listed January 5', pay(CARD, 40, '2026-12-30', { from: '2027-01-05' }), usual],
  ['pending in December, posted January 4 as a new row, December saved without it',
    [...pay(CARD, 40, '2026-12-30', { pending: true, until: '2027-01-04' }, { receipt: null }), ...pay(CARD, 40, '2026-12-30', { id: 910001, from: '2027-01-04' })], [760, 800, 760, 760, quiet], { saves: DAILY, seen: '2027-01-11', waits: [760, 760, 800, 800, quiet] }], // pending counts while December runs (OD-056)
  ['the feed of Bills stands still until January 3', pay(CARD, 40, '2026-12-30', { from: '2027-01-03' }), [800, 760, 800, 800, quiet],
    { stale: { from: '2026-12-30', to: '2027-01-03' }, saves: DAILY, seen: '2027-01-11' }],
  ['on the card December 30, the debit January 4', pay(CARD, 40, '2026-12-30', { from: '2027-01-04' }, { receipt: { from: '2026-12-30' } }), usual],
];
const kinds = [
  ['a card being paid down', pay(PAY_DOWN, 40, '2026-12-30', late), usual],
  ['the line of credit', pay(LOC, 40, '2026-12-30', late), usual],
  ['no note, the card shows it', [nameless(pay(CARD, 40, '2026-12-30', late)[0]), pay(CARD, 40, '2026-12-30', late)[1]], usual],
  ['no note, no card shows it', [nameless(pay(CARD, 40, '2026-12-30', late)[0])], usual],
  ['two late, 40 and 15.25', [...pay(CARD, 40, '2026-12-30', late), ...pay(CARD2, 15.25, '2026-12-29', late)], [800, 800, 744.75, 744.75, quiet]],
  ['listed only on January 20, after January was saved too', pay(CARD, 40, '2026-12-30', { from: '2027-01-20' }), [800, 800, 800, 800, [760, 760]]],
  ['one listed January 5, one January 20', [...pay(CARD, 40, '2026-12-30', { from: '2027-01-05' }), ...pay(CARD, 30, '2026-12-29', { from: '2027-01-20' })], [800, 800, 760, 760, [770, 770]]],
  ['25 in time, 40 late', [...pay(CARD, 25, '2026-12-22'), ...pay(CARD, 40, '2026-12-30', late)], [775, 775, 760, 760, quiet]],
  ['30 more in January', [...pay(CARD, 40, '2026-12-30', late), ...pay(CARD, 30, '2027-01-06')], [800, 800, 730, 730, quiet]],
  ['80 bought in January', [...pay(CARD, 40, '2026-12-30', late), buy(CARD, 80, '2027-01-05')], [800, 800, 680, 680, quiet]],
  ['80 bought in December, 100 paid late', [buy(CARD, 80, '2026-12-20'), ...pay(CARD, 100, '2026-12-30', late)], [720, 720, 780, 780, quiet]],
];
// Where a cure could take off too much. Nothing late, or less than it looks.
const attacks = [
  ['listed again under a new id', again(40, {}), [760, 760, 800, 800, quiet]],
  ['listed again under a new id, a day earlier', again(40, { date: '2026-12-27' }), [760, 760, 800, 800, quiet]],
  ['listed again as 45: 5 more left', again(40, { amount: 45 }), [760, 760, 795, 795, quiet]],
  ['listed again as 30: a saved period gives nothing back', again(40, { amount: 30 }), [760, 760, 800, 800, quiet]],
  ['it repays 80 the Budget counted in December', [buy(CARD, 80, '2026-12-20'), ...pay(CARD, 80, '2026-12-30', late)], [720, 720, 800, 800, quiet]],
  ['it repays 80 the Budget counted the period before', [buy(CARD, 80, '2026-12-10'), ...pay(CARD, 80, '2026-12-30', late)], [800, 800, 800, 800, quiet]],
  ['Savings pays', pay(CARD, 40, '2026-12-30', late, { from: SAVINGS }), [800, 800, 800, 800, quiet]],
  ['two equal ones on one day, one in time', [...pay(CARD, 40, '2026-12-28'), ...pay(CARD, 40, '2026-12-28', late)], [760, 760, 760, 760, quiet]],
  ['two equal ones on one day, both in time', [...pay(CARD, 40, '2026-12-28'), ...pay(CARD, 40, '2026-12-28')], [720, 720, 800, 800, quiet]],
  ['a reading without its rows, then with them again', pay(CARD, 40, '2026-12-28').flatMap((row, i) => [{ ...row, id: 910001 + i, until: '2027-01-05' }, { ...row, id: 910001 + i, from: '2027-01-06', created: '2026-12-28' }]), [760, 760, 800, 800, quiet]],
  ['80 bought and paid in time, the purchase is gone in January', [buy(CARD, 80, '2026-12-20', { until: '2027-01-03' }), ...pay(CARD, 80, '2026-12-22')], [720, 720, 800, 800, quiet]],
  ['the same, and the payment is listed again', [buy(CARD, 80, '2026-12-20', { until: '2027-01-03' }), ...again(80, {}, '2026-12-22')], [720, 720, 800, 800, quiet]],
  ['a payment without a note in time, a noted one late', [nameless(pay(CARD, 40, '2026-12-22', {}, { receipt: null })[0]), ...pay(CARD, 40, '2026-12-30', late)], [760, 760, 760, 760, quiet]],
  ['the note is written in January', [{ ...nameless(pay(CARD, 40, '2026-12-22')[0]), id: 910001, until: '2027-01-03' }, { ...pay(CARD, 40, '2026-12-22')[0], id: 910001, from: '2027-01-03', created: '2026-12-22' }, pay(CARD, 40, '2026-12-22')[1]], [760, 760, 800, 800, quiet]],
  ['filed as groceries, in January as a payment', [{ ...pay(CARD, 40, '2026-12-22')[0], notes: null, cat: 'Groceries', id: 910001, until: '2027-01-03' }, { ...pay(CARD, 40, '2026-12-22')[0], id: 910001, from: '2027-01-03', created: '2026-12-22' }], [760, 760, 800, 800, quiet]],
  ['a minimum of 40 due January 5, paid December 31, late', [...pay(CARD, 40, '2026-12-05'), ...pay(CARD, 40, '2026-12-31', late)], usual, due([CARD, 5, 40])],
  ['the same on the line of credit', [...pay(LOC, 40, '2026-12-05'), ...pay(LOC, 40, '2026-12-31', late), ...pay(LOC, 40, '2027-01-05')], [800, 800, 720, 720, quiet], due([LOC, 5, 40])],
  ['a minimum of 40 due January 5, 100 paid December 31, late', [...pay(CARD, 40, '2026-12-05'), ...pay(CARD, 100, '2026-12-31', late)], [800, 800, 700, 700, quiet], due([CARD, 5, 40])],
  ['a purchase of 40 late on a card paid 40 in time: the payment repays it', [...pay(CARD, 40, '2026-12-22'), buy(CARD, 40, '2026-12-30', late)], [760, null, 800, 800, quiet]], // saved 760; December's page then shows 720
  ['80 bought and paid in December, back on January 5', [buy(CARD, 80, '2026-12-20'), ...pay(CARD, 80, '2026-12-22'), { ...buy(CARD, 80, '2027-01-05'), amount: -80 }], [720, 720, 800, 880, quiet]],
  ['late, and back in Bills on January 6', [...pay(CARD, 40, '2026-12-30', late), { ...pay(CARD, 40, '2027-01-06')[0], amount: -40 }, { ...pay(CARD, 40, '2027-01-06')[1], amount: 40 }], [800, 800, null, 800, quiet]], // January shows 760 until it ends
  ['late, and back the next day, late too', [...pay(CARD, 40, '2026-12-30', late), ...pay(CARD, 40, '2026-12-31', late).map(row => ({ ...row, amount: -row.amount }))], [800, 800, 800, 800, quiet]],
  ['one in time, one late, one of them back in January', [...pay(CARD, 40, '2026-12-28'), ...pay(CARD, 40, '2026-12-30', late), ...pay(CARD, 40, '2027-01-06').map(row => ({ ...row, amount: -row.amount }))], [760, 760, null, 800, quiet]], // as above
  ['groceries of 40 out of Bills late: that is not card money', [{ ...buy(BILLS, 40, '2026-12-30', late) }], [800, null, 800, 800, quiet]], // saved 800; December's page then shows 760
];
// December's Surplus was moved to Savings on or after payday: the amount moved is what December closed with.
const moved = (amount, date) => [[BILLS, amount, 'TFR-TO ACCT'], [SAVINGS, -amount, 'TFR-FR ACCT']].map(([acct, n, text]) => ({ acct, date, amount: n, payee: 'AB987 ' + text, cat: 'Transfer' }));
const four = pay(CARD, 40, '2026-12-30', { from: '2027-01-04' });
const transfers = [
  ['800 moved on payday, 40 late: the 40 was not left', [...moved(800, '2027-01-01'), ...four], usual],
  ['760 moved on payday, 40 late: it was left out already', [...moved(760, '2027-01-01'), ...four], [800, 760, 800, 800, quiet]],
  ['800 moved on January 3, 40 late', [...moved(800, '2027-01-03'), ...four], usual],
  ['760 moved on January 3, 40 late', [...moved(760, '2027-01-03'), ...four], [800, null, 800, 800, quiet]], // saved 800, then corrected to 760
  ['700 moved, 40 late: 100 stayed behind', [...moved(700, '2027-01-01'), ...four], [800, 700, 800, 800, quiet]],
  ['760 moved, 40 paid in time', [...moved(760, '2027-01-01'), ...pay(CARD, 40, '2026-12-28')], [760, 760, 800, 800, quiet]],
];
// What the review of the first version found, and its neighbours. Two cards: the minimum of one is paid early and in time, another payment is late.
const early = [...pay(CARD2, 40, '2026-12-05'), ...pay(CARD2, 40, '2026-12-31')], minimum = due([CARD2, 5, 40]), other = pay(CARD, 40, '2026-12-30', late);
const pays25 = [...pay(PAY_DOWN, 25, '2026-12-08'), ...pay(PAY_DOWN, 25, '2026-12-16')], open30 = due([PAY_DOWN, 10, 25], [CARD2, 10, 30]);
const reviewed = [
  ['the minimum of one card early, as much late to another', [...early, ...other], [760, 760, 760, 760, quiet], minimum],
  ['the same, 25 late', [...early, ...pay(CARD, 25, '2026-12-30', late)], [760, 760, 775, 775, quiet], minimum],
  ['the same, nothing late', early, [760, 760, 800, 800, quiet], minimum],
  ['the early one goes to a card being paid down', [...pay(PAY_DOWN, 40, '2026-12-05'), ...pay(PAY_DOWN, 40, '2026-12-31'), ...other], [760, 760, 760, 760, quiet], due([PAY_DOWN, 5, 40])],
  ['both are late: the minimum of 40 and the 40', [...pay(CARD2, 40, '2026-12-05'), ...pay(CARD2, 40, '2026-12-31', late), ...other], [800, 800, 720, 720, quiet], minimum],
  ['the late one goes to the line of credit', [...early, ...pay(LOC, 40, '2026-12-30', late)], [760, 760, 760, 760, quiet], minimum],
  ['two are late, to two cards', [...early, ...other, ...pay(PAY_DOWN, 40, '2026-12-29', late)], [760, 760, 720, 720, quiet], minimum],
  // December 4 to 17 has no figure: its minimum of 30 was never paid (#2719). January is judged against itself: 745 without the late 100.
  ['a period without a figure, nothing late', pays25, [800, 800, 745, null, null], open30],
  ['a period without a figure, 100 late', [...pays25, ...pay(CARD, 100, '2026-12-30', late)], [800, 800, 645, null, null], open30],
  ['held as December 18, listed again as December 17', [...pay(CARD, 100, '2026-12-18', { until: '2027-01-04' }, { receipt: { until: null } }), { ...pay(CARD, 100, '2026-12-17', { id: 910001, from: '2027-01-04' })[0] }], [700, 700, 800, 800, quiet]],
  ['the same, on the card too', [...pay(CARD, 100, '2026-12-18', { until: '2027-01-04' }, { receipt: { until: '2027-01-04' } }), ...pay(CARD, 100, '2026-12-17', { from: '2027-01-04' })], [700, 700, 800, 800, quiet]],
  ['two real payments, one on each side of the payday, one late', [...pay(CARD, 100, '2026-12-18'), ...pay(CARD, 100, '2026-12-17', { from: '2027-01-04' })], [700, 700, 700, 700, quiet]],
  // Before the payment is listed its return stands alone on the card: December's last day is not judged.
  ['late, and its return listed in time', [...pay(CARD, 100, '2026-12-30', late), { ...pay(CARD, -100, '2026-12-31', {}, { receipt: null })[0] }, { acct: CARD, date: '2026-12-31', amount: 100, payee: 'PAYMENT REVERSAL', cat: 'Transfer' }], [null, 800, 800, 800, quiet]],
];
// A row of December that is listed only in April: too far back to be read again. Nothing breaks, and nothing comes off, as before.
const farBack = [
  ['a purchase from Bills', [...moved(800, '2027-01-01'), { ...buy(BILLS, 40, '2026-12-20', { from: '2027-04-02' }) }], [800, 800, 800]],
  ['a card payment', [...moved(800, '2027-01-01'), ...pay(CARD, 40, '2026-12-20', { from: '2027-04-02' })], [800, 800, 800]],
];
module.exports = { transfers, rows, kinds, attacks, reviewed, farBack };
