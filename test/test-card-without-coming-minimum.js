'use strict';
// A card with no minimum coming above 0: its monthly line asks nothing or has ended, its statement asks 0, or the amount is not known. What Bills sends a
// pay-down card still comes off once, in the period it leaves, and the page keeps its Surplus and the close saves (Amendments 3.8, 3.11).
// By hand: pay 1,000, 150 of groceries, 50 sent on Oct 14: 800. The next period: 850. Everything invented; the world is the one of
// test-card-line-repays-purchases.js. `node test/test-card-without-coming-minimum.js`
const { PAY, BOTH, views, close, surplus, sent } = require('./test-card-line-repays-purchases');
const monthly = change => world => { const { date, statementOccurrences, ...line } = world.obligations[0]; world.obligations = [{ ...line, frequency: 'monthly', day: 4, ...change }]; };
const zero = [{ scheduledDate: '2026-11-04', dueDate: '2026-11-04', minimum: 0, currency: 'cad', confidence: 'confirmed' }];
const LINES = [['the monthly line asks 0', monthly({ amount: 0 })], ['the statement asks 0', monthly({ amount: 0, statementOccurrences: zero })],
  ['the statement asks 0 for a line of 40', monthly({ amount: 40, statementOccurrences: zero })],
  ['the line ended in September', monthly({ amount: 40, lastDue: '2026-09-04' })], ['the line ended in October', monthly({ amount: 40, lastDue: '2026-10-04' })],
  ['the amount is not known', monthly({ amount: null }), true], ['one line, asking 0', world => { world.obligations[0].amount = 0; world.obligations[0].statementOccurrences[0].minimum = 0; }]];
let failures = 0, checks = 0;
for (const down of [true, false]) for (const [what, edit, unknown] of LINES) for (const [how, notes] of [['card line', undefined], ['both lines', BOTH]]) {
  // Not this test's: on an everyday card an unknown minimum has its own open question.
  if (unknown && !down) continue;
  const world = { down, minimum: 0, bill: 0, rows: sent('2026-10-14', 50, notes), edit }, wrong = [];
  const is = (where, got, want) => { checks++; if (got !== want) wrong.push(`${where} ${got} for ${want}`); };
  try {
    is('open', surplus(views('2026-10-20', world), PAY[1]), 800);
    is('finished', surplus(views(PAY[2], world), PAY[1]), 800);
    const first = close(PAY[2], world).content;
    is('saved', first.publication.closeStackSurplus?.amount ?? null, 800);
    is('saved whole', first.sourceCompleteness.status, 'complete');
    if (!unknown) is('next', surplus(views('2026-10-27', world), PAY[2]), 850);
  } catch (error) { wrong.push('stopped: ' + error.message); }
  if (wrong.length) failures++;
  console.log(`  ${wrong.length ? 'FAIL' : 'PASS'}  ${down ? 'pay-down' : 'everyday'}: ${what}, ${how}${wrong.length ? '  - ' + wrong.join(', ') : ''}`);
}
console.log(failures ? `\n${failures} FAILED` : `\nAll ${checks} checks passed`);
process.exitCode = failures ? 1 : 0;
