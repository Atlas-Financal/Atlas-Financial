'use strict';
// Manual 17.1, Amendments 3.8 and 3.11, and the owner's rule of Dec 10: a payment noted for a card, sent after a statement closed and by its due
// date, pays that statement's minimum, also from the pay period before and with the plain "card payment:" line alone. It comes off once, in the
// period it leaves, and pays nothing else. With the plain line alone it first repays what the card already had off for purchases, from this
// period or before (the rule of Dec 22): only what goes beyond them comes off, and all of it still counts toward the minimum. The bill's word, what is still owing and what Surplus holds say the same.
// The real refresh and the real page on the launch test's invented household. `node test/test-one-payment-one-job.js`
const path = require('node:path');
const { wholeCents } = require('./lib/whole-dollars');
process.env.ATLAS_REPLAY_ROOT = path.resolve(__dirname, '..');
const J = require('./release-replay/journal'), Atlas = require('./release-replay/atlas'), { readPage } = require('./release-replay/page');
const { World, say } = Atlas;

// That household has no minimum category for its two everyday cards.
const NAME = { travel: 'TD Travel Visa', cashback: 'TD Cash Back Visa', emerald: 'TD Emerald Flex' };
for (const card of ['travel', 'cashback']) {
  World.ACCOUNT[card].minimum = 'Minimum payment - ' + NAME[card];
  World.CATEGORIES.push({ ...World.CATEGORIES.find(c => c.name === World.ACCOUNT.emerald.minimum), id: Math.max(...World.CATEGORIES.map(c => c.id)) + 1, name: World.ACCOUNT[card].minimum });
}
const JOURNAL = [...J.LINES], CASHBACK_DUE = J.MINIMUMS.cashback.day;

// A payment from Bills. how: nothing (the plain "card payment:" line), 'YYYY-MM-DD' (both lines, naming that statement) or 'category'.
let id = 790100;
const pay = (d, amount, to, how, more) => ({ id: id += 2, d, what: 'cardpay', amount, from: more?.from || 'bills', to, how, minimum: how === 'category', ...more });
const without = (...gone) => JOURNAL.filter(l => !(l.what === 'cardpay' && gone.includes(l.d + ' ' + l.to)));
const T = '2026-11-30 travel', C = '2026-11-30 cashback';
// Statement records: the issuer's own figure, and through which day it had already counted payments.
const DUE = { travel: '08', emerald: '09', cashback: '14' }, PLANNED = { travel: 2500, emerald: 5500, cashback: 3000 };
const stated = more => ['2026-11', '2026-12'].flatMap(month => Object.keys(DUE).map(card => {
  const [minimum, read] = more?.[card + ' ' + month] || [PLANNED[card]], due = month + '-' + DUE[card];
  return { card, scheduledDate: due, dueDate: due, minimum: minimum / 100, currency: 'cad', confidence: 'confirmed', dateConfidence: 'confirmed', ...(read ? { paymentsReflectedThrough: read } : {}) };
}));
function household(day, records, closes) {
  const doc = World.canonical(day);
  if (closes) doc.debts.find(debt => debt.id === World.ACCOUNT.cashback.id).statementCloseDay = closes;
  for (const row of doc.plan.obligations) {
    const own = (records || []).filter(record => row.id === record.card + '-minimum').map(({ card, ...record }) => record);
    if (own.length) row.statementOccurrences = own;
  }
  return doc;
}

