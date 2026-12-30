'use strict';
/* One Budget total on the page (2026-12-29). In a finished period whose Surplus is the payday transfer, a move to the line of
 * credit, or between two own accounts, stood in Other spending and in the Budget card's head, but not in the Budget line of the top card, and
 * in Credit as well. It stands in Credit alone. In the running period the Budget line holds it, and so does the card
 * (test/ledger-simulator/unassigned-cash-folded-into-budget.js).
 *
 * The real refresh and the real page, in an invented household (test/lib/refresh-household). `node test/test-one-budget-total.js` */
const assert = require('node:assert/strict');
const path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
const { loadStackPage } = require('./lib/budget-page-harness');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
const P = '2026-09-18', NEXT = '2026-10-02', MOVE = 4321;

(async () => {
  await driver.ready;
  const row = (acct, date, cents, payee, cat, notes) => ({ acct, date, cents, payee, cat, notes, from: at(date, 5) });
  const rows = rowsFor({ rows: () => [
    row('chequing-a', '2026-09-23', 5000, 'Invented Grocer', 'Groceries'),
    row('chequing-a', '2026-09-24', MOVE, 'QW102 TFR-TO 6359999', 'Transfer'),
    row('chequing-a', NEXT, 70000, 'SV101 TFR-TO INVENTED-SAV', 'Transfer'), row('savings', NEXT, -70000, 'SV101 TFR-FR INVENTED-BILLS', 'Transfer')] });
  const session = driver.session();
  let data;
  for (const day of ['2026-09-26', '2026-10-05']) ({ data } = await session.refresh(H.canonical(), H.iso(at(day, 12)), H.snapshot(rows, at(day, 12) - 600000), 'ok', false));
  const page = await loadStackPage({ data, periods: [] });
  page.selectPeriod(P);
  const view = page.context().recommendation.payPeriodViews.find(v => v.start === P);
  assert.equal(view.stackSummary.surplus.basis, 'posted-payday-transfer');
  assert.equal(view.heldOutflowsToConfirm.unexplainedPostedCash, MOVE / 100, 'the move is one nobody sorted');
  const cards = page.blockHtml('cards').split('data-stack-card="budget"')[1];
  const top = page.blockHtml('waterfall').split('data-row="budget"')[1].match(/<span class="n"[^>]*>([^<]*)</)[1], head = cards.split('</summary>')[0].match(/class="sc-f">([^<]*)</)[1];
  const listed = cards.split('</details>')[0].split('</summary>')[1].match(/<li class="sc-row.*?<\/li>/g).map(li => li.replace(/<svg.*?<\/svg>/g, '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
  assert.deepEqual([top, head, listed.filter(line => !line.endsWith(' $0'))], ['$50', '$50', ['Groceries $50']]);
  assert.equal(view.stackSummary.surplus.amount, 700);
  console.log('PASS one Budget total in a finished period');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => driver.close());
