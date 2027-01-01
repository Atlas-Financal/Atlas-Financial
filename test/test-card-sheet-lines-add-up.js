'use strict';
/* #2577: the lines of a card's sheet give the Still owing it shows. Earlier purchases to repay is what was owing from before this pay
 * period, before this period's payments come off; Paid back takes them off once. By hand, for every payment:
 *   still owing = earlier + spent - paid back, never below 0; where the minimum is more than all that was bought, minimum - paid back.
 * Only the sheet moves: Forecast's published figures and Surplus are pinned beside it as they were.
 *
 * Invented world: see ledger-simulator/card-ended-purchase-carry.js. `node test/test-card-sheet-lines-add-up.js`
 */
const { read, loadWorld, paid, NEXT_LATE: NOW } = require('./ledger-simulator/card-ended-purchase-carry');

const BEFORE = '2026-09-30', FIRST = '2026-10-02';
const buy = (amount, date) => ['card', amount, date, 'purchase'];
const unnamed = rows => rows.map((row, i) => i ? row : [...row.slice(0, 4), { ...row[4], notes: null }]);
const pending = rows => [[...rows[0].slice(0, 4), { ...rows[0][4], is_pending: true, status: 'pending' }]];
// One statement a month, closed on Sep 15; no minimum was due in the pay period before.
const monthly = world => (rows, options) => world(rows, { ...options, edit(input) {
  options.edit(input);
  input.data.plan.obligations = input.data.plan.obligations.filter(one => one.date !== '2026-09-25');
  input.data.debts.find(debt => debt.id === 'travelvisa').statementCloseDay = 15;
} });
const CASES = [
  // what, bought before, paid before, bought now, minimum, rows now, the sheet's lines, Forecast's own remainder (as on main), Surplus
  ['the reported card', 54.86, 0, 54.97, 25, paid(11.03, NOW), 'Spent $54.97, Paid back $11.03, Earlier $54.86, Still owing $98.80', 98.8, 850],
  ['nothing paid', 200, 0, 100, 25, [], 'Spent $100, Paid back $0, Earlier $200, Still owing $300', 300, 850],
  ['12.50 paid', 200, 0, 100, 25, paid(12.5, NOW), 'Spent $100.00, Paid back $12.50, Earlier $200.00, Still owing $287.50', 287.5, 850],
  ['25 paid, the minimum', 200, 0, 100, 25, paid(25, NOW), 'Spent $100, Paid back $25, Earlier $200, Still owing $275', 275, 850],
  ['150 paid, more than the minimum', 200, 0, 100, 25, paid(150, NOW), 'Spent $100, Paid back $150, Earlier $200, Still owing $150', 275, 850],
  ['two equal payments of 75', 200, 0, 100, 25, [...paid(75, FIRST), ...paid(75, NOW)], 'Spent $100, Paid back $150, Earlier $200, Still owing $150', 275, 850],
  ['300 paid, all of it', 200, 0, 100, 25, paid(300, NOW), 'Spent $100, Paid back $300, Earlier $200, Still owing $0', 200, 850],
  ['350 paid, more than all of it', 200, 0, 100, 25, paid(350, NOW), 'Spent $100, Paid back $350, Earlier $200, Still owing $0', 175, 800],
  ['150 paid, no minimum due', 200, 0, 100, null, paid(150, NOW), 'Spent $100, Paid back $150, Earlier $200, Still owing $150', 300, 850],
  ['150 paid, a payment that names no card', 200, 0, 100, 25, unnamed(paid(150, NOW)), 'Spent $100, Paid back $150, Earlier $200, Still owing $150', 300, 850],
  ['150 paid, still pending', 200, 0, 100, 25, pending(paid(150, NOW)), 'Spent $100, Paid back $150, Earlier $200, Still owing $150', 300, 850],
  ['30 paid against 5 earlier and 40 now', 100, 95, 40, 30, paid(30, NOW), 'Spent $40, Paid back $30, Earlier $5, Still owing $15', 15, 850],
  ['nothing bought now, 40 paid', 100, 45, 0, 30, paid(40, NOW), 'Minimum $0, Paid back $40, Earlier $55, Still owing $15', 55, 850],
  // Where the minimum is the larger, what is left of it is owing, as before.
  // 45 + 80 = 125 left and 100 + 5 of it repays counted purchases: 850 - 20. 45 + 55 = 100 meets the 60 and repays the 100: 850 (the one card rule, #2525).
  ['80 paid of a minimum of 100, of which 45 was sent early, 60 bought in all', 100, 45, 5, 100, paid(80, NOW), 'Spent $5, Paid back $80, Earlier $55, Still owing $0', 75, 830],
  ['55 paid of a minimum of 60', 100, 45, 0, 60, paid(55, NOW), 'Minimum $15, Paid back $55, Earlier $55, Still owing $0', 60, 850],
  // #2806 (6): what an earlier period sent toward this minimum is already off the earlier purchases: it stays off both the
  // minimum and the Paid back figure of this period, and is not subtracted again.
  ['30 of the minimum sent before, nothing now', 100, 45, 0, 30, [], 'Minimum $0, Paid back $0, Earlier $55, Still owing $55', 85, 850],
  // Over the limit: at least that amount is owing, whatever was paid.
  ['300 paid and 20 over the limit', 200, 0, 100, 25, paid(300, NOW), 'Spent $100, Paid back $300, Earlier $200, Over the limit by $20, Still owing $20', 200, 850, { limit: 1000, cardBalance: 1020 }],
  // No earlier purchases, and a payment nobody can pair yet: as before.
  ['no earlier purchases', 0, 0, 100, 25, paid(25, NOW), 'Spent $100, Paid back $25, Still owing $75', 75, 850],
  ['150 posted, the card has not shown it', 200, 0, 100, 25, paid(150, NOW).slice(0, 1), 'Spent $100, Paid back $150, Still owing —', null, 850],
];

(async () => {
  const world = monthly(loadWorld());
  let failures = 0;
  for (const [what, before, paidBefore, now, minimum, rows, want, forecast, surplus, options] of CASES) {
    const page = await read(world, NOW, [...(before ? [buy(before, '2026-09-20')] : []), ...(paidBefore ? paid(paidBefore, BEFORE) : []),
      ...(now ? [buy(now, FIRST)] : []), ...rows], { secondMinimum: minimum, statement: true, ...options });
    const sheet = [...page.sheet.matchAll(/<dt>([^<]*)<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/g)]
      .map(([, label, value]) => `${label.replace(' purchases to repay', '')} ${value.replace(/<[^>]*>/g, '').trim()}`).join(', ');
    const wrong = [['the sheet', sheet, want], ['Forecast', page.line.stillToPayBack.amount, forecast],
      ['Surplus', page.view.stackSummary.surplus.amount, surplus]].filter(([, got, right]) => got !== right);
    if (wrong.length) failures++;
    console.log(`  ${wrong.length ? 'FAIL' : 'PASS'}  ${what}` + wrong.map(([where, got, right]) => `\n        ${where}: ${got}\n        by hand: ${right}`).join(''));
  }
  console.log(failures ? `\n${failures} of ${CASES.length} cases FAILED` : `\nAll ${CASES.length} cases passed`);
  process.exitCode = failures ? 1 : 0;
})();
