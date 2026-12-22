'use strict';
/* Savings repays a goal purchase on a card, and Bills pays that card's minimum in the same pay period. Whoever pays first, what Bills sent
 * for the minimum left Bills and comes off once; Savings meets only what Bills left open of the minimum (Amendments 3.5, 3.7, 3.11).
 * By hand, goal purchase 100, minimum 60, Bills sent B (60, or 130 once Savings repaid the whole purchase):
 *   open pay period  1500 income - 200 Budget - B      60: 1240, 130: 1170
 *   saved close      1500 - B                          60: 1440, 130: 1370
 * Both kinds of card, a note that names the statement and one that names only the card.
 *
 * Invented world: see test-one-doubtful-card-payment.js; pay period Oct 9 to Oct 22, the statement closed on Sep 28 and is due Oct 21.
 * `node test/test-savings-pays-goal-purchase-first.js`
 */
const H = require('./acceptance/harness');
const { open, saved, pay } = require('./test-one-doubtful-card-payment');
const CARD = 'travelvisa', LINE = 'card payment: Travel Visa', NAMED = LINE + '\nminimum: TD Travel Visa, 2026-09-28 statement';
const world = down => w => {
  w.obligations[0].date = '2026-10-21'; w.debts[0].statementCloseDay = 28;
  w.commitments = [{ id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 500, confidence: 'confirmed', sinkingFund: true }];
  w.tags = [{ id: 7001, name: 'Invented trip' }];
  w.links = [{ tagId: 7001, goalRef: { kind: 'commitment', id: 'trip' }, occurrenceDate: '2026-11-20', effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' }];
  w.transactions.push(H.lm({ id: 63001, date: '2026-10-13', amount: 100, account: CARD, providerAccountId: 9101, pending: false, category: 'Trip', payee: 'Invented shop', tagIds: [7001] }));
  w.accounts.find(row => row.id === CARD).value += 100;
  if (down) { const plan = w.planPatch; w.planPatch = one => { plan(one); one.cardPurchaseCoverage.payDownOnly = [CARD]; }; }
};
let failures = 0, checks = 0;
for (const down of [false, true]) for (const [who, savings] of [['the whole 100', [100]], ['the 100 as 55 and 45', [55, 45]], ['55 of it', [55]]])
  for (const [when, own, other] of [['first', 14, 17], ['last', 18, 15]]) for (const [what, bills] of [['60, the statement named', [[60, NAMED]]], ['60, the card line only', [[60, LINE]]],
    // With a part of the goal purchase still open, what Bills sends beyond the minimum repays that: test-goal-purchase-repaid-by-bills.js.
    ...(savings[0] + (savings[1] || 0) < 100 ? [] : [['130, the statement named', [[130, NAMED]]], ['130, the card line only', [[130, LINE]]], ['60 named and 70 not', [[60, NAMED], [70, LINE]]]])]) {
    const sent = bills.reduce((sum, [amount]) => sum + amount, 0), options = { minimum: 60, edit: world(down) }, wrong = [];
    const rows = [...savings.map((amount, i) => pay(own + i, amount, 'savings', LINE)), ...bills.map(([amount, note], i) => pay(other + i, amount, 'chequing-a', note))];
    for (const [where, read, want] of [['open', open, 1300 - sent], ['saved', saved, 1500 - sent]]) {
      checks++;
      let got = null;
      try { got = read(rows, options); } catch (error) { got = 'nothing (' + error.message.slice(0, 50) + ')'; }
      if (got !== want) wrong.push(`${where} ${got} for ${want}`);
    }
    if (wrong.length) failures++;
    console.log(`  ${wrong.length ? 'FAIL' : 'PASS'}  ${down ? 'pay-down' : 'everyday'}: Savings paid ${who} ${when}, Bills ${what}${wrong.length ? '  - ' + wrong.join(', ') : ''}`);
  }
console.log(failures ? `\n${failures} FAILED` : `\nAll ${checks} checks passed`);
process.exitCode = failures ? 1 : 0;
