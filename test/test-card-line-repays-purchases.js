'use strict';
// A payment whose note names only the card first repays what was already bought on that card and not yet paid off, in an earlier period or
// in the same one (a planned bill charged to it too): that came off once, so nothing more does. Only what goes beyond it comes off. The
// whole payment still counts toward the next minimum when it left after that statement closed and by the due date (Amendments 3.8, 3.11).
// The one card rule (test/lib/cards-one-rule/RULE.md): a note that names the statement changes nothing of that (question 2 there); of an open
// minimum only the part above what the card is still owed for purchases is held; and a finished period holds nothing: it shows its Surplus
// and can be saved, whatever is still open, which goes on into the next one (OD-055). Everything invented, both kinds of card.
// Paydays Sep 25, Oct 9, Oct 23 and Nov 6; the statement closes on Oct 12, due on Nov 4. Every period starts at 850: pay 1,000, 150 spent.
// `node test/test-card-line-repays-purchases.js [words of a case]`; the table at the end is cash against what the periods take off.
const H = require('./acceptance/harness'), F = require('../public/forecast'), Live = require('../scripts/live-plan');
const History = require('../scripts/private-period-history'), Pg = require('../scripts/private-period-history-postgres');
const PAY = ['2026-09-25', '2026-10-09', '2026-10-23', '2026-11-06'], CARD = 9101, DUE = '2026-11-04';
const LINE = 'card payment: Travel Visa', BOTH = LINE + '\nminimum: TD Travel Visa, 2026-10-12 statement';
const sent = (date, amount, notes = LINE) => [{ account: 'chequing-a', amount, date, category: 'Transfer', payee: 'AB123 TFR-TO C/C', notes },
  { account: 'card', amount: -amount, date, category: 'Transfer', payee: 'PAYMENT - THANK YOU' }];
const received = (date, seen, amount) => sent(date, amount).map((row, i) => (i ? { ...row, date: seen } : row));
const returned = (date, amount) => [{ account: 'card', amount, date, category: 'Transfer', payee: 'PAYMENT REVERSED', raw: { original_name: 'PAYMENT REVERSED' } },
  { account: 'chequing-a', amount: -amount, date, category: 'Transfer', payee: 'PAYMENT REVERSED', notes: LINE }];
const bought = (date, amount) => ({ account: 'card', amount, date, category: 'Groceries', payee: 'Invented grocer' });