// By hand, journal.js. Statements close on the 20th. Before any payment for the next minimum:
//   Nov 5   837.51, the period from Oct 23     Dec 3   929.91, the period from Nov 20
// Before the minimums of Travel 25.00 and Cash Back 30.00:
//   Nov 6   809.50 (Emerald's 55.00 was paid on Nov 3)     Dec 4   894.50 (Emerald's 55.00 is off)
// Bought and still to repay when the plain payments are sent, by hand from journal.js:
//   Oct 23 to Nov 5: Travel 84.20 + 96.75 + 52.15 = 233.10, Cash Back 57.10 + 28.30 + 40.25 = 125.65
//   Nov 20 to Dec 3: Travel 91.30 + 33.33 = 124.63, Cash Back 60.05 + 102.40 + 29.95 = 192.40, and older ones; Emerald nothing
// Each case: what, the evening before payday [Surplus, still owing], payday [Surplus, still owing], the lines, the statement records.
const nov = (what, evening, payday, lines, more) => ({ what, days: [['2026-11-05', ...evening], ['2026-11-06', ...payday]], lines, ...more });
const dec = (what, evening, payday, lines, more) => ({ what, days: [['2026-12-03', ...evening], ['2026-12-04', ...payday]], lines, ...more });
const CASES = [];
for (const [form, how, records] of [['plain line, statement records', undefined, stated()], ['plain line, planned minimums', undefined, null],
  ['both lines', '2026-11-20', stated()], ['category', 'category', stated()]]) {
  const plain = !how; // it repays purchases that came off already
  CASES.push(dec(form + ': 25.00 and 30.00 after the close: 929.91' + (plain ? '' : ' - 55.00') + ', then 894.50', [plain ? 92991 : 87491, { travel: 0, cashback: 0 }], [89450, { travel: 0, cashback: 0 }],
    [...without(T, C), pay('2026-11-30', 2500, 'travel', how), pay('2026-11-30', 3000, 'cashback', how)], { records }));
  if (how !== 'category') CASES.push(dec(form + ': 20.00 of the 30.00, Emerald 40.00 of the 55.00: 929.91 - ' + (plain ? '40.00' : '60.00') + ', then 894.50 + 40.00 - 25.00 - 10.00',
    [plain ? 88991 : 86991, { travel: 2500, cashback: 1000, emerald: 1500 }], [89950, { travel: 2500, cashback: 1000, emerald: 1500 }],
    [...without(T, C), pay('2026-11-30', 2000, 'cashback', how), pay('2026-11-30', 4000, 'emerald', how)], { records }));
}
CASES.push(
  dec('100.00 on Cash Back, all of it repaid purchases, and Emerald 55.00: 929.91 - 55.00, then 894.50 + 55.00 - 25.00', [87491, { travel: 2500, cashback: 0, emerald: 0 }], [92450, { travel: 2500, cashback: 0, emerald: 0 }],
    [...without(T, C), pay('2026-11-30', 10000, 'cashback'), pay('2026-11-30', 5500, 'emerald')], { records: stated() }),
  dec('30.00 and Emerald 55.00 before the close: 929.91, then 894.50 - 55.00', [92991, { travel: 2500, cashback: 3000, emerald: 5500 }], [83950, { travel: 2500, cashback: 3000, emerald: 5500 }],
    [...without(T, C), pay('2026-11-18', 3000, 'cashback'), pay('2026-11-18', 5500, 'emerald')], { records: stated() }));
