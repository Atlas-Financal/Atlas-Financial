'use strict';
// A card's minimum sent early two months running: the first before the pay period it is due in, the second in that period, right after the
// next statement. Each comes off once, in the period it leaves (Amendment 3.11). Where the card's own receipt is in words Atlas does not know
// as a payment (a card that is not TD's), the open period took the first minimum off again. Everything invented; the world is the one of
// test-card-line-repays-purchases.js, with a minimum of 40 due every 26th, statement the 3rd (23 days).
// By hand, Oct 9 to 22 | Oct 23 to Nov 5, open on Nov 3 | on Nov 5, finished and saved. Each starts at 850: pay 1,000, 150 spent.
//   40 on Oct 14 and 40 on Nov 4: 850 - 40 = 810 | 850 | 850 - 40 = 810. Only Oct 14: 810 | 850 | 850.
//   Only Nov 4, the first minimum being November's: 850 | 850 | 810. 40 on Oct 24, on time, and 40 on Nov 4: 850 | 810 | 850 - 80 = 770.
//   25 bought on Oct 28 beside the two: 810 | 850 - 25 = 825 | a note naming only the card repays the 25 first, 850 - 40 = 810; one that
//   names the statement pays the minimum, 850 - 25 - 40 = 785.
// `node test/test-early-minimum-two-months.js`
const { PAY, views, close, surplus, sent, bought } = require('./test-card-line-repays-purchases');
const RECEIPTS = ['PAYMENT - THANK YOU', 'INVENTED PAYMENT RECEIVED'];
const line = firstDue => world => { const { date, statementOccurrences, ...row } = world.obligations[0];
  world.obligations = [{ ...row, frequency: 'monthly', day: 26, firstDue }]; };
const CASES = [
  ['both sent early', ['2026-10-14', '2026-11-04'], [810, 850, 810]],
  ['only the first', ['2026-10-14'], [810, 850, 850]],
  ['only the second, the first one due', ['2026-11-04'], [850, 850, 810], { firstDue: '2026-11-26' }],
  ['the first on time, the second early', ['2026-10-24', '2026-11-04'], [850, 810, 770]],
  ['both sent early, 25 bought between', ['2026-10-14', '2026-11-04'], [810, 825, 810], { buys: [bought('2026-10-28', 25)], named: 785 }],
];
let failures = 0, checks = 0;
for (const down of [true, false]) for (const [what, days, [before, open, end], { firstDue = '2026-10-26', buys = [], named } = {}] of CASES)
  for (const naming of [false, true]) for (const receipt of RECEIPTS) {
    // Not this test's: an everyday card with such a receipt and a note that names only the card has its own open question.
    if (!down && !naming && receipt !== RECEIPTS[0] && days.length === 2 && before === 810) continue;
    const note = date => 'card payment: Travel Visa' + (naming ? `\nminimum: TD Travel Visa, ${date < '2026-11' ? '2026-10-03' : '2026-11-03'} statement` : '');
    const world = { down, minimum: 40, bill: 0, closeDay: 3, edit: line(firstDue), rows: [...buys, ...days.flatMap(date => sent(date, 40, note(date)).map(row => (row.account === 'card' ? { ...row, payee: receipt } : row)))] };
    const last = naming && named || end, wrong = [], is = (where, got, want) => { checks++; if (got !== want) wrong.push(`${where} ${got} for ${want}`); };
    const first = close(PAY[2], world), of = (day, start, closes) => surplus(views(day, world, closes), start);
    is('Oct 9 to 22 saved', first.content.publication.closeStackSurplus?.amount ?? null, before);
    for (const [beside, closes] of [['', undefined], [', beside the saved one', [first]]]) {
      is('open on Nov 3' + beside, of('2026-11-03', PAY[2], closes), open);
      is('open on Nov 4' + beside, of('2026-11-04', PAY[2], closes), last);
      is('open on Nov 5' + beside, of('2026-11-05', PAY[2], closes), last);
      is('finished' + beside, of(PAY[3], PAY[2], closes), last);
      if (days.includes('2026-11-04')) is('Nov 6 to 19' + beside, of(PAY[3], PAY[3], closes), 850);
    }
    const second = close(PAY[3], world, [first]).content;
    is('saved', second.publication.closeStackSurplus?.amount ?? null, last);
    is('saved whole', second.sourceCompleteness.status, 'complete');
    if (wrong.length) failures++;
    console.log(`  ${wrong.length ? 'FAIL' : 'PASS'}  ${down ? 'pay-down' : 'everyday'}: ${what}, ${naming ? 'statements named' : 'card line'}, "${receipt}"${wrong.length ? '  - ' + wrong.join(', ') : ''}`);
  }
console.log(failures ? `\n${failures} FAILED` : `\nAll ${checks} checks passed`);
process.exitCode = failures ? 1 : 0;