function input(day, { down, minimum, bill, rows, due = DUE, closeDay = 12, edit }) {
  const at = day + 'T17:00:00Z', w = H.baseWorld(day);
  w.income[0].amount = 1000;
  w.budget = w.budget.slice(0, 1); w.budget[0].plannedPayday = 150;
  w.debts = [{ id: 'travelvisa', label: 'Invented card', structure: 'Revolving', secured: false, balance: 500, pending: 0, rate: 0.2, limit: 5000, evidenceDate: day, ...(closeDay ? { statementCloseDay: closeDay } : {}) }];
  w.accounts.push({ id: 'travelvisa', providerId: CARD, role: 'revolving-credit', collection: 'debts', label: 'Invented card', value: 500, held: true, raw: { credit_limit: 5000 } });
  w.obligations = [{ id: 'invented-min', label: 'Invented minimum', debtId: 'travelvisa', effect: 'payment', frequency: 'once', date: due, amount: minimum, payingAccount: 'chequing-a', confidence: 'confirmed',
    statementOccurrences: [{ scheduledDate: due, dueDate: due, minimum, currency: 'cad', confidence: 'confirmed' }] }];
  if (bill) w.bills = [{ id: 'power', label: 'Invented electricity', amount: bill, frequency: 'monthly', day: 16, confidence: 'confirmed', payee: 'Invented electric',
    payingAccount: 'travelvisa', rule: { lunchMoneyRecurringIds: ['7733'] } }];
  const all = [...PAY.map(date => ({ date, amount: -1000, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' })),
    ...PAY.map(date => ({ account: 'chequing-b', amount: 150, date, category: 'Groceries', payee: 'Invented grocer' })),
    ...(bill ? [{ account: 'card', amount: bill, date: '2026-10-16', category: 'Utilities', payee: 'Invented electric', raw: { recurring_id: 7733 } }] : []), ...rows];
  w.transactions = all.filter(r => r.date <= day).map(({ account, ...f }) => H.lm(account === 'card' ? { ...f, account: 'none', providerAccountId: CARD } : { ...f, account }));
  w.planPatch = p => { p.opening.priorAsOf = day; p.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', ...(down ? { payDownOnly: ['travelvisa'] } : {}), ...require('./fixtures/card-coverage-opening')(PAY[0]) }; };
  edit?.(w);
  H.productionOpening(w);
  const payload = H.rawPayload(w); payload.fetchedAt = at;
  for (const a of payload.plaid_accounts) a.balance_last_update = at;
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w) };
}
const copy = value => JSON.parse(JSON.stringify(value));
const views = (day, world, closes) => { const { data } = Live.fromObservation(copy(input(day, world))); if (closes) data.periodHistory = copy(closes);
  return F.recommend(data.plan, day, F.budgetRecommendInputs(data)).payPeriodViews; };
const close = (day, world, earlierCloses) => Pg.project(History.captureClosing({ ...input(day, world), periods: [], ...(earlierCloses ? { earlierCloses: copy(earlierCloses) } : {}) }, { now: () => new Date(day + 'T17:00:00Z') }));
const surplus = (list, start) => list.find(v => v.start === start)?.stackSummary?.surplus?.amount ?? null;

module.exports = { PAY, BOTH, input, views, close, surplus, sent, received, returned, bought };
if (require.main !== module) return;

// [case, minimum, rows, what Oct 9 to 22 takes off beside the 150, what is still held of the minimum from Oct 23, options]
const OLD = bought('2026-10-02', 230), CASES = [
  ['230 bought before, 230 sent', 40, [OLD, ...sent('2026-10-14', 230)], 0, 0],
  ['230 bought before, 100 sent', 40, [OLD, ...sent('2026-10-14', 100)], 0, 0],
  ['230 bought before, 250 sent: 250 - 230', 40, [OLD, ...sent('2026-10-14', 250)], 20, 0],
  ['230 bought before, 30 sent: the 10 left is inside the 200 still owed', 40, [OLD, ...sent('2026-10-14', 30)], 0, 0],
  ['230 bought before and 25 now, 250 sent: the 25', 40, [OLD, bought('2026-10-13', 25), ...sent('2026-10-14', 250)], 25, 0],
  ['40 bought, 40 sent', 40, [bought('2026-10-13', 40), ...sent('2026-10-14', 40)], 40, 0],
  ['40 bought, 40 sent, 60 due: 60 - 40 still held', 60, [bought('2026-10-13', 40), ...sent('2026-10-14', 40)], 40, 20],
  ['70 bought, 70 sent', 40, [bought('2026-10-13', 70), ...sent('2026-10-14', 70)], 70, 0],
  ['10 bought, 40 sent: 10 + 30', 40, [bought('2026-10-13', 10), ...sent('2026-10-14', 40)], 40, 0],
  ['nothing bought, 40 sent', 40, sent('2026-10-14', 40), 40, 0],
  ['40 bought and repaid, then 40 more: 40 + 40', 40, [bought('2026-10-13', 40), ...sent('2026-10-14', 40), ...sent('2026-10-19', 40)], 80, 0],
  ['40 bought and repaid, then 40 more, 60 due: 40 + 40', 60, [bought('2026-10-13', 40), ...sent('2026-10-14', 40), ...sent('2026-10-19', 40)], 80, 0],
  ['12, 25 and 30 bought, each repaid the day after', 60, [12, 25, 30].flatMap((a, i) => [bought('2026-10-' + (13 + 3 * i), a), ...sent('2026-10-' + (14 + 3 * i), a)]), 67, 0],
  ['12, 25 and 30 bought, each repaid the day after, 100 due: 100 - 67 still held', 100, [12, 25, 30].flatMap((a, i) => [bought('2026-10-' + (13 + 3 * i), a), ...sent('2026-10-' + (14 + 3 * i), a)]), 67, 33],
  ['12 repaid before the close, 25 and 30 after it: 60 - 55 still held', 60, [bought('2026-10-10', 12), ...sent('2026-10-11', 12), ...[25, 30].flatMap((a, i) => [bought('2026-10-' + (13 + 3 * i), a), ...sent('2026-10-' + (14 + 3 * i), a)])], 67, 5],
  ['40 bought, 40 sent and returned: the 40 bought, 60 - 40 held', 60, [bought('2026-10-13', 40), ...sent('2026-10-14', 40), ...returned('2026-10-19', 40)], 40, 20, { ended: 0 }], // the 20 then repays a purchase: nothing of it comes off once the period has ended
  ['a bill of 100 on the card, 40 sent: the 20 left is inside the 60 still owed', 60, sent('2026-10-18', 40), 100, 0, { bill: 100 }],
  ['a bill of 100 on the card, 130 sent: 100 + 30', 60, sent('2026-10-18', 130), 130, 0, { bill: 100 }],
  ['a bill of 100 on the card, 190 sent: 100 + 90', 60, sent('2026-10-18', 190), 190, 0, { bill: 100 }],
  ['230 bought before, 100 sent before the close: the 60 is inside the 130 still owed', 60, [OLD, ...sent('2026-10-11', 100)], 0, 0],
  ['a bill of 100 on the card, 100 bought too, 230 sent: 200 + 30', 60, [bought('2026-10-13', 100), ...sent('2026-10-18', 230)], 230, 0, { bill: 100 }],
  ['40 bought, 40 sent before the close', 60, [bought('2026-10-10', 40), ...sent('2026-10-11', 40)], 40, 60],
  ['40 bought, 40 sent with the statement named: 40, 60 - 40 held', 60, [bought('2026-10-13', 40), ...sent('2026-10-14', 40, BOTH)], 40, 20],
  ['20 and 30 bought before, 50 named and 60 not on one day: 50 + 10', 50, [bought('2026-10-02', 20), bought('2026-10-03', 30), ...sent('2026-10-14', 60), ...sent('2026-10-14', 50, BOTH)], 60, 0],
  ['47 sent before the close, 28, 54 and 89 after it: all 218', 40, [...sent('2026-10-11', 47), ...sent('2026-10-14', 28), ...sent('2026-10-15', 54), ...sent('2026-10-16', 89)], 218, 0],
  ['100 bought before, 60 sent before the close, 50 and 70 after it: 180 - 100', 40, [bought('2026-10-02', 100), ...sent('2026-10-11', 60), ...sent('2026-10-14', 50), ...sent('2026-10-15', 70)], 80, 0],
  ['230 bought before, 60 sent and then 50 with the statement named', 50, [OLD, ...sent('2026-10-14', 60), ...sent('2026-10-15', 50, BOTH)], 0, 0],
  ['100 bought and 60 sent before, 70 sent now: 70 - 40', 40, [bought('2026-10-02', 100), ...sent('2026-10-05', 60), ...sent('2026-10-14', 70)], 30, 0],
  ['230 bought before, 40 sent with the statement named: the 20 left is inside the 190 still owed', 60, [OLD, ...sent('2026-10-14', 40, BOTH)], 0, 0],
  // The whole minimum sent before its period opened.
  ['40 sent as 20 and 20', 40, [...sent('2026-10-14', 20), ...sent('2026-10-15', 20)], 40, 0],
  ['100 sent for the 40', 40, sent('2026-10-14', 100), 100, 0],
  ['40 sent, on the card a day later', 40, received('2026-10-14', '2026-10-15', 40), 40, 0],
  ['40 sent on the last day, on the card in the next period', 40, received('2026-10-22', '2026-10-23', 40), 40, 0],
  ['60 due on the first day, 61 sent the day before', 60, sent('2026-10-22', 61), 61, 0, { due: '2026-10-23', closeDay: 28 }],
];
// None of these met the minimum of 40 whole. The first period takes off what left Bills and stayed away; the one it was due in has ended, so it
// holds nothing: 850, plus the 40 where the bank gave that back in it. It was blank and unsaved before (#2719).
const UNMET = [
  ['40 sent before the statement closed', 810, 850, sent('2026-10-11', 40)],
  ['40 sent and returned in the same period', 850, 850, [...sent('2026-10-14', 40), ...returned('2026-10-19', 40)]],
  ['40 sent and returned in the next period', 810, 890, [...sent('2026-10-14', 40), ...returned('2026-10-26', 40)]],
  ['20 of the 40 sent', 830, 850, sent('2026-10-14', 20)],
  ['40 sent, the statement day is not known', 810, 850, sent('2026-10-14', 40), { closeDay: 0 }],
];
let failures = 0, checks = 0;
const table = [];
for (const down of [false, true]) for (const [what, minimum, rows, off, held, { bill = 0, ended = held, ...dates } = {}] of CASES) {
  const name = (down ? 'pay-down' : 'everyday') + ': ' + what;
  if (process.argv[2] && !name.includes(process.argv[2])) continue;
  const world = { down, minimum, bill, rows, ...dates }, wrong = [], is = (where, got, want) => { checks++; if (got !== want) wrong.push(`${where} ${got} for ${want}`); };
  // What is still held is sent on Oct 30, so the second period ends with nothing owing.
  const done = { ...world, rows: held ? [...rows, ...sent('2026-10-30', held)] : rows };
  const first = close(PAY[2], world), open = surplus(views('2026-10-22', world), PAY[1]);
  is('open', open, 850 - off);
  is('finished', surplus(views(PAY[2], world), PAY[1]), 850 - off);
  is('saved', first.content.publication.closeStackSurplus?.amount ?? null, 850 - off);
  is('saved whole', first.content.sourceCompleteness.status, 'complete');
  let second;
  for (const [beside, closes] of [['', undefined], [' beside the saved one', [first]]]) {
    is('next' + beside, surplus(views('2026-10-27', world, closes), PAY[2]), 850 - held);
    is('next, the rest paid' + beside, surplus(views('2026-11-02', done, closes), PAY[2]), 850 - held);
    is('next finished' + beside, second = surplus(views(PAY[3], done, closes), PAY[2]), 850 - ended);
  }
  is('next saved', close(PAY[3], done, [first]).content.publication.closeStackSurplus?.amount ?? null, 850 - ended);
  // Cash that left Bills for this card against what the two periods took off for it. They differ only by purchases: one counted in an
  // earlier period and repaid now, or one counted now and not yet repaid.
  const sum = pick => done.rows.filter(pick).reduce((total, row) => total + row.amount, 0);
  const cash = sum(row => row.account === 'chequing-a'), older = sum(row => row.account === 'card' && row.amount > 0 && row.date < PAY[1]);
  const now = bill + sum(row => row.account === 'card' && row.category === 'Groceries' && row.date >= PAY[1]);
  const paid = sum(row => row.account === 'chequing-a' && row.date < PAY[2]), before = Math.min(older, paid), unpaid = now - Math.min(now, paid - before + held - ended);
  const taken = 850 - open + 850 - second;
  is('cash against taken off', taken, cash - before + unpaid);
  table.push([name, cash, taken, before, unpaid]);
  if (wrong.length) failures++;
  console.log(`  ${wrong.length ? 'FAIL' : 'PASS'}  ${name}${wrong.length ? '  - ' + wrong.join(', ') : ''}`);
}
for (const down of [false, true]) for (const [what, left, due, rows, dates] of UNMET) {
  const name = (down ? 'pay-down' : 'everyday') + ': not met: ' + what;
  if (process.argv[2] && !name.includes(process.argv[2])) continue;
  const world = { down, minimum: 40, bill: 0, rows, ...dates }, first = close(PAY[2], world), second = close(PAY[3], world, [first]);
  const got = [surplus(views('2026-10-22', world), PAY[1]), surplus(views(PAY[3], world), PAY[2]), surplus(views(PAY[3], world, [first]), PAY[2]),
    second.content.publication.closeStackSurplus?.amount ?? null, second.content.sourceCompleteness.status], want = [left, due, due, due, 'complete'];
  checks++; if (got.join() !== want.join()) { failures++; console.log(`  FAIL  ${name}  - ${JSON.stringify(got)} for ${JSON.stringify(want)}`); } else console.log('  PASS  ' + name);
}
console.log('\ncash out | taken off | counted before | counted, not yet repaid');
for (const [name, ...cells] of table) console.log(cells.map(cell => String(cell).padStart(6)).join(' | ') + '   ' + name);
console.log(failures ? `\n${failures} of ${table.length + 2 * UNMET.length} cases FAILED` : `\nAll ${checks} checks passed`);
process.exitCode = failures ? 1 : 0;