CASES.push(
  nov('Travel 100.00 and 50.00, Cash Back 100.00, all plain, all repaid purchases: 837.51, then 809.50', [83751, { travel: 0, cashback: 0 }], [80950, { travel: 0, cashback: 0 }], JOURNAL),
  nov('160.00 for Cash Back, 125.65 bought: 837.51 - 34.35, then 809.50', [80316, { cashback: 0 }], [80950, { cashback: 0 }],
    [...without('2026-11-04 travel', '2026-11-02 cashback'), pay('2026-11-02', 16000, 'cashback')]),
  // The issuer's figure of 60.00: with nothing said it is the statement's own; read on Dec 1 it had already counted the 40.00 of Nov 30.
  dec('40.00 of 60.00, repaid purchases: 929.91, then 894.50 - 20.00 - 30.00', [92991, { travel: 2000 }], [84450, { travel: 2000 }],
    [...without(T, C), pay('2026-11-30', 4000, 'travel')], { records: stated({ 'travel 2026-12': [6000] }) }),
  dec('the same 40.00, already in the 60.00 the issuer read on Dec 1: 929.91, then 894.50 - 60.00 - 30.00', [92991, { travel: 6000 }], [80450, { travel: 6000 }],
    [...without(T, C), pay('2026-11-30', 4000, 'travel')], { records: stated({ 'travel 2026-12': [6000, '2026-12-01'] }) }),
  // 40.00 + 35.00 meet the 60.00. All of the 35.00 repays what Travel bought in the period before (124.63 - 40.00 still open), which came off there:
  // nothing of it comes off again. Only Cash Back's 30.00 is held: 894.50 - 30.00 (#2525).
  { what: '40.00 of 60.00 and 35.00 on payday: 894.50 - 30.00', days: [['2026-12-04', 86450, { travel: 0 }]],
    lines: [...without(T, C), pay('2026-11-30', 4000, 'travel'), pay('2026-12-04', 3500, 'travel')], records: stated({ 'travel 2026-12': [6000] }) },
  { what: '30.00 on payday itself: 894.50 - 25.00, the 30.00 repay what is already counted (#2656, 46)', days: [['2026-12-04', 86950, { cashback: 0 }]], lines: [...without(T, C), pay('2026-12-04', 3000, 'cashback')], records: stated() },
  dec('a note naming the statement before: 929.91, then 894.50 - 55.00', [92991, { travel: 2500 }], [83950, { travel: 2500 }],
    [...without(T, C), pay('2026-11-30', 2500, 'travel', '2026-10-20')], { records: stated() }),
  // Emerald's 55.00 of Nov 9 was paid 15.00, so 40.00 is carried into the period from Nov 20.
  // Oldest first (lead's settled order): 40.00 of the 60.00 finishes the carried minimum and 20.00 pays the next 55.00.
  // The next card asks 35.00 once; both days add to 1,729.41 (each cent has one job).
  dec('60.00 with 40.00 carried and 55.00 next: 929.91 - 60.00, then 894.50 - 35.00', [86991, { emerald: 3500 }], [85950, { emerald: 3500 }],
    [...without('2026-11-03 emerald', T, C), pay('2026-11-09', 1500, 'emerald'), pay('2026-11-30', 6000, 'emerald')], { records: stated(), total: 86991 + 85950 }),
  dec('40.00 with 40.00 carried and 55.00 next, too little for the 55.00: 929.91 - 40.00, then 894.50 - 55.00', [88991, { emerald: 5500 }], [83950, { emerald: 5500 }],
    [...without('2026-11-03 emerald', T, C), pay('2026-11-09', 1500, 'emerald'), pay('2026-11-30', 4000, 'emerald')], { records: stated() }),
  // Savings takes nothing off Surplus (3.7), and what it paid is not held or asked for again.
  dec('Savings pays the 30.00: 929.91, then 894.50 - 25.00', [92991, { travel: 2500, cashback: 0 }], [86950, { travel: 2500, cashback: 0 }],
    [...without(T, C), pay('2026-11-30', 3000, 'cashback', undefined, { from: 'savings' })], { records: stated() }),
  dec('due on payday, 30.00 paid the day before, the card shows it two days later, repaid purchases: 929.91, then 894.50 - 25.00', [92991, { cashback: 0 }], [86950, { cashback: 0 }],
    [...without(T, C), pay('2026-12-03', 3000, 'cashback', undefined, { toSeen: '2026-12-05' })], { due: 4 }),
  dec('no card feed, by category', [89991, { cashback: 0 }], [86950, { cashback: 0 }],
    [...without(T, C), pay('2026-11-30', 3000, 'cashback', 'category', { toSeen: '2027-06-30' })], { records: stated() }),
  dec('no card feed, plain line, repaid purchases', [92991, { cashback: 0 }], [86950, { cashback: 0 }],
    [...without(T, C), pay('2026-11-30', 3000, 'cashback', undefined, { toSeen: '2027-06-30' })], { records: stated() }));

// Cash Back's 30.00 due Nov 18, its statement closed on Nov 10, both in the period from Nov 6. What was sent before that day pays none of it:
// the rest is carried into the period from Nov 20 once (OD-055). Nothing is bought on that card from Nov 20 on: purchases above
// what is carried would already hold it (3.8, the larger of the two).
const inside = ['2026-11-18', '2026-12-18'].map(date => ({ card: 'cashback', scheduledDate: date, dueDate: date, minimum: 30, currency: 'cad', confidence: 'confirmed', dateConfidence: 'confirmed' }));
for (const [what, hand, sent] of [['10.00 before the close and 20.00 after it: 929.91 - 10.00', 91991, [['2026-11-09', 1000], ['2026-11-12', 2000]]],
  ['all 30.00 before the close: 929.91 - 30.00', 89991, [['2026-11-09', 3000]]], ['all 30.00 after it: 929.91', 92991, [['2026-11-12', 3000]]]])
  CASES.push({ what, days: [['2026-12-03', hand, {}]], due: 18, closes: 10, records: inside,
    lines: [...without(T, C, '2026-11-02 cashback', '2026-11-10 cashback').filter(l => !(l.what === 'buy' && l.from === 'cashback' && l.d >= '2026-11-20')), ...sent.map(([d, amount]) => pay(d, amount, 'cashback'))] });

const owing = (view, card) => { const row = (view.bills || []).find(b => b.id === card + '-minimum' && !b.carriedRemainder);
  // Before its period opens a paid bill keeps the face of a planned one; its detail then says "Paid".
  return !row ? 'no row' : row.status === 'PAID' || row.householdPaymentStatus === 'paid' || row.minimumCoverage?.status === 'covered-by-payment' ? 0 : Math.round(100 * (row.remaining ?? NaN)); };
// What the card itself still asks for its minimum, on payday, before anything is bought.
const asked = (page, card) => Math.round(100 * (page.sandbox.StackCredit.line(page.context(), World.ACCOUNT[card].id)?.minimumRemainder?.amount ?? NaN));
const money = value => (Number.isFinite(value) ? (value / 100).toFixed(2) : String(value));
(async () => {
  let failures = 0, checks = 0;
  const feed = await World.provider(), only = process.argv[2];
  for (const { what, days, lines, records, due, total, closes } of require('./lib/case-share').share(CASES, row => row.what)) { let sum = 0; for (const [day, hand, left] of days) {
    if (only && !(what + ' ' + day).includes(only)) continue;
    J.LINES.splice(0, J.LINES.length, ...lines.filter(l => !(l.what === 'buy' && l.d === day && /-0[46]$/.test(day))));
    J.MINIMUMS.cashback.day = due || CASHBACK_DUE;
    const noted = new Map(lines.filter(l => /^\d/.test(l.how || '')).map(l => [l.id, `card payment: ${World.ACCOUNT[l.to].note}\nminimum: ${NAME[l.to]}, ${l.how} statement`]));
    feed.spoil({ transactions: rows => rows.map(row => (noted.has(row.id) ? { ...row, notes: noted.get(row.id) } : row)) });
    feed.day(day);
    const { data, error } = await Atlas.server(feed.base, Atlas.archive()).read(day, { history: false, canonical: household(day, records, closes) });
    const page = error ? null : await Atlas.loadStackPage({ data }), line = error ? null : readPage(page).lines.surplus;
    // The amount behind the printed line, to the cent; the line itself is in whole dollars (Dale, 2026-12-29).
    const open = page?.context(), figure = open?.recommendation.payPeriodViews.find(v => v.start === open.selectedPeriodKey)?.stackSummary?.surplus;
    const behind = figure?.amount ?? figure?.planningEstimate?.amount, shown = error ? error.message : Number.isFinite(behind) ? Math.round(behind * 100) : null;
    // The minimums fall in the period from payday on: the next one that evening, the running one the day after.
    const view = page?.context().recommendation.payPeriodViews.find(v => v.end >= day && v.start >= (day.endsWith('-05') ? '2026-11-06' : day.endsWith('-06') ? '2026-11-06' : '2026-12-04'));
    const wrong = [...(shown === hand ? [] : ['Surplus ' + money(shown)]), ...(error || line === (hand === null ? null : wholeCents(hand)) ? [] : ['the page prints ' + money(line)]),
      ...Object.entries(left).filter(([card, cents]) => !view || owing(view, card) !== cents).map(([card, cents]) => `${card} owing ${view ? money(owing(view, card)) : '-'} for ${money(cents)}`),
      ...(page && day.endsWith('-04') ? Object.entries(left).filter(([card, cents]) => asked(page, card) !== cents).map(([card, cents]) => `${card} card asks ${money(asked(page, card))} for ${money(cents)}`) : [])];
    sum += shown; if (total && day === days.at(-1)[0] && sum !== total) wrong.push(`both days ${money(sum)} for ${money(total)}`);
    checks++; if (wrong.length) failures++;
    say(`  ${wrong.length ? 'FAIL' : 'PASS'}  ${day}: ${what}: ${money(hand)}${wrong.length ? '  - ' + wrong.join(', ') : ''}`);
  } }
  await feed.close();
  say(failures ? `\n${failures} of ${checks} FAILED` : `\nAll ${checks} checks passed`);
  process.exit(failures ? 1 : 0);
})().catch(error => { say(error.stack); process.exit(1); });
